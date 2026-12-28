#import <AppKit/AppKit.h>
#import <WebKit/WebKit.h>
#include <pthread.h>

static NSString *string(const char *p, size_t n) {
    return [[NSString alloc] initWithBytes:p length:n encoding:NSUTF8StringEncoding];
}

int32_t waffle_resources(char *out, size_t len) {
    @autoreleasepool {
        const char *path = NSBundle.mainBundle.resourcePath.fileSystemRepresentation;
        if (!path || strlen(path) > len) return -1;
        memcpy(out, path, strlen(path));
        // Finder's PATH normally omits Homebrew and the user's tool shims.
        NSString *pathEnv = [NSString stringWithFormat:@"%@:%@/.local/share/mise/shims:%@/.local/bin:/opt/homebrew/bin:/usr/local/bin",
            NSProcessInfo.processInfo.environment[@"PATH"] ?: @"/usr/bin:/bin", NSHomeDirectory(), NSHomeDirectory()];
        setenv("PATH", pathEnv.UTF8String, 1);
        return (int32_t)strlen(path);
    }
}

void waffle_error(const char *p, size_t n) {
    @autoreleasepool {
        [NSApplication sharedApplication];
        NSAlert *alert = [NSAlert new];
        alert.messageText = @"Bloodwaffle";
        alert.informativeText = string(p, n);
        [alert runModal];
    }
}

int32_t waffle_version(char *out, size_t len) {
    @autoreleasepool {
        NSString *version = [NSBundle.mainBundle objectForInfoDictionaryKey:@"CFBundleShortVersionString"];
        const char *v = version.UTF8String;
        if (!v || strlen(v) > len) return -1;
        memcpy(out, v, strlen(v));
        return (int32_t)strlen(v);
    }
}

int32_t waffle_confirm(const char *p, size_t n) {
    @autoreleasepool {
        [NSApplication sharedApplication];
        NSAlert *alert = [NSAlert new];
        alert.messageText = @"Connect to the running server?";
        alert.informativeText = string(p, n);
        [alert addButtonWithTitle:@"Connect"];
        [alert addButtonWithTitle:@"Cancel"].keyEquivalent = @"\e";
        return [alert runModal] == NSAlertFirstButtonReturn;
    }
}

static BOOL retryHandoff(void) {
    @autoreleasepool {
        NSAlert *alert = [NSAlert new];
        alert.messageText = @"Couldn’t keep the server running";
        alert.informativeText = @"Check disk space and permissions. Stopping interrupts running tasks and disconnects other clients.";
        [alert addButtonWithTitle:@"Try Again"];
        [alert addButtonWithTitle:@"Stop Server and Quit"];
        return [alert runModal] == NSAlertFirstButtonReturn;
    }
}

// There is one launcher-owned server per process. Only this choice crosses
// the bridge. The worker holds the child handle and all server credentials.
static pthread_mutex_t choiceLock = PTHREAD_MUTEX_INITIALIZER;
static pthread_cond_t choiceReady = PTHREAD_COND_INITIALIZER;
static int32_t pendingChoice;
static void requestShutdown(BOOL keep) {
    pthread_mutex_lock(&choiceLock);
    pendingChoice = keep ? 2 : 1;
    pthread_cond_signal(&choiceReady);
    pthread_mutex_unlock(&choiceLock);
}
int32_t waffle_choice(void) {
    pthread_mutex_lock(&choiceLock);
    while (!pendingChoice) pthread_cond_wait(&choiceReady, &choiceLock);
    int32_t result = pendingChoice;
    pendingChoice = 0;
    pthread_mutex_unlock(&choiceLock);
    return result;
}

@interface WaffleHost : NSObject <NSApplicationDelegate, WKNavigationDelegate, WKUIDelegate, WKDownloadDelegate, NSWindowDelegate, NSMenuItemValidation>
@property NSURL *start;
@property NSURL *home;
@property WKWebsiteDataStore *store;
@property NSMutableArray<NSWindow *> *windows;
@property NSMapTable<WKWebView *, NSURL *> *destinations;
@property NSHashTable<WKWebView *> *retrying;
@property BOOL test;
@property BOOL waitForQuit;
@property BOOL systemQuit;
@property BOOL terminating;
@property BOOL lastWindowConfirmed;
@property BOOL loaded;
@property BOOL ownsServer;
@property BOOL confirmingQuit;
@property BOOL keepRunning;
@end

