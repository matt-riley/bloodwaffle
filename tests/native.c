// Deterministic syscall failures against the same wrappers used in production.
#include <assert.h>
#include <arpa/inet.h>
#include <poll.h>
#include <sys/socket.h>
#include <errno.h>
#include <sys/file.h>
#include <sys/wait.h>
#include <stdlib.h>
#include <unistd.h>
#include <sys/stat.h>
#include <stdio.h>
#include <signal.h>
static int inspect_child(const char *, char *const[], char *const[]);
static int read_fault, sync_fault, read_attempts, sync_calls;
static const char *swap_from, *swap_to;
static ssize_t test_read(int fd, void *data, size_t count) {
    if (read_fault && !read_attempts++) {
        errno = read_fault;
        return -1;
    }
    return read(fd, data, count);
}
static int test_sync(int fd) {
    struct stat st;
    assert(!fstat(fd, &st));
    ++sync_calls;
    if (swap_from && !S_ISDIR(st.st_mode)) {
        assert(!rename(swap_from, swap_to));
        swap_from = NULL;
    }
    if (sync_fault == (S_ISDIR(st.st_mode) ? 2 : 1)) {
        errno = EIO;
        return -1;
    }
    return fsync(fd);
}
static int lock_error;
static int waits = -1;
static int test_lock(int fd, int flags) {
    (void)fd; (void)flags;
    errno = lock_error;
    return -1;
}
static pid_t test_wait(pid_t pid, int *status, int flags) {
    if (waits < 0) return waitpid(pid, status, flags);
    if (!waits++) { errno = EINTR; return -1; }
    return pid;
}
static int link_error;
static int test_linkat(int src, const char *from, int dst, const char *to, int flags) {
    if (link_error) {
        errno = link_error;
        return -1;
    }
    return linkat(src, from, dst, to, flags);
}
static int write_scenario, write_calls;
static ssize_t test_write(int fd, const void *buf, size_t count) {
    if (!write_scenario) return write(fd, buf, count);
    assert(++write_calls <= 8);
    if (write_calls == 2) {
        if (write_scenario == 2) return 0;
        errno = write_scenario == 1 ? EINTR : write_scenario == 4 ? EAGAIN : ENOSPC;
        return -1;
    }
    return write(fd, buf, count > 2 ? 2 : count);
}
#define read test_read
#define fsync test_sync
#define write test_write
#define flock test_lock
#define waitpid test_wait
#define execve inspect_child
#define linkat test_linkat
#include "../src/host.c"
#undef linkat
#undef waitpid
#undef execve
#undef flock
#undef write
#undef fsync
#undef read
#include <curl/curl.h>
static int fail_add;
static CURLMcode test_add(CURLM *multi, CURL *easy) {
    if (fail_add) return CURLM_OUT_OF_MEMORY;
    return curl_multi_add_handle(multi, easy);
}
#define curl_multi_add_handle test_add
#include "../src/transport.c"
#undef curl_multi_add_handle
#include "terminal.h"

static void check_empty(int id) {
    Transfer *t = &transfers[id - 1];
    assert(!t->multi && !t->easy && !t->headers && !t->bytes);
    assert(!t->size && !t->capacity && !t->offset && !t->limit && !t->done);
    assert(!bw_status(id) && !bw_retry_after(id));
    char out;
    assert(bw_receive(id, &out, 1) == -1);
}

