// Address only the specific fixture process. Never quit an app by bundle ID.
#import <AppKit/AppKit.h>
int main(int argc, char **argv) {
    @autoreleasepool {
        if (argc != 3) return 2;
        char *end = NULL;
        long pid = strtol(argv[1], &end, 10);
        if (pid <= 1 || pid > INT_MAX || !end || *end != '\0') return 2;
        NSRunningApplication *app = [NSRunningApplication runningApplicationWithProcessIdentifier:(pid_t)pid];
        if (!app || ![app.executableURL.path isEqual:@(argv[2])]) return 3;
        if (![app terminate]) return 4;
        printf("Requested quit for PID %ld\n", pid);
        return 0;
    }
}
