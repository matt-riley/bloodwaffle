// Inspect the forkpty child at the exec boundary before an interactive
// shell can change signal dispositions or open descriptors of its own.
static const int inherited[] = {SIGHUP, SIGINT, SIGTERM, SIGPIPE, SIGTSTP, SIGTTIN, SIGTTOU};
static int inspect_child(const char *path, char *const argv[], char *const env[]) {
    (void)path; (void)argv; (void)env;
    sigset_t mask;
    assert(!sigprocmask(SIG_SETMASK, NULL, &mask));
    for (size_t i = 0; i < sizeof(inherited) / sizeof(*inherited); i++) {
        struct sigaction action;
        assert(!sigaction(inherited[i], NULL, &action) && action.sa_handler == SIG_DFL);
        assert(!sigismember(&mask, inherited[i]));
    }
    for (int i = 0; i <= 2; i++) assert(isatty(i));
    for (int i = 3; i < 128; i++) {
        int flags = fcntl(i, F_GETFD);
        assert(flags < 0 || (flags & FD_CLOEXEC));
    }
    assert(write(1, "Y", 1) == 1);
    _exit(0);
}

static void terminal_inheritance(void) {
    sigset_t mask, before;
    struct sigaction previous[sizeof(inherited) / sizeof(*inherited)];
    struct sigaction ignored = {.sa_handler = SIG_IGN};
    sigemptyset(&ignored.sa_mask);
    sigemptyset(&mask);
    for (size_t i = 0; i < sizeof(inherited) / sizeof(*inherited); i++) {
        sigaddset(&mask, inherited[i]);
        assert(!sigaction(inherited[i], &ignored, &previous[i]));
    }
    assert(!sigprocmask(SIG_BLOCK, &mask, &before));
    int extra = fcntl(STDOUT_FILENO, F_DUPFD, 88);
    assert(extra >= 88 && extra < 128);
    int32_t master;
    pid_t pid = bw_term_open("/", 1, &master, 1);
    assert(pid > 1 && master >= 0);
    close(extra);
    for (size_t i = 0; i < sizeof(inherited) / sizeof(*inherited); i++)
        assert(!sigaction(inherited[i], &previous[i], NULL));
    assert(!sigprocmask(SIG_SETMASK, &before, NULL));
    struct pollfd ready = {master, POLLIN, 0};
    char data[256] = {0};
    assert(poll(&ready, 1, 5000) == 1);
    int n = bw_term_read(master, data, sizeof(data) - 1);
    if (n != 1 || data[0] != 'Y') fprintf(stderr, "%s\n", data);
    bw_term_close(pid, master);
    assert(n == 1 && data[0] == 'Y');
}

// Children wait on private sockets and can outlive the session leader. A
// fixture failure closes the other ends automatically. No extra signals
// are needed to dispose of the deliberately detached session.
static void observe_job(int channel, int detached) {
    alarm(12);
    signal(SIGHUP, SIG_IGN);
    if (detached) assert(setsid() > 1);
    else assert(!setpgid(0, 0));
    pid_t pid = getpid();
    assert(write(channel, &pid, sizeof(pid)) == sizeof(pid));
    char b;
    while (read(channel, &b, 1) == 1) assert(write(channel, &b, 1) == 1);
    _exit(0);
}

static void terminal_ownership(int early) {
    int jobs[2][2], gate[2], master;
    assert(!socketpair(AF_UNIX, SOCK_STREAM, 0, gate));
    for (int i = 0; i < 2; i++) assert(!socketpair(AF_UNIX, SOCK_STREAM, 0, jobs[i]));
    pid_t leader = forkpty(&master, NULL, NULL, NULL);
    assert(leader >= 0);
    if (!leader) {
        alarm(12);
        close(gate[0]);
        for (int i = 0; i < 2; i++) close(jobs[i][0]);
        for (int i = 0; i < 2; i++) {
            pid_t child = fork();
            assert(child >= 0);
            if (!child) {
                close(gate[1]);
                close(jobs[1 - i][1]);
                observe_job(jobs[i][1], i);
            }
        }
        close(jobs[0][1]);
        close(jobs[1][1]);
        char b;
        read(gate[1], &b, 1);
        _exit(0);
    }
    close(gate[1]);
    pid_t pids[2];
    for (int i = 0; i < 2; i++) {
        close(jobs[i][1]);
        assert(read(jobs[i][0], &pids[i], sizeof(pid_t)) == sizeof(pid_t));
        assert(pids[i] > 1 && getpgid(pids[i]) == pids[i]);
        assert(getsid(pids[i]) == (i ? pids[i] : leader));
    }
    if (early) {
        close(gate[0]);
        siginfo_t info = {0};
        assert(!waitid(P_PID, leader, &info, WEXITED | WNOWAIT) && info.si_pid == leader);
    }
    int visible = getsid(leader) == leader;
    assert(getsid(pids[0]) == leader);
    bw_term_close(leader, master);
    if (!early) close(gate[0]);
    assert(waitpid(leader, NULL, WNOHANG) == -1 && errno == ECHILD);
    int reused = open("/dev/null", O_RDONLY);
    assert(reused >= 0);
    bw_term_close(leader, reused);
    assert(fcntl(reused, F_GETFD) != -1);
    close(reused);
    struct pollfd job = {jobs[0][0], POLLIN, 0};
    char byte;
    int ended = poll(&job, 1, 2000) == 1 && read(job.fd, &byte, 1) == 0;
    close(job.fd);
    int detached = jobs[1][0];
    assert(getsid(pids[1]) == pids[1]);
    assert(write(detached, "a", 1) == 1 && read(detached, &byte, 1) == 1 && byte == 'a');
    assert(!shutdown(detached, SHUT_WR) && read(detached, &byte, 1) == 0);
    close(detached);
    fprintf(stderr, "%s: leader session visible %d, owned job closed %d, detached job unaffected\n",
            early ? "leader exit" : "cancellation", visible, ended);
    assert(ended);
}

static void terminal_writes(void) {
    for (int scenario = 1; scenario <= 4; ++scenario) {
        int fds[2];
        assert(!socketpair(AF_UNIX, SOCK_STREAM, 0, fds));
        write_scenario = scenario;
        write_calls = 0;
        assert(bw_term_write(fds[0], "abcd", 4) == 2);
        int n = bw_term_write(fds[0], "cd", 2);
        int retry = scenario == 1 || scenario == 4;
        if (retry) {
            assert(!n);
            assert(bw_term_write(fds[0], "cd", 2) == 2);
        } else assert(n < 0);
        write_scenario = 0;
        close(fds[0]);
        char data[5] = {0};
        assert(read(fds[1], data, sizeof(data)) == (retry ? 4 : 2));
        assert(!strcmp(data, retry ? "abcd" : "ab"));
        assert(bw_term_read(fds[1], data, sizeof(data)) == -1);
        close(fds[1]);
    }
}