@implementation WaffleHost
- (instancetype)init {
    self = [super init];
    if (self) {
        _destinations = [NSMapTable weakToStrongObjectsMapTable];
        _retrying = [NSHashTable weakObjectsHashTable];
    }
    return self;
}
- (void)stop {
    [NSApp stop:nil];
    [NSApp postEvent:[NSEvent otherEventWithType:NSEventTypeApplicationDefined location:NSZeroPoint
        modifierFlags:0 timestamp:0 windowNumber:0 context:nil subtype:0 data1:0 data2:0] atStart:YES];
}
- (NSModalResponse)quitChoice:(NSAlert *)alert {
    return [alert runModal];
}
- (NSModalResponse)serverQuitChoice {
    // The headless lifecycle fixture exercises the handoff. mac-window.m
    // separately constructs the real alert and checks all three choices.
    NSString *keep = @"Keep Server Running";
    if (self.test) {
        puts(keep.UTF8String);
        fflush(stdout);
        return NSAlertFirstButtonReturn;
    }
    NSAlert *alert = [NSAlert new];
    alert.messageText = @"Keep the Bloodwaffle server running?";
    alert.informativeText = @"This app started the local server. Stopping it interrupts coding turns and terminals, and disconnects everyone using it. You can keep it running in the background and use “bloodwaffle stop” later.";
    [alert addButtonWithTitle:keep];
    [alert addButtonWithTitle:@"Cancel"].keyEquivalent = @"\e";
    [alert addButtonWithTitle:@"Stop Server and Quit"].hasDestructiveAction = YES;
    return [self quitChoice:alert];
}
- (BOOL)confirmQuit {
    if (!self.ownsServer) return YES;
    if (self.confirmingQuit) return NO;
    self.confirmingQuit = YES;
    NSModalResponse choice = [self serverQuitChoice];
    self.confirmingQuit = NO;
    if (choice != NSAlertFirstButtonReturn && choice != NSAlertThirdButtonReturn) return NO;
    self.keepRunning = choice == NSAlertFirstButtonReturn;
    return YES;
}
- (NSApplicationTerminateReply)applicationShouldTerminate:(NSApplication *)sender {
    if (self.test) { puts("Desktop quit callback"); fflush(stdout); }
    if (self.terminating) return NSTerminateLater;
    if (!self.lastWindowConfirmed && ![self confirmQuit]) return NSTerminateCancel;
    if (!self.ownsServer) return NSTerminateNow;
    self.terminating = YES;
    requestShutdown(self.keepRunning);
    return NSTerminateLater;
}
- (void)shutdownCompleted:(int32_t)status {
    if (!self.terminating) return;
    if (status == 2) {
        requestShutdown(retryHandoff());
        return;
    }
    if (status != 0) {
        if (self.test) { fputs("Server handoff failed\n", stderr); fflush(stderr); }
        else {
            NSAlert *alert = [NSAlert new];
            alert.messageText = @"The local server could not be kept running.";
            [alert runModal];
        }
    }
    [NSApp replyToApplicationShouldTerminate:YES];
}
- (void)applicationWillTerminate:(NSNotification *)note {
    if (self.test) { puts("Desktop approved termination"); fflush(stdout); }
}
- (BOOL)windowShouldClose:(NSWindow *)window {
    if (self.terminating) return NO;
    return self.windows.count > 1 || ![self.windows containsObject:window] || [self confirmQuit];
}
- (void)windowWillClose:(NSNotification *)note {
    [self.windows removeObject:note.object];
    if (!self.windows.count && !self.terminating) {
        self.lastWindowConfirmed = YES;
        [NSApp terminate:nil];
    }
}
- (WKWebView *)browserForWindow:(NSWindow *)window {
    if (!window || ![self.windows containsObject:window]) return nil;
    NSView *view = window.contentView;
    return [view isKindOfClass:WKWebView.class] ? (WKWebView *)view : nil;
}
- (WKWebView *)web {
    NSWindow *key = NSApp.keyWindow;
    return key.attachedSheet ? nil : [self browserForWindow:key];
}
- (BOOL)validateMenuItem:(NSMenuItem *)item {
    SEL action = item.action;
    if (action == @selector(goBack:)) return self.web.canGoBack;
    if (action == @selector(goForward:)) return self.web.canGoForward;
    if (action == @selector(reload:) || action == @selector(goHome:)) return self.web != nil;
    return YES;
}
- (void)goHome:(id)sender { [self.web loadRequest:[NSURLRequest requestWithURL:self.home]]; }
- (void)goBack:(id)sender { [self.web goBack]; }
- (void)goForward:(id)sender { [self.web goForward]; }
- (void)reload:(id)sender { [self.web reload]; }
- (void)newWindow:(id)sender {
    WKWebViewConfiguration *config = [WKWebViewConfiguration new];
    config.websiteDataStore = self.store;
    NSRect frame = NSMakeRect(0, 0, 1220, 800);
    WKWebView *web = [[WKWebView alloc] initWithFrame:frame configuration:config];
    web.navigationDelegate = self;
    web.UIDelegate = self;
    web.allowsBackForwardNavigationGestures = YES;
    NSWindow *window = [[NSWindow alloc] initWithContentRect:frame styleMask:NSWindowStyleMaskTitled |
        NSWindowStyleMaskClosable | NSWindowStyleMaskMiniaturizable | NSWindowStyleMaskResizable
        backing:NSBackingStoreBuffered defer:NO];
    window.title = @"Bloodwaffle";
    window.releasedWhenClosed = NO;
    window.delegate = self;
    window.contentView = web;
    window.minSize = NSMakeSize(380, 460);
    [window center];
    if (self.windows.count) [window cascadeTopLeftFromPoint:NSMakePoint(NSMinX(self.windows.lastObject.frame)+20, NSMaxY(self.windows.lastObject.frame)-20)];
    [self.windows addObject:window];
    if (!self.test) [window makeKeyAndOrderFront:nil];
    [web loadRequest:[NSURLRequest requestWithURL:self.start ?: self.home]];
    self.start = nil;
}
- (NSMenu *)menu:(NSString *)title {
    NSMenu *m = [[NSMenu alloc] initWithTitle:title];
    NSMenuItem *item = [NSApp.mainMenu addItemWithTitle:title action:NULL keyEquivalent:@""];
    item.submenu = m;
    return m;
}
- (void)applicationDidFinishLaunching:(NSNotification *)notification {
    self.windows = [NSMutableArray array];
    self.store = WKWebsiteDataStore.nonPersistentDataStore;
    NSApp.mainMenu = [NSMenu new];
    NSMenu *app = [self menu:@"Bloodwaffle"];
    [app addItemWithTitle:@"Hide Bloodwaffle" action:@selector(hide:) keyEquivalent:@"h"];
    [app addItemWithTitle:@"Quit Bloodwaffle" action:@selector(terminate:) keyEquivalent:@"q"];
    NSMenu *file = [self menu:@"File"];
    [file addItemWithTitle:@"New Window" action:@selector(newWindow:) keyEquivalent:@"n"].target = self;
    [file addItemWithTitle:@"Close" action:@selector(performClose:) keyEquivalent:@"w"];
    NSMenu *edit = [self menu:@"Edit"];
    [edit addItemWithTitle:@"Undo" action:@selector(undo:) keyEquivalent:@"z"];
    [edit addItemWithTitle:@"Redo" action:@selector(redo:) keyEquivalent:@"Z"];
    [edit addItemWithTitle:@"Cut" action:@selector(cut:) keyEquivalent:@"x"];
    [edit addItemWithTitle:@"Copy" action:@selector(copy:) keyEquivalent:@"c"];
    [edit addItemWithTitle:@"Paste" action:@selector(paste:) keyEquivalent:@"v"];
    [edit addItemWithTitle:@"Select All" action:@selector(selectAll:) keyEquivalent:@"a"];
    NSMenu *view = [self menu:@"View"];
    [view addItemWithTitle:@"Back" action:@selector(goBack:) keyEquivalent:@"["].target = self;
    [view addItemWithTitle:@"Forward" action:@selector(goForward:) keyEquivalent:@"]"].target = self;
    [view addItemWithTitle:@"Home" action:@selector(goHome:) keyEquivalent:@"0"].target = self;
    [view addItemWithTitle:@"Reload" action:@selector(reload:) keyEquivalent:@"r"].target = self;
    [self newWindow:nil];
    if (!self.test) [NSApp activate];
    else [self checkPage:80];
}
- (void)checkPage:(int)remaining {
    if (!remaining) { [self stop]; return; }
    dispatch_after(dispatch_time(DISPATCH_TIME_NOW, 200 * NSEC_PER_MSEC), dispatch_get_main_queue(), ^{
        WKWebView *web = [self browserForWindow:self.windows.firstObject];
        if (!web) { [self stop]; return; }
        [web evaluateJavaScript:@"document.querySelector('#app')?.hidden === false && !!document.querySelector('#tree button')"
             completionHandler:^(id ok, NSError *error) {
            if (error || ![ok boolValue]) { [self checkPage:remaining - 1]; return; }
            self.loaded = YES;
            if (!self.waitForQuit) { [self stop]; return; }
            // The packaged-app test can hold multiple signed-in windows and
            // request a normal application quit during an active turn.
            puts("Desktop ready");
            fflush(stdout);
            if (self.systemQuit) return;
            dispatch_async(dispatch_get_global_queue(QOS_CLASS_DEFAULT, 0), ^{
                [NSFileHandle.fileHandleWithStandardInput availableData];
                dispatch_async(dispatch_get_main_queue(), ^{ [NSApp terminate:nil]; });
            });
        }];
    });
}
- (BOOL)local:(NSURL *)url {
    return [url.scheme isEqual:self.home.scheme] && [url.host isEqual:self.home.host] &&
        [url.port isEqual:self.home.port] && !url.user && !url.password;
}
- (void)presentRetry:(NSAlert *)alert window:(NSWindow *)window reply:(void (^)(NSModalResponse))reply {
    [alert beginSheetModalForWindow:window completionHandler:reply];
}
- (void)webView:(WKWebView *)web didFinishNavigation:(WKNavigation *)navigation {
    [self.destinations removeObjectForKey:web];
}
- (void)failedNavigation:(WKWebView *)web error:(NSError *)error {
    if ([error.domain isEqual:NSURLErrorDomain] && error.code == NSURLErrorCancelled) return;
    if ([self browserForWindow:web.window] != web || [self.retrying containsObject:web]) return;
    NSURL *destination = [self.destinations objectForKey:web];
    if (!destination) destination = [self local:web.URL] ? web.URL : self.home;
    [self.destinations removeObjectForKey:web];
    [self.retrying addObject:web];
    NSAlert *alert = [NSAlert new];
    alert.messageText = @"Couldn’t load Bloodwaffle";
    // A failed initial URL can contain a one-use owner link. Never show
    // the underlying URL or the network error's full description.
    alert.informativeText = @"Check that the local server is running, then try again.";
    [alert addButtonWithTitle:@"Retry"];
    [alert addButtonWithTitle:@"Cancel"];
    [self presentRetry:alert window:web.window reply:^(NSModalResponse choice) {
        [self.retrying removeObject:web];
        if (choice == NSAlertFirstButtonReturn && [self browserForWindow:web.window] == web)
            [web loadRequest:[NSURLRequest requestWithURL:destination]];
    }];
}
- (void)webView:(WKWebView *)web didFailProvisionalNavigation:(WKNavigation *)navigation withError:(NSError *)error {
    [self failedNavigation:web error:error];
}
- (void)webView:(WKWebView *)web didFailNavigation:(WKNavigation *)navigation withError:(NSError *)error {
    [self failedNavigation:web error:error];
}
- (WKWebView *)webView:(WKWebView *)web createWebViewWithConfiguration:(WKWebViewConfiguration *)configuration
    forNavigationAction:(WKNavigationAction *)nav windowFeatures:(WKWindowFeatures *)features {
    // Open a local link in the same signed-in view. Embedded content must
    // never be able to navigate its host window via a popup.
    if (!nav.targetFrame && nav.sourceFrame.isMainFrame && [self local:web.URL] &&
        [self local:nav.request.URL] && [nav.request.HTTPMethod isEqual:@"GET"]) {
        [web loadRequest:nav.request];
    }
    return nil;
}
- (void)webView:(WKWebView *)web decidePolicyForNavigationAction:(WKNavigationAction *)nav
    decisionHandler:(void (^)(WKNavigationActionPolicy))decision {
    NSURL *url = nav.request.URL;
    if (nav.shouldPerformDownload && nav.sourceFrame.isMainFrame &&
        [url.scheme isEqual:@"blob"] && [self local:web.URL]) {
        decision(WKNavigationActionPolicyDownload);
        return;
    }
    if ([self local:url]) {
        if (nav.targetFrame.isMainFrame && [nav.request.HTTPMethod isEqual:@"GET"])
            [self.destinations setObject:url forKey:web];
        decision(WKNavigationActionPolicyAllow);
        return;
    }
    if (nav.sourceFrame.isMainFrame && nav.navigationType == WKNavigationTypeLinkActivated &&
        ([@[@"https",@"http",@"mailto"] containsObject:url.scheme])) [NSWorkspace.sharedWorkspace openURL:url];
    decision(WKNavigationActionPolicyCancel);
}
- (void)presentFilePanel:(NSSavePanel *)panel window:(NSWindow *)window reply:(void (^)(NSModalResponse))reply {
    // The file picker service may be unavailable or the window may have
    // closed while the panel was being created. Always finish WebKit's request.
    if (!panel || !window) { reply(NSModalResponseCancel); return; }
    [panel beginSheetModalForWindow:window completionHandler:reply];
}
- (void)webView:(WKWebView *)web runOpenPanelWithParameters:(WKOpenPanelParameters *)options
    initiatedByFrame:(WKFrameInfo *)frame completionHandler:(void (^)(NSArray<NSURL *> *))completion {
    if (!web.window || !frame.isMainFrame || ![self local:web.URL]) { completion(nil); return; }
    NSOpenPanel *panel = NSOpenPanel.openPanel;
    panel.allowsMultipleSelection = options.allowsMultipleSelection;
    panel.canChooseDirectories = NO;
    [self presentFilePanel:panel window:web.window reply:^(NSModalResponse r) {
        completion(r == NSModalResponseOK ? panel.URLs : nil);
    }];
}
- (void)webView:(WKWebView *)web navigationAction:(WKNavigationAction *)nav didBecomeDownload:(WKDownload *)download {
    download.delegate = self;
}
- (void)download:(WKDownload *)download decideDestinationUsingResponse:(NSURLResponse *)response
    suggestedFilename:(NSString *)name completionHandler:(void (^)(NSURL *))completion {
    if (!download.webView.window) { completion(nil); return; }
    NSSavePanel *panel = NSSavePanel.savePanel;
    panel.nameFieldStringValue = name.lastPathComponent;
    [self presentFilePanel:panel window:download.webView.window reply:^(NSModalResponse r) {
        completion(r == NSModalResponseOK ? panel.URL : nil);
    }];
}
- (void)download:(WKDownload *)download didFailWithError:(NSError *)error resumeData:(NSData *)resumeData {
    if (download.webView.window && error.code != NSURLErrorCancelled)
        [[NSAlert alertWithError:error] beginSheetModalForWindow:download.webView.window completionHandler:nil];
}
- (void)webView:(WKWebView *)web runJavaScriptConfirmPanelWithMessage:(NSString *)message
    initiatedByFrame:(WKFrameInfo *)frame completionHandler:(void (^)(BOOL))completion {
    if (!frame.isMainFrame || ![self local:web.URL]) { completion(NO); return; }
    NSAlert *alert = [NSAlert new];
    alert.messageText = message;
    [alert addButtonWithTitle:@"OK"];
    [alert addButtonWithTitle:@"Cancel"];
    [alert beginSheetModalForWindow:web.window completionHandler:^(NSModalResponse r) { completion(r == NSAlertFirstButtonReturn); }];
}
@end

