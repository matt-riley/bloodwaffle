// Exercise the AppKit delegate without opening panels on the user's desktop.
#import "../mac/Window.m"
#include <assert.h>

@interface TestApplication : NSApplication
@property NSWindow *simulatedKey;
@end
@implementation TestApplication
- (NSWindow *)keyWindow { return self.simulatedKey; }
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
    NSWindow *window = [NSWindow new];
    BrowserProbe *web = [[BrowserProbe alloc] initWithFrame:NSMakeRect(0,0,640,480)
        configuration:[WKWebViewConfiguration new]];
    window.contentView = web;
    host.windows = [NSMutableArray arrayWithObject:window];
    app.simulatedKey = window;
    commands(host);
    assert(web.commands == 4);

    NSAlert *alert = [NSAlert new];
    [alert addButtonWithTitle:@"OK"];
    for (NSWindow *panel in @[alert.window, [NSPanel new], NSOpenPanel.openPanel, NSSavePanel.savePanel]) {
        app.simulatedKey = panel;
        commands(host);
        assert(web.commands == 4);
    }
    app.simulatedKey = nil;
    commands(host);
    assert(web.commands == 4);
    app.simulatedKey = window;
    window.contentView = [NSView new];
    commands(host);
    app.simulatedKey = nil;
    puts("AppKit commands ignore panels, alerts and non-browser views");
}

int main(void) {
    @autoreleasepool {
        TestApplication *app = [TestApplication sharedApplication];
        [app setActivationPolicy:NSApplicationActivationPolicyAccessory];
        testWindowCommands(app);
    }
    return 0;
}
