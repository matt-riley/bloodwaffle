// Exercise the AppKit delegate without opening panels on the user's desktop.
#import "../mac/Window.m"
#include <assert.h>

@interface TestApplication : NSApplication
@property NSWindow *simulatedKey;
@end
@implementation TestApplication
- (NSWindow *)keyWindow { return self.simulatedKey; }
@end

@interface BrowserWindowProbe : NSWindow
@property NSWindow *simulatedSheet;
@end
@implementation BrowserWindowProbe
- (NSWindow *)attachedSheet { return self.simulatedSheet ?: super.attachedSheet; }
@end

@interface BrowserProbe : WKWebView
@property NSUInteger commands;
@end
@implementation BrowserProbe
- (WKNavigation *)reload { self.commands++; return nil; }
- (WKNavigation *)goBack { self.commands++; return nil; }
- (WKNavigation *)goForward { self.commands++; return nil; }
- (WKNavigation *)loadRequest:(NSURLRequest *)request { self.commands++; return nil; }
@end

static void commands(WaffleHost *host) {
    [host reload:nil];
    [host goBack:nil];
    [host goForward:nil];
    [host goHome:nil];
}

static void testWindowCommands(TestApplication *app) {
    WaffleHost *host = [WaffleHost new];
    host.home = [NSURL URLWithString:@"http://127.0.0.1:8798/"];
    BrowserWindowProbe *window = [BrowserWindowProbe new];
    BrowserProbe *web = [[BrowserProbe alloc] initWithFrame:NSMakeRect(0,0,640,480)
        configuration:[WKWebViewConfiguration new]];
    window.contentView = web;
    host.windows = [NSMutableArray arrayWithObject:window];
    app.simulatedKey = window;
    commands(host);
    assert(web.commands == 4);

    NSAlert *alert = [NSAlert new];
    [alert addButtonWithTitle:@"OK"];
    // File pickers depend on a separate service that can be unavailable on
    // CI. Exercise both ways a sheet can affect the key window locally.
    NSMenuItem *reload = [[NSMenuItem alloc] initWithTitle:@"Reload" action:@selector(reload:) keyEquivalent:@"r"];
    for (NSWindow *panel in @[alert.window, [NSPanel new]]) {
        app.simulatedKey = panel;
        commands(host);
        assert(web.commands == 4);
        assert(![host validateMenuItem:reload]);
        app.simulatedKey = window;
        window.simulatedSheet = panel;
        commands(host);
        assert(web.commands == 4);
        assert(![host validateMenuItem:reload]);
        window.simulatedSheet = nil;
        assert([host validateMenuItem:reload]);
    }
    __block NSUInteger cancellations = 0;
    [host presentFilePanel:nil window:window reply:^(NSModalResponse response) {
        assert(response == NSModalResponseCancel);
        cancellations++;
    }];
    assert(cancellations == 1);
    app.simulatedKey = nil;
    commands(host);
    assert(web.commands == 4);
    app.simulatedKey = window;
    window.contentView = [NSView new];
    commands(host);
    app.simulatedKey = nil;
    puts("AppKit commands ignore panels, alerts and non-browser views");
}

@interface QuitHost : WaffleHost
@property NSModalResponse choice;
@property NSUInteger warnings;
@end
@implementation QuitHost
- (NSModalResponse)quitChoice:(NSAlert *)alert {
    self.warnings++;
    assert(alert.buttons.count == 3);
    assert([alert.buttons.firstObject.title isEqual:@"Keep Server Running"]);
    assert([alert.buttons[1].title isEqual:@"Cancel"]);
    assert(alert.buttons.lastObject.hasDestructiveAction);
    assert([alert.informativeText containsString:@"coding turns"]);
    return self.choice;
}
@end

static void testQuitChoices(void) {
    QuitHost *host = [QuitHost new];
    NSWindow *window = [NSWindow new];
    host.windows = [NSMutableArray arrayWithObjects:window, [NSWindow new], nil];
    host.ownsServer = YES;
    assert([host windowShouldClose:window] && !host.warnings);
    [host.windows removeLastObject];
    host.choice = NSAlertSecondButtonReturn;
    assert(![host windowShouldClose:window] && host.warnings == 1);
    host.choice = NSAlertFirstButtonReturn;
    assert([host windowShouldClose:window] && host.keepRunning);
    host.choice = NSAlertThirdButtonReturn;
    assert([host windowShouldClose:window] && !host.keepRunning);
    host.ownsServer = NO;
    assert([host windowShouldClose:window] && host.warnings == 3);
    assert([host applicationShouldTerminate:NSApp] == NSTerminateNow);
    host.ownsServer = YES;
    host.choice = NSAlertSecondButtonReturn;
    assert([host applicationShouldTerminate:NSApp] == NSTerminateCancel);
    host.choice = NSAlertFirstButtonReturn;
    assert([host applicationShouldTerminate:NSApp] == NSTerminateLater);
    assert(host.keepRunning);
    assert([host applicationShouldTerminate:NSApp] == NSTerminateLater);
    assert(![host windowShouldClose:window]);
    assert(waffle_choice() == 2);
    QuitHost *stop = [QuitHost new];
    stop.ownsServer = YES;
    stop.choice = NSAlertThirdButtonReturn;
    assert([stop applicationShouldTerminate:NSApp] == NSTerminateLater);
    assert(waffle_choice() == 1);
    puts("Last-window and app quits respect ownership, cancellation, keep and explicit stop");
}

