// Address only the specific fixture process. Never quit an app by bundle ID.
#import <AppKit/AppKit.h>
int main(int argc, char **argv) {
    @autoreleasepool {
        if (argc != 3 || atoi(argv[1]) <= 1) return 2;
        NSRunningApplication *app = [NSRunningApplication runningApplicationWithProcessIdentifier:atoi(argv[1])];
        if (!app || ![app.executableURL.path isEqual:@(argv[2])]) return 3;
        return [app terminate] ? 0 : 4;
    }
}
