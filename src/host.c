// Narrow POSIX boundary. The application, permissions, agent and HTTP live in Blood.
#include <fcntl.h>
#include <errno.h>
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

int32_t bw_root_identity(const char *src, size_t n, char *out, size_t len) {
    char path[PATH_MAX];
    struct stat s;
    if (path_arg(path, src, n) || lstat(path, &s) || !S_ISDIR(s.st_mode)) return -1;
    int size = snprintf(out, len, "%llu:%llu", (unsigned long long)s.st_dev, (unsigned long long)s.st_ino);
    return size > 0 && (size_t)size < len ? size : -1;
}

int32_t bw_real(const char *src, size_t n, char *out, size_t len) {
    char path[PATH_MAX], full[PATH_MAX];
    if (path_arg(path, src, n) || !realpath(path, full) || strlen(full) > len) return -1;
    memcpy(out, full, strlen(full));
    return (int32_t)strlen(full);
}

static int editable_source(const struct stat *st) {
    return S_ISREG(st->st_mode) && st->st_nlink == 1 && st->st_uid == geteuid()
        && (st->st_mode & S_IWUSR) && !(st->st_mode & (S_ISUID | S_ISGID | S_ISVTX));
}

int32_t bw_file_writable(const char *src, size_t n) {
    char path[PATH_MAX];
    struct stat st;
    return !path_arg(path, src, n) && !lstat(path, &st) && editable_source(&st)
        && !access(path, W_OK);
}

static int sync_file(int fd) {
    int status;
    do { status = fsync(fd); } while (status < 0 && errno == EINTR);
    return status;
}

static int names_file(int dir, const char *name, int fd) {
    struct stat current, opened;
    return !fstat(fd, &opened) && !fstatat(dir, name, &current, AT_SYMLINK_NOFOLLOW)
        && current.st_dev == opened.st_dev && current.st_ino == opened.st_ino;
}

// Walk an absolute, normalised path. Only an agent creating a file can
// create missing components, and only beneath its existing project root.
static int pin_parent(char *path, char **leaf, size_t root_len) {
    const int flags = O_RDONLY | O_DIRECTORY | O_NOFOLLOW | O_CLOEXEC;
    if (path[0] != '/') return -1;
    int dir = open("/", flags);
    if (dir < 0) return -1;
    char *name = path + 1;
    for (;;) {
        char *slash = strchr(name, '/');
        if (slash) *slash = 0;
        if (!*name || !strcmp(name, "..") || !strcmp(name, ".")) break;
        if (!slash) {
            *leaf = name;
            return dir;
        }
        int next = openat(dir, name, flags);
        if (next < 0 && errno == ENOENT && root_len && (size_t)(name - path) >= root_len) {
            if (mkdirat(dir, name, 0700) && errno != EEXIST) break;
            if (sync_file(dir)) break;
            next = openat(dir, name, flags);
        }
        if (next < 0) break;
        close(dir);
        dir = next;
        *slash = '/';
        name = slash + 1;
    }
    close(dir);
    return -1;
}

static int current_parent(char *path, int dir) {
    char *name;
    int other = pin_parent(path, &name, 0);
    if (other < 0) return 0;
    struct stat a, b;
    int same = !fstat(dir, &a) && !fstat(other, &b) && a.st_dev == b.st_dev && a.st_ino == b.st_ino;
    close(other);
    return same;
}

static int write_stage(int fd, const char *data, size_t length) {
    for (size_t at = 0; at < length; ) {
        ssize_t w = write(fd, data + at, length - at);
        if (w < 0 && errno == EINTR) continue;
        if (w <= 0) return -1;
        at += w;
    }
    return 0;
}