// Keep the real WKNavigationDelegate and WKUIDelegate paths. Only the
// final presentation of a blocking alert is replaced for unattended CI.
@interface NavigationHost : WaffleHost
@property NSAlert *alert;
@property (copy) void (^reply)(NSModalResponse);
@property NSUInteger loads;
@end
@implementation NavigationHost
- (void)presentRetry:(NSAlert *)alert window:(NSWindow *)window reply:(void (^)(NSModalResponse))reply {
    self.alert = alert;
    self.reply = reply;
}
- (void)webView:(WKWebView *)web didFinishNavigation:(WKNavigation *)navigation {
    [super webView:web didFinishNavigation:navigation];
    self.loads++;
}
@end

static void waitFor(BOOL (^ready)(void), NSString *reason) {
    NSDate *end = [NSDate dateWithTimeIntervalSinceNow:10];
    while (!ready() && end.timeIntervalSinceNow > 0) {
        [NSRunLoop.currentRunLoop runUntilDate:[NSDate dateWithTimeIntervalSinceNow:0.025]];
    }
    NSCAssert(ready(), @"%@", reason);
}

static NSTask *startServer(NSString *binary, NSString *folder, NSString *port) {
    NSTask *task = [NSTask new];
    task.executableURL = [NSURL fileURLWithPath:binary];
    task.arguments = @[@"server", @"--dir", [folder stringByAppendingPathComponent:@"navigation"],
        @"--folder", folder, @"--port", port, @"--watch-parent", @"--no-login-link"];
    NSPipe *pipe = [NSPipe pipe];
    task.standardOutput = pipe;
    NSError *error = nil;
    BOOL launched = [task launchAndReturnError:&error];
    NSCAssert(launched, @"Could not launch the fixture: %@", error);
    NSCAssert(pipe.fileHandleForReading.availableData.length, @"Test server never started");
    return task;
}

static void testNavigation(NSString *binary, NSString *root, NSString *port) {
    NavigationHost *host = [NavigationHost new];
    host.home = [NSURL URLWithString:[NSString stringWithFormat:@"http://127.0.0.1:%@/", port]];
    host.store = WKWebsiteDataStore.nonPersistentDataStore;
    host.windows = [NSMutableArray new];
    host.test = YES;
    NSTask *server = startServer(binary, root, port);
    @try {
        [host newWindow:nil];
        WKWebView *web = (WKWebView *)host.windows.firstObject.contentView;
        waitFor(^BOOL { return host.loads == 1; }, @"Initial navigation failed");
        [web evaluateJavaScript:@"const a=document.createElement('a');a.href='/health';"
            "a.target='_blank';a.rel='noopener noreferrer';document.body.append(a);a.click()"
            completionHandler:^(__unused id result, NSError *error) { NSCAssert(!error, @"%@", error); }];
        waitFor(^BOOL { return host.loads >= 2 && [web.URL.path isEqual:@"/health"]; },
            @"Local new-window link did not navigate");
        NSCAssert(host.windows.count == 1, @"Unexpected popup");
        NSCAssert(![host local:[NSURL URLWithString:@"http://localhost:8798/"]], @"Only the original host is local");
        [server terminate];
        [server waitUntilExit];
        [web reload];
        waitFor(^BOOL { return host.alert != nil; }, @"A failed reload did not offer a retry");
        NSCAssert([host.alert.buttons.firstObject.title isEqual:@"Retry"], @"Missing retry button");
        NSCAssert(![host.alert.informativeText containsString:@"#owner="], @"Secret in the connection alert");
        server = startServer(binary, root, port);
        NSUInteger initial = host.loads;
        host.reply(NSAlertFirstButtonReturn);
        host.reply = nil;
        host.alert = nil;
        waitFor(^BOOL { return host.loads > initial; }, @"Retry did not reconnect");
        NSCAssert([web.URL.path isEqual:@"/health"], @"Retry did not restore the local destination");
        NSError *cancelled = [NSError errorWithDomain:NSURLErrorDomain code:NSURLErrorCancelled userInfo:nil];
        [host webView:web didFailProvisionalNavigation:nil withError:cancelled];
        NSCAssert(!host.alert, @"Normal cancellation interrupted the user");
        puts("WebKit followed a local link, reported a failed reload and reconnected");
    } @finally {
        if (server.running) { [server terminate]; [server waitUntilExit]; }
    }
}

int main(int argc, const char *argv[]) {
    @autoreleasepool {
        TestApplication *app = [TestApplication sharedApplication];
        [app setActivationPolicy:NSApplicationActivationPolicyAccessory];
        testWindowCommands(app);
        testQuitChoices();
        if (argc == 4) testNavigation(@(argv[1]), @(argv[2]), @(argv[3]));
    }
    return 0;
}
