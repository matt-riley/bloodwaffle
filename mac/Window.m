#import <AppKit/AppKit.h>
#include <unistd.h>

int32_t waffle_launcher_pid(void) { return (int32_t)getpid(); }

static NSString *string(const char *p, size_t n) {
    return [[NSString alloc] initWithBytes:p length:n encoding:NSUTF8StringEncoding];
}

int32_t waffle_resources(char *out, size_t len) {
    @autoreleasepool {
        const char *path = NSBundle.mainBundle.resourcePath.fileSystemRepresentation;
        if (!path || strlen(path) > len) return -1;
        memcpy(out, path, strlen(path));
        // Finder's PATH normally omits Homebrew and the user's tool shims.
        NSMutableArray<NSString *> *entries = [NSMutableArray array];
        for (NSString *entry in [NSProcessInfo.processInfo.environment[@"PATH"] componentsSeparatedByString:@":"]) {
            if (entry.length) [entries addObject:entry];
        }
        if (!entries.count) [entries addObjectsFromArray:@[@"/usr/bin", @"/bin", @"/usr/sbin", @"/sbin"]];
        NSString *pathEnv = [NSString stringWithFormat:@"%@:%@/.local/share/mise/shims:%@/.local/bin:/opt/homebrew/bin:/usr/local/bin",
            [entries componentsJoinedByString:@":"], NSHomeDirectory(), NSHomeDirectory()];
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
