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
static int lock_error;
static int waits;
static int test_lock(int fd, int flags) {
    (void)fd; (void)flags;
    errno = lock_error;
    return -1;
}
static pid_t test_wait(pid_t pid, int *status, int flags) {
    (void)status; (void)flags;
    if (!waits++) { errno = EINTR; return -1; }
    return pid;
}
#define flock test_lock
#define waitpid test_wait
#include "../src/host.c"
#undef waitpid
#undef flock
#include "../src/transport.c"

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
    curl_slist_free_all(resolve);
    close(pair[0].fd);
    close(pair[1].fd);
}

int main(void) {
    Transfer transfer = {0};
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
    assert(reap_child(42,0)==42 && waits==2);
    int fd = open("/dev/null", O_WRONLY | O_APPEND);
    assert(fd >= 0 && configure_master(fd));
    assert((fcntl(fd,F_GETFL) & (O_APPEND|O_NONBLOCK))==(O_APPEND|O_NONBLOCK));
    assert(fcntl(fd,F_GETFD) & FD_CLOEXEC);
    close(fd);
    puts("Native lock and protocol checks passed");
}