static void transfer_faults(void) {
    const char url[] = "http://127.0.0.1:1/model", headers[] = "First: 1\nSecond: 2";
    fail_add = 1; // Fail after libcurl has copied the request and allocated both handles.
    assert(!bw_connect(url, strlen(url), headers, strlen(headers), "{}", 2));
    check_empty(1);
    fail_add = 0;
    for (int id = 1; id <= slots; ++id) {
        assert(bw_connect(url, strlen(url), headers, strlen(headers), "{}", 2) == id);
    }
    assert(!bw_connect(url, strlen(url), headers, strlen(headers), "{}", 2));
    Transfer *t = &transfers[0];
    assert(!receive(NULL, 0, 1, t) && !receive(NULL, SIZE_MAX, 2, t) && !t->bytes);
    const size_t limit = 16u * 1024 * 1024;
    char fragment[64 * 1024] = {0};
    for (size_t n = 0; n < limit; n += sizeof(fragment)) {
        fragment[0] = (char)(n / sizeof(fragment));
        assert(receive(fragment, 1, sizeof(fragment), t) == sizeof(fragment));
        assert(t->capacity >= t->size && t->capacity <= limit);
    }
    assert(t->size == limit && !t->done);
    for (size_t n = 0; n < limit; n += sizeof(fragment)) {
        assert(bw_receive(1, fragment, sizeof(fragment)) == sizeof(fragment));
        assert(fragment[0] == (char)(n / sizeof(fragment)));
    }
    assert(!t->offset && !t->size);
    for (size_t n = 0; n < limit; n += sizeof(fragment))
        assert(receive(fragment, 1, sizeof(fragment), t) == sizeof(fragment));
    assert(!receive("x", 1, 1, t) && t->done == -2 && t->size == limit);
    for (int id = 1; id <= slots; ++id) {
        bw_disconnect(id);
        bw_disconnect(id);
        check_empty(id);
    }
    // Configure the real endpoint without driving curl or sending a request.
    const char jev[] = "https://api.typesafe.ai/v1/systemone";
    assert(bw_connect(jev, strlen(jev), "", 0, "{}", 2) == 1);
    assert(t->limit == sizeof(fragment));
    assert(receive(fragment, 1, sizeof(fragment), t) == sizeof(fragment));
    assert(t->capacity == sizeof(fragment) && !t->done);
    assert(!receive("x", 1, 1, t) && t->done == -2 && t->size == sizeof(fragment));
    bw_disconnect(1);
    check_empty(1);
}

static int listener(int *port) {
    int fd = socket(AF_INET, SOCK_STREAM, 0);
    struct sockaddr_in addr = {.sin_family = AF_INET, .sin_addr.s_addr = htonl(INADDR_LOOPBACK)};
    socklen_t len = sizeof(addr);
    assert(fd >= 0 && !bind(fd, (struct sockaddr *)&addr, len));
    assert(!listen(fd, 1) && !getsockname(fd, (struct sockaddr *)&addr, &len));
    *port = ntohs(addr.sin_port);
    return fd;
}

// Pin the fictional model domain to loopback. Both the model socket and the
// proxy socket belong to this process. No requests leave the fixture.
static void proxy_route(const char *host, const char *bypass, int direct) {
    int model_port, proxy_port;
    struct pollfd pair[] = {{listener(&model_port), POLLIN, 0}, {listener(&proxy_port), POLLIN, 0}};
    char url[128], proxy[128], entry[128];
    snprintf(url, sizeof(url), "http://%s:%d/v1", host, model_port);
    snprintf(proxy, sizeof(proxy), "http://127.0.0.1:%d", proxy_port);
    snprintf(entry, sizeof(entry), "%s:%d:127.0.0.1", host, model_port);
    assert(!setenv("http_proxy", proxy, 1));
    assert(!unsetenv("no_proxy") && !setenv("NO_PROXY", bypass, 1));
    int id = bw_connect(url, strlen(url), "", 0, "{}", 2);
    assert(id > 0);
    struct curl_slist *resolve = curl_slist_append(NULL, entry);
    assert(resolve && curl_easy_setopt(transfers[id-1].easy, CURLOPT_RESOLVE, resolve) == CURLE_OK);
    char out[16];
    for (int i = 0; i < 100; ++i) {
        assert(bw_receive(id, out, sizeof(out)) >= 0);
        if (poll(pair, 2, 20) > 0) break;
    }
    assert(pair[direct ? 0 : 1].revents & POLLIN);
    assert(!pair[direct ? 1 : 0].revents);
    bw_disconnect(id);
    check_empty(id);
    curl_slist_free_all(resolve);
    close(pair[0].fd);
    close(pair[1].fd);
}

static void staged_writes(const char *root) {
    char dir[PATH_MAX], path[PATH_MAX], temp[PATH_MAX];
    assert(realpath(root, dir));
    assert(snprintf(path, sizeof(path), "%s/file", dir) < PATH_MAX);
    assert(snprintf(temp, sizeof(temp), "%s/staged", dir) < PATH_MAX);
    for (int scenario = 1; scenario <= 3; ++scenario) {
        int fd = open(path, O_WRONLY | O_CREAT | O_EXCL, 0600);
        assert(fd >= 0 && !fchmod(fd, 0751) && write(fd, "old", 3) == 3 && !close(fd));
        write_scenario = scenario;
        write_calls = 0;
        int result = bw_replace_file(path, strlen(path), "old", 3, "new bytes", 9, "staged", 6);
        write_scenario = 0;
        assert(result == (scenario == 1 ? 0 : -1));
        assert(write_calls == (scenario == 1 ? 6 : 2));
        assert(access(temp, F_OK) == -1 && errno == ENOENT);
        char buf[16] = {0};
        struct stat st;
        fd = open(path, O_RDONLY);
        assert(fd >= 0 && !fstat(fd, &st) && (st.st_mode & 07777) == 0751);
        assert(read(fd, buf, sizeof(buf)) == (scenario == 1 ? 9 : 3));
        assert(!strcmp(buf, scenario == 1 ? "new bytes" : "old"));
        assert(!close(fd) && !unlink(path));
    }
}

