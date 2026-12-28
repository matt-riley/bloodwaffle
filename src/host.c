// Narrow POSIX boundary. The application, permissions, agent and HTTP live in Blood.
#include <fcntl.h>
#include <limits.h>
#include <stdlib.h>
#include <string.h>
#include <stdint.h>
#include <stdio.h>
#include <sys/file.h>
#include <sys/stat.h>
#include <unistd.h>
#ifdef __APPLE__
#include <CommonCrypto/CommonDigest.h>
#include <mach-o/dyld.h>
#include <libproc.h>
#else
#include <openssl/sha.h>
#endif

void bw_sha(const unsigned char *src, size_t n, unsigned char *out, size_t len) {
    if (len != 32 || n > UINT32_MAX) abort();
#ifdef __APPLE__
    if (!CC_SHA256(src, (CC_LONG)n, out)) abort();
#else
    if (!SHA256(src, n, out)) abort();
#endif
}

static int path_arg(char *path, const char *src, size_t n) {
    if (n == 0 || n >= PATH_MAX || memchr(src, 0, n)) return -1;
    memcpy(path, src, n);
    path[n] = 0;
    return 0;
}

int32_t bw_real(const char *src, size_t n, char *out, size_t len) {
    char path[PATH_MAX], full[PATH_MAX];
    if (path_arg(path, src, n) || !realpath(path, full) || strlen(full) > len) return -1;
    memcpy(out, full, strlen(full));
    return (int32_t)strlen(full);
}

// The working directory is a project and may contain an unrelated web/ tree.
// Only serve trusted assets beside the executable unless --web overrides it.
int32_t bw_bin_dir(char *out, size_t len) {
    char path[PATH_MAX];
#ifdef __APPLE__
    char raw[PATH_MAX];
    uint32_t size = sizeof(raw);
    if (_NSGetExecutablePath(raw, &size) != 0 || !realpath(raw, path)) return -1;
#else
    if (!realpath("/proc/self/exe", path)) return -1;
#endif
    const char *slash = strrchr(path, '/');
    if (!slash || (size_t)(slash - path) > len) return -1;
    size_t n = (size_t)(slash - path);
    memcpy(out, path, n);
    return (int32_t)n;
}

// Refuse shared or symlinked state dirs. Hold an advisory lock for the server's lifetime.
int32_t bw_private(const char *src, size_t n, int32_t lock) {
    char path[PATH_MAX];
    if (path_arg(path, src, n)) return -1;
    int fd = open(path, O_RDONLY | O_DIRECTORY | O_NOFOLLOW | O_CLOEXEC);
    if (fd < 0) return -1;
    struct stat st;
    if (fstat(fd, &st) || st.st_uid != geteuid() || (st.st_mode & 0077)) {
        close(fd);
        return -1;
    }
    if (!lock) { close(fd); return 0; }
    int file = openat(fd, "server.lock", O_RDWR | O_CREAT | O_NOFOLLOW | O_CLOEXEC, 0600);
    close(fd);
    if (file < 0) return -1;
    if (flock(file, LOCK_EX | LOCK_NB)) { close(file); return -2; }
    return file;
}

void bw_private_mode(void) { umask(0077); }
void bw_unlock(int32_t fd) { close(fd); }
int32_t bw_pid(void) { return (int32_t)getpid(); }

#include <errno.h>
#include <signal.h>
#include <sys/ioctl.h>
#include <sys/wait.h>
#ifdef __APPLE__
#include <util.h>
#else
#include <pty.h>
#endif

