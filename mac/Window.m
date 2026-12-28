#import <AppKit/AppKit.h>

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