// NSApplication runs a modal loop after NSTerminateLater. Schedule the
// reply in that loop even if the worker completes before the delegate returns.
void waffle_completed(int32_t status) {
    @autoreleasepool {
        CFRunLoopRef loop = CFRunLoopGetMain();
        CFRunLoopPerformBlock(loop, (__bridge CFArrayRef)@[NSModalPanelRunLoopMode, NSDefaultRunLoopMode], ^{
            [(WaffleHost *)NSApp.delegate shutdownCompleted:status];
        });
        CFRunLoopWakeUp(loop);
    }
}

int32_t waffle_window(const char *p, size_t n, int32_t smoke, int32_t owner) {
    @autoreleasepool {
        [NSApplication sharedApplication];
        [NSApp setActivationPolicy:smoke ? NSApplicationActivationPolicyAccessory : NSApplicationActivationPolicyRegular];
        WaffleHost *host = [WaffleHost new];
        host.test = smoke != 0;
        host.waitForQuit = smoke == 2 || smoke == 3;
        host.systemQuit = smoke == 3;
        host.ownsServer = owner != 0;
        host.start = [NSURL URLWithString:string(p,n)];
        host.home = [NSURL URLWithString:@"/" relativeToURL:host.start].absoluteURL;
        NSApp.delegate = host;
        [NSApp run];
        // Automatic smoke completion and load failure stop -run directly.
        if (host.ownsServer && !host.terminating) requestShutdown(NO);
        return smoke && !host.loaded ? 1 : 0;
    }
}