static void replacement_faults(const char *root) {
    char dir[PATH_MAX], path[PATH_MAX], temp[PATH_MAX];
    assert(realpath(root, dir));
    assert(snprintf(path, sizeof(path), "%s/file", dir) < PATH_MAX);
    assert(snprintf(temp, sizeof(temp), "%s/staged", dir) < PATH_MAX);
    struct example {
        int read_error, sync_error;
        const char *expected;
        int result, syncs;
    } table[] = {
        {EINTR, 0, "old", 0, 2},
        {EIO, 0, "old", -1, 1},
        {0, 0, "bad", 1, 1},
        {0, 1, "old", -1, 1},
        {0, 2, "old", 2, 2},
    };
    for (size_t i = 0; i < sizeof(table) / sizeof(*table); ++i) {
        struct example example = table[i];
        int fd = open(path, O_WRONLY | O_CREAT | O_EXCL, 0600);
        assert(fd >= 0 && write(fd, "old", 3) == 3 && !close(fd));
        read_fault = example.read_error;
        sync_fault = example.sync_error;
        read_attempts = sync_calls = 0;
        int result = bw_replace_file(path, strlen(path), example.expected, 3, "new", 3, "staged", 6);
        read_fault = sync_fault = 0;
        assert(result == example.result && sync_calls == example.syncs);
        if (example.read_error == EINTR) assert(read_attempts == 2);
        assert(access(temp, F_OK) == -1 && errno == ENOENT);
        char data[4] = {0};
        fd = open(path, O_RDONLY);
        assert(fd >= 0 && read(fd, data, sizeof data) == 3 && !close(fd));
        assert(!strcmp(data, result == 0 || result == 2 ? "new" : "old"));
        assert(!unlink(path));
    }
    // Replace the target or staging name after the original is opened.
    // Neither publication nor cleanup may consume the competing inode.
    char other[PATH_MAX];
    assert(snprintf(other, sizeof(other), "%s/other", dir) < PATH_MAX);
    for (int stage = 0; stage <= 1; stage++) {
        int fd = open(path, O_WRONLY | O_CREAT | O_EXCL, 0600);
        assert(fd >= 0 && write(fd, "old", 3) == 3 && !close(fd));
        fd = open(other, O_WRONLY | O_CREAT | O_EXCL, 0600);
        assert(fd >= 0 && write(fd, "own", 3) == 3 && !close(fd));
        swap_from = other;
        swap_to = stage ? temp : path;
        assert(bw_replace_file(path, strlen(path), "old", 3, "new", 3, "staged", 6) == (stage ? -1 : 1));
        assert(!swap_from);
        char data[4] = {0};
        fd = open(swap_to, O_RDONLY);
        assert(fd >= 0 && read(fd, data, sizeof data) == 3 && !close(fd));
        assert(!strcmp(data, "own"));
        if (stage) assert(!unlink(temp));
        else assert(access(temp, F_OK) == -1 && errno == ENOENT);
        assert(!unlink(path));
    }
}