// Return 0 after sync, 1 on a competing change, -1 on an I/O or permission
// failure before publication, and 2 after publication if finalisation failed.
int32_t bw_replace_file(const char *src, size_t n, const char *prior, size_t prior_len,
                        const char *text, size_t len, const char *tmp, size_t tmp_len) {
    char path[PATH_MAX], temp[PATH_MAX];
    if (path_arg(path, src, n) || path[0] != '/' || path_arg(temp, tmp, tmp_len)
        || strchr(temp, '/')) return -1;
    char *name;
    int dir = pin_parent(path, &name, 0), fd = -1, out = -1, result = -1;
    if (dir < 0) return -1;

    struct stat before, after;
    fd = openat(dir, name, O_RDWR | O_NONBLOCK | O_NOFOLLOW | O_CLOEXEC);
    if (fd < 0 || fstat(fd, &before) || !editable_source(&before)) goto done;
    out = openat(dir, temp, O_WRONLY | O_CREAT | O_EXCL | O_CLOEXEC, 0600);
    if (out < 0 || write_stage(out, text, len)) goto done;
    struct stat staged;
    if (fstat(out, &staged)) goto done;
    if (staged.st_gid != before.st_gid && fchown(out, (uid_t)-1, before.st_gid)) goto done;
    if (fchmod(out, before.st_mode & 0777) || sync_file(out) || fstat(out, &staged)
        || !editable_source(&staged) || staged.st_gid != before.st_gid
        || staged.st_mode != before.st_mode || staged.st_size != (off_t)len) goto done;

    if (before.st_size != (off_t)prior_len) { result = 1; goto done; }
    for (size_t at = 0; at < prior_len; ) {
        char buf[8192];
        ssize_t r = read(fd, buf, sizeof buf);
        if (r < 0 && errno == EINTR) continue;
        if (r < 0) goto done;
        if (r == 0 || (size_t)r > prior_len - at || memcmp(buf, prior + at, r)) {
            result = 1;
            goto done;
        }
        at += r;
    }
    if (!current_parent(path, dir) || !names_file(dir, temp, out)) goto done;
    if (fstatat(dir, name, &after, AT_SYMLINK_NOFOLLOW)) {
        if (errno == ENOENT) result = 1;
        goto done;
    }
    // Narrow the race with external writers. POSIX rename is not a CAS.
    result = 1;
    if (before.st_ino != after.st_ino
        || before.st_dev != after.st_dev || before.st_size != after.st_size
        || before.st_mode != after.st_mode || before.st_gid != after.st_gid
        || !editable_source(&after)) goto done;
#ifdef __APPLE__
    if (before.st_ctimespec.tv_sec != after.st_ctimespec.tv_sec ||
        before.st_ctimespec.tv_nsec != after.st_ctimespec.tv_nsec) goto done;
#else
    if (before.st_ctim.tv_sec != after.st_ctim.tv_sec ||
        before.st_ctim.tv_nsec != after.st_ctim.tv_nsec) goto done;
#endif
    result = renameat(dir, temp, dir, name);
    if (result == 0 && sync_file(dir)) result = 2;
done:
    if (out >= 0) {
        if ((result < 0 || result == 1) && names_file(dir, temp, out)) unlinkat(dir, temp, 0);
        close(out);
    }
    if (fd >= 0) close(fd);
    close(dir);
    return result;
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

// A hard link publishes all bytes at once without replacing a competitor.
// If the filesystem cannot do this, never fall back to a truncating open.
int32_t bw_create_file(const char *root, size_t rn, const char *src, size_t n,
                       const char *data, size_t len, const char *tmp, size_t tmp_len) {
    char path[PATH_MAX], temp[PATH_MAX], *name;
    if (path_arg(path, src, n) || !rn || rn >= n || memcmp(root, path, rn)
        || (rn != 1 && path[rn] != '/') || path_arg(temp, tmp, tmp_len)
        || strchr(temp, '/')) return -1;
    int dir = pin_parent(path, &name, rn), out = -1, result = -1;
    if (dir < 0) return -1;
    struct stat folder, staged;
    if (!strcmp(name, temp) || fstat(dir, &folder)) goto done;
    out = openat(dir, temp, O_WRONLY | O_CREAT | O_EXCL | O_CLOEXEC, 0600);
    if (out < 0 || write_stage(out, data, len) || fstat(out, &staged)) goto done;
    mode_t mode = (folder.st_mode & S_IWGRP) && folder.st_gid == staged.st_gid ? 0660 : 0600;
    if (fchmod(out, mode) || sync_file(out) || fstat(out, &staged)
        || !editable_source(&staged) || staged.st_size != (off_t)len || (staged.st_mode & 0777) != mode
        || !current_parent(path, dir) || !names_file(dir, temp, out)) goto done;
    if (linkat(dir, temp, dir, name, 0)) {
        if (errno == EEXIST) result = 1;
        goto done;
    }
    result = 0;
done:
    if (out >= 0) {
        int removed = names_file(dir, temp, out) && !unlinkat(dir, temp, 0);
        if (result == 0 && (sync_file(dir) || !removed)) result = 2;
        close(out);
    }
    close(dir);
    return result;
}

// Refuse shared or symlinked state dirs. Hold an advisory lock for the server's lifetime.
int32_t bw_private(const char *src, size_t n, int32_t lock) {
    char path[PATH_MAX];
    if (path_arg(path, src, n)) return -1;
    int fd = open(path, O_RDONLY | O_DIRECTORY | O_NOFOLLOW | O_CLOEXEC);
    if (fd < 0) return errno == ENOENT ? -3 : -1;
    struct stat st;
    if (fstat(fd, &st) || st.st_uid != geteuid() || (st.st_mode & 0077)) {
        close(fd);
        return -1;
    }
    if (!lock) { close(fd); return 0; }
    int file = openat(fd, "server.lock", O_RDWR | O_CREAT | O_NOFOLLOW | O_CLOEXEC, 0600);
    close(fd);
    if (file < 0) return -1;
    int rc;
    do { rc = flock(file, LOCK_EX | LOCK_NB); } while (rc && errno == EINTR);
    if (rc) {
        int busy = errno == EWOULDBLOCK || errno == EAGAIN;
        close(file);
        return busy ? -2 : -4;
    }
    return file;
}

void bw_private_mode(void) { umask(0077); }
void bw_unlock(int32_t fd) { close(fd); }
int32_t bw_pid(void) { return (int32_t)getpid(); }

#include <signal.h>
#include <sys/ioctl.h>
#include <sys/wait.h>
#ifdef __APPLE__
#include <util.h>
#else
#include <pty.h>
#include <dirent.h>
#include <sys/syscall.h>
#endif

static int configure_master(int fd) {
    int desc = fcntl(fd, F_GETFD);
    int flags = fcntl(fd, F_GETFL);
    return desc != -1 && flags != -1 &&
        fcntl(fd, F_SETFD, desc | FD_CLOEXEC) != -1 &&
        fcntl(fd, F_SETFL, flags | O_NONBLOCK) != -1;
}

static pid_t reap_child(pid_t pid, int flags) {
    pid_t result;
    do { result = waitpid(pid, NULL, flags); } while (result < 0 && errno == EINTR);
    return result;
}

// Only the slave terminal on 0, 1 and 2 belongs in the shell. Inspect the
// child after fork so an opening file or socket in another server thread
// cannot race a parent-side snapshot. Do not allocate in the child.
static void close_shell_descriptors(long limit) {
#ifdef __APPLE__
    struct proc_fdinfo fds[256];
    int bytes = proc_pidinfo(getpid(), PROC_PIDLISTFDS, 0, fds, sizeof(fds));
    if (bytes > 0 && bytes < (int)sizeof(fds)) {
        for (int i = 0; i < bytes / (int)sizeof(fds[0]); ++i)
            if (fds[i].proc_fd > 2) close(fds[i].proc_fd);
        return;
    }
#elif defined(SYS_close_range)
    if (!syscall(SYS_close_range, 3u, UINT_MAX, 0u)) return;
#endif
    // Older kernels or a full descriptor list.
    if (limit < 3 || limit > INT_MAX) _exit(126);
    for (int fd = 3; fd < limit; ++fd) close(fd);
}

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
#ifdef __APPLE__
    // Finder and minimal launch environments may omit a locale. Without
    // UTF-8, macOS sh's line editor drops non-ASCII characters from input.
    // An absent LANG leaves one free entry in the allowlisted array.
    if (!getenv("LANG") && !getenv("LC_ALL")) env[used++] = "LANG=en_US.UTF-8";
#endif
    char *args[] = {"sh", "-i", NULL};
    struct winsize ws = {.ws_row = 24, .ws_col = 80};
    long limit = sysconf(_SC_OPEN_MAX);
    int fd;
    pid_t pid = forkpty(&fd, NULL, NULL, &ws);
    if (pid == -1) return -1;
    if (pid == 0) {
        if (chdir(path)) _exit(126);
        close_shell_descriptors(limit);
        const int defaults[] = {SIGHUP, SIGINT, SIGQUIT, SIGTERM, SIGPIPE, SIGCHLD, SIGTSTP, SIGTTIN, SIGTTOU};
        for (size_t i = 0; i < sizeof(defaults) / sizeof(*defaults); ++i)
            if (signal(defaults[i], SIG_DFL) == SIG_ERR) _exit(126);
        sigset_t empty;
        sigemptyset(&empty);
        if (sigprocmask(SIG_SETMASK, &empty, NULL)) _exit(126);
        execve("/bin/sh", args, env);
        _exit(127);
    }
    if (!configure_master(fd)) {
        close(fd);
        kill(pid, SIGKILL);
        // The owner will reap this child outside the server mutex.
        *master = -1;
        return pid;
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
    if (w < 0 && (errno == EAGAIN || errno == EWOULDBLOCK || errno == EINTR)) return 0;
    return w == 0 && n ? -1 : (int32_t)w;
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
    if (group > 1 && group != getpgrp() && getsid(member) == session && getpgid(member) == group)
        kill(-group, SIGKILL);
}

// A pipeline or a nested interactive shell can start more job-control
// groups, even after its parent exits. The unreaped session leader keeps
// the session ID reserved while we find those groups. Never follow setsid.
static void end_terminal_jobs(pid_t pid, int fd) {
    if (fd >= 0) end_job(pid, tcgetpgrp(fd));
#ifdef __APPLE__
    int size = proc_listpids(PROC_ALL_PIDS, 0, NULL, 0);
    if (size <= 0 || size > INT_MAX - 4096) return;
    size += 4096;
    pid_t *members = malloc((size_t)size);
    if (!members) return;
    int bytes = proc_listpids(PROC_ALL_PIDS, 0, members, size);
    for (int i = 0; i < bytes / (int)sizeof(pid_t); ++i) end_job(pid, members[i]);
    free(members);
#else
    DIR *processes = opendir("/proc");
    if (!processes) return;
    struct dirent *entry;
    while ((entry = readdir(processes))) {
        char *end;
        long member = strtol(entry->d_name, &end, 10);
        if (!*end && member > 1 && member <= INT_MAX) end_job(pid, (pid_t)member);
    }
    closedir(processes);
#endif
}

void bw_term_close(int32_t pid, int32_t fd) {
    if (pid <= 1) { close(fd); return; }
    // macOS stops reporting a session for an exited leader. Verify this is
    // still our child and reserve its PID until both scans are complete.
    // A repeated close must leave recycled descriptors and processes alone.
    siginfo_t info = {0};
    int status;
    do { status = waitid(P_PID, pid, &info, WNOHANG | WNOWAIT | WEXITED); }
    while (status < 0 && errno == EINTR);
    if (status < 0) return;
    if (getsid(pid) == pid && getpgid(pid) == pid) kill(-pid, SIGSTOP);
    end_terminal_jobs(pid, fd);
    end_job(pid, pid);
    end_terminal_jobs(pid, fd);
    if (fd >= 0) close(fd);
    if (reap_child(pid, WNOHANG) == 0) {
        kill(pid, SIGKILL);
        reap_child(pid, 0);
    }
}
int32_t bw_parent_pid(void) { return (int32_t)getppid(); }
