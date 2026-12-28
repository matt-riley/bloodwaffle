// Deterministic syscall failures against the same wrappers used in production.
#include <assert.h>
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

int main(void) {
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