static void creation_faults(const char *root) {
    char dir[PATH_MAX], path[PATH_MAX], temp[PATH_MAX], other[PATH_MAX];
    assert(realpath(root, dir));
    assert(snprintf(path, sizeof(path), "%s/file", dir) < PATH_MAX);
    assert(snprintf(temp, sizeof(temp), "%s/staged", dir) < PATH_MAX);
    assert(snprintf(other, sizeof(other), "%s/other", dir) < PATH_MAX);
    const char bytes[] = "new\0bytes";
    struct example {
        int writes, sync_error, link_error, result;
        mode_t mode;
    } table[] = {
        {1, 0, 0, 0, 0600},
        {0, 0, 0, 0, 0660},
        {2, 0, 0, -1, 0},
        {3, 0, 0, -1, 0},
        {0, 1, 0, -1, 0},
        {0, 0, EOPNOTSUPP, -1, 0},
        {0, 2, 0, 2, 0600},
    };
    for (size_t i = 0; i < sizeof(table) / sizeof(*table); ++i) {
        struct example example = table[i];
        assert(!chmod(dir, example.mode == 0660 ? 02770 : 0700));
        write_scenario = example.writes;
        write_calls = 0;
        sync_fault = example.sync_error;
        link_error = example.link_error;
        int result = bw_create_file(dir, strlen(dir), path, strlen(path), bytes, sizeof(bytes), "staged", 6);
        write_scenario = sync_fault = link_error = 0;
        assert(result == example.result);
        assert(access(temp, F_OK) == -1 && errno == ENOENT);
        if (result < 0) {
            assert(access(path, F_OK) == -1 && errno == ENOENT);
            continue;
        }
        struct stat folder, st;
        char data[sizeof(bytes)];
        int fd = open(path, O_RDONLY);
        assert(fd >= 0 && !stat(dir, &folder) && !fstat(fd, &st));
        assert(st.st_nlink == 1 && (st.st_mode & 07777) == example.mode);
        if (example.mode == 0660) assert(st.st_gid == folder.st_gid);
        assert(read(fd, data, sizeof(data)) == sizeof(bytes) && !memcmp(data, bytes, sizeof(bytes)));
        assert(!close(fd) && !unlink(path));
    }
    for (int stage = 0; stage <= 1; stage++) {
        int fd = open(other, O_WRONLY | O_CREAT | O_EXCL, 0600);
        assert(fd >= 0 && write(fd, "own", 3) == 3 && !close(fd));
        swap_from = other;
        swap_to = stage ? temp : path;
        assert(bw_create_file(dir, strlen(dir), path, strlen(path), bytes, sizeof(bytes), "staged", 6)
            == (stage ? -1 : 1));
        assert(!swap_from);
        char data[4] = {0};
        fd = open(swap_to, O_RDONLY);
        assert(fd >= 0 && read(fd, data, sizeof(data)) == 3 && !close(fd));
        assert(!strcmp(data, "own") && !unlink(swap_to));
        assert(access(stage ? path : temp, F_OK) == -1 && errno == ENOENT);
    }
    // The pinned directory moved during staging. Leave no file in either location.
    char child[PATH_MAX];
    assert(snprintf(child, sizeof(child), "%s/child", dir) < PATH_MAX);
    assert(snprintf(path, sizeof(path), "%s/child/file", dir) < PATH_MAX);
    assert(!mkdir(child, 0700));
    swap_from = child;
    swap_to = other;
    assert(bw_create_file(dir, strlen(dir), path, strlen(path), bytes, sizeof(bytes), "staged", 6) == -1);
    assert(!swap_from && !rmdir(other));
    assert(access(child, F_OK) == -1 && errno == ENOENT);
}

int main(void) {
    transfer_faults();
    assert(curl_version_info(CURLVERSION_NOW)->features & CURL_VERSION_THREADSAFE);
    Transfer transfer = {.limit = burst_limit};
    assert(receive(NULL, 1, 0, &transfer) == 0 && !transfer.bytes);
    assert(receive("ok", 1, 2, &transfer) == 2);
    assert(receive(NULL, 1, 0, &transfer) == 0);
    assert(transfer.size == 2 && !memcmp(transfer.bytes, "ok", 2));
    free(transfer.bytes);
    proxy_route("model.invalid", "model.invalid", 1);
    proxy_route("model.invalid", "other.invalid", 0);
    proxy_route("model.invalid", "*", 1);
    proxy_route("127.0.0.1", "other.invalid", 1);
    char root[] = "/tmp/bw-native-XXXXXX";
    assert(mkdtemp(root));
    staged_writes(root);
    replacement_faults(root);
    creation_faults(root);
    lock_error = EWOULDBLOCK;
    assert(bw_private(root,strlen(root),1) == -2);
    lock_error = EIO;
    assert(bw_private(root,strlen(root),1) != -2);
    char path[PATH_MAX];
    snprintf(path,sizeof(path),"%s/server.lock",root);
    assert(unlink(path)==0 && rmdir(root)==0);
    // Reject a local URL at the transport boundary before any transfer.
    const char url[] = "file:///dev/null";
    assert(!bw_connect(url,strlen(url),"",0,"",0));
    waits = 0;
    assert(reap_child(42,0)==42 && waits==2);
    waits = -1;
    terminal_ownership(0);
    terminal_ownership(1);
    terminal_writes();
    terminal_inheritance();
    int fd = open("/dev/null", O_WRONLY | O_APPEND);
    assert(fd >= 0 && configure_master(fd));
    assert((fcntl(fd,F_GETFL) & (O_APPEND|O_NONBLOCK))==(O_APPEND|O_NONBLOCK));
    assert(fcntl(fd,F_GETFD) & FD_CLOEXEC);
    close(fd);
    curl_global_cleanup();
    puts("Native lock and protocol checks passed");
}