// The shell has exactly the host account's authority. Only Blood's explicit
// machine-access check can allocate a terminal. Input is never passed to -c.
int32_t bw_term_open(const char *src, size_t n, int32_t *master, size_t count) {
    char path[PATH_MAX];
    if (count != 1 || path_arg(path, src, n)) return -1;
    // Give the terminal the same small environment as the agent's Bash tool.
    // Prepare this before forkpty. The child can exec without allocating.
    extern char **environ;
    static const char *keys[] = {
        "HOME=", "USER=", "LOGNAME=", "SHELL=", "PATH=", "TMPDIR=", "LANG=", "LC_ALL="
    };
    char *env[sizeof(keys) / sizeof(keys[0]) + 2] = {"TERM=xterm-256color", NULL};
    size_t used = 1;
    for (size_t i = 0; i < sizeof(keys) / sizeof(keys[0]); ++i) {
        for (char **s = environ; *s; ++s) {
            if (strncmp(*s, keys[i], strlen(keys[i])) == 0) {
                env[used++] = *s;
                break;
            }
        }
    }
    char *args[] = {"sh", "-i", NULL};
    struct winsize ws = {.ws_row = 24, .ws_col = 80};
    int fd;
    pid_t pid = forkpty(&fd, NULL, NULL, &ws);
    if (pid == -1) return -1;
    if (pid == 0) {
        if (chdir(path)) _exit(126);
        signal(SIGINT, SIG_DFL);
        signal(SIGTERM, SIG_DFL);
        signal(SIGPIPE, SIG_DFL);
        sigset_t empty;
        sigemptyset(&empty);
        sigprocmask(SIG_SETMASK, &empty, NULL);
        execve("/bin/sh", args, env);
        _exit(127);
    }
    if (fcntl(fd, F_SETFD, FD_CLOEXEC) == -1 ||
        fcntl(fd, F_SETFL, O_NONBLOCK) == -1) {
        close(fd);
        kill(pid, SIGKILL);
        waitpid(pid, NULL, 0);
        return -1;
    }
    *master = fd;
    return pid;
}

int32_t bw_term_size(int32_t fd, int32_t cols, int32_t rows) {
    struct winsize ws = {.ws_row = (unsigned short)rows, .ws_col = (unsigned short)cols};
    return ioctl(fd, TIOCSWINSZ, &ws);
}

int32_t bw_term_write(int32_t fd, const char *buf, size_t n) {
    ssize_t w = write(fd, buf, n);
    return w < 0 && (errno == EAGAIN || errno == EINTR) ? 0 : (int32_t)w;
}

int32_t bw_term_read(int32_t fd, char *buf, size_t n) {
    ssize_t r = read(fd, buf, n);
    if (r < 0 && (errno == EAGAIN || errno == EINTR)) return 0;
    return r > 0 ? (int32_t)r : -1;
}

// Interactive shells give background jobs separate process groups. Only
// signal a job still in this forkpty session, before reaping its leader.
static void end_job(pid_t session, pid_t member) {
    if (member <= 1 || getsid(member) != session) return;
    pid_t group = getpgid(member);
    if (group > 1 && group != session && group != getpgrp() && getsid(member) == session)
        kill(-group, SIGKILL);
}

static void end_terminal_jobs(pid_t pid, int fd) {
    end_job(pid, tcgetpgrp(fd));
#ifdef __APPLE__
    pid_t children[1024] = {0};
    int count = proc_listchildpids(pid, children, sizeof(children));
    for (int i = 0; i < count && i < 1024; ++i) end_job(pid, children[i]);
#else
    char path[96];
    snprintf(path, sizeof(path), "/proc/%d/task/%d/children", pid, pid);
    FILE *children = fopen(path, "re");
    if (!children) return;
    int child;
    while (fscanf(children, "%d", &child) == 1) end_job(pid, child);
    fclose(children);
#endif
}

void bw_term_close(int32_t pid, int32_t fd) {
    if (pid <= 1) { close(fd); return; }
    if (getsid(pid) == pid) {
        end_terminal_jobs(pid, fd);
        kill(-pid, SIGKILL);
    }
    close(fd);
    if (waitpid(pid, NULL, WNOHANG) == 0) {
        kill(pid, SIGKILL);
        while (waitpid(pid, NULL, 0) < 0 && errno == EINTR) {}
    }
}
int32_t bw_parent_pid(void) { return (int32_t)getppid(); }
