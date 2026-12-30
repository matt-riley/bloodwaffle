import Darwin
import Foundation
import Synchronization

// A single serial queue owns the child, its wait status and the continuation.
// Cancellation sets a synchronous prelaunch marker before entering that queue.
final class GitChild: @unchecked Sendable {
    enum Stop: String, Error { case cancelled, timeout = "timed out" }

    private let queue = DispatchQueue(label: "Bloodwaffle.GitChild", qos: .userInitiated)
    private let cancelled = Mutex(false)
    private var completion: CheckedContinuation<Int32, Error>?
    private var exitSource: DispatchSourceProcess?
    private var timer: DispatchSourceTimer?
    private var pid: pid_t = 0
    private var ownsGroup = false
    private var stop: Stop?
    private enum Phase { case running, terminating, forced }
    private var phase: Phase = .running
    private let timeout, grace: DispatchTimeInterval
    typealias WaitID = @Sendable (idtype_t, id_t, UnsafeMutablePointer<siginfo_t>?, Int32) -> Int32
    private let queryStatus: WaitID

    init(timeout: DispatchTimeInterval, grace: DispatchTimeInterval, queryStatus: @escaping WaitID = waitid) {
        self.timeout = timeout
        self.grace = grace
        self.queryStatus = queryStatus
    }

    func run(root: String, arguments: [String], environment: [String: String], input: FileHandle?,
             output: FileHandle, errors: FileHandle) async throws -> Int32 {
        try await withTaskCancellationHandler {
            try await withCheckedThrowingContinuation { continuation in
                queue.async { [self] in
                    completion = continuation
                    do {
                        try launch(root, arguments, environment, input, output, errors)
                        watch()
                    } catch { finish(.failure(error)) }
                }
            }
        } onCancel: {
            cancelled.withLock { $0 = true }
            queue.async { [self] in interrupt(.cancelled) }
        }
    }

    private func launch(_ root: String, _ arguments: [String], _ environment: [String: String],
                        _ input: FileHandle?, _ output: FileHandle, _ errors: FileHandle) throws {
        if cancelled.withLock({ $0 }) { throw CancellationError() }
        func check(_ code: Int32) throws {
            if code != 0 { throw ClientError.rejected("Cannot start /usr/bin/git. Check the installed Git command line tools.") }
        }
        var actions: posix_spawn_file_actions_t?
        try check(posix_spawn_file_actions_init(&actions))
        defer { posix_spawn_file_actions_destroy(&actions) }
        if #available(macOS 26, *) {
            try check(posix_spawn_file_actions_addchdir(&actions, root))
        } else {
            try check(posix_spawn_file_actions_addchdir_np(&actions, root))
        }
        try check(posix_spawn_file_actions_adddup2(&actions, output.fileDescriptor, STDOUT_FILENO))
        try check(posix_spawn_file_actions_adddup2(&actions, errors.fileDescriptor, STDERR_FILENO))
        if let input {
            try check(posix_spawn_file_actions_adddup2(&actions, input.fileDescriptor, STDIN_FILENO))
        } else {
            try check(posix_spawn_file_actions_addopen(&actions, STDIN_FILENO, "/dev/null", O_RDONLY, 0))
        }

        var attr: posix_spawnattr_t?
        try check(posix_spawnattr_init(&attr))
        defer { posix_spawnattr_destroy(&attr) }
        let flags = POSIX_SPAWN_CLOEXEC_DEFAULT | POSIX_SPAWN_SETPGROUP | POSIX_SPAWN_SETSIGMASK | POSIX_SPAWN_SETSIGDEF
        try check(posix_spawnattr_setflags(&attr, Int16(flags)))
        try check(posix_spawnattr_setpgroup(&attr, 0))
        var signals = sigset_t()
        sigemptyset(&signals)
        try check(posix_spawnattr_setsigmask(&attr, &signals))
        for value in [SIGINT, SIGTERM, SIGPIPE, SIGHUP, SIGQUIT] { sigaddset(&signals, value) }
        try check(posix_spawnattr_setsigdefault(&attr, &signals))

        let args = ["git"] + arguments
        let env = environment.map { "\($0.key)=\($0.value)" }
        guard !root.contains("\0"), !args.contains(where: { $0.contains("\0") }) else { throw ClientError.malformed }
        var argv = args.map { strdup($0) }
        var envp = env.map { strdup($0) }
        defer {
            for item in argv { free(item) }
            for item in envp { free(item) }
        }
        guard !argv.contains(nil), !envp.contains(nil) else { throw ClientError.rejected("Cannot prepare Git arguments.") }
        argv.append(nil)
        envp.append(nil)
        if cancelled.withLock({ $0 }) { throw CancellationError() }
        try check(posix_spawn(&pid, "/usr/bin/git", &actions, &attr, &argv, &envp))
        ownsGroup = pid > 1 && getpgid(pid) == pid && pid != getpgrp()
    }

    private func watch() {
        let exits = DispatchSource.makeProcessSource(identifier: pid, eventMask: .exit, queue: queue)
        let deadline = DispatchSource.makeTimerSource(queue: queue)
        exitSource = exits
        timer = deadline
        // A very short command may have exited before source registration.
        exits.setRegistrationHandler { [self] in reap() }
        exits.setEventHandler { [self] in reapAfterExit() }
        deadline.setEventHandler { [self] in interrupt(.timeout) }
        deadline.schedule(deadline: .now() + timeout)
        exits.activate()
        deadline.activate()
        if cancelled.withLock({ $0 }) { interrupt(.cancelled) }
        reap()
    }

    private func interrupt(_ reason: Stop?) {
        guard pid > 1, completion != nil, phase == .running else { return }
        phase = .terminating
        stop = reason
        // Do not reap the leader during the grace period. Keeping ownership
        // of its PID prevents reuse even when a helper outlives the leader.
        kill(ownsGroup ? -pid : pid, SIGTERM)
        timer?.setEventHandler { [self] in
            guard pid > 1, completion != nil else { return }
            kill(ownsGroup ? -pid : pid, SIGKILL)
            phase = .forced
            reapAfterExit()
        }
        timer?.schedule(deadline: .now() + grace)
    }

    // Darwin can send its only exit notification before waitid or waitpid
    // can report the child. Keep the queue available for cancellation and
    // the original deadline. The grace timer owns reaping during termination.
    private func reapAfterExit() {
        reap()
        guard completion != nil, phase != .terminating else { return }
        queue.asyncAfter(deadline: .now() + .milliseconds(10)) { [self] in reapAfterExit() }
    }

    private func reap() {
        guard completion != nil, pid > 1, phase != .terminating else { return }
        if phase == .running && ownsGroup {
            // A successful hook can leave a helper behind. Observe the exit
            // without releasing the PID of the group verified at launch.
            // A normal exit still returns Git's original status after cleanup.
            var info = siginfo_t()
            var observed: Int32
            repeat { observed = queryStatus(P_PID, id_t(pid), &info, WEXITED | WNOHANG | WNOWAIT) }
            while observed == -1 && errno == EINTR
            if observed == 0 {
                guard info.si_pid == pid else { return }
                if kill(-pid, 0) == 0 {
                    interrupt(nil)
                    return
                }
            }
        }
        var status: Int32 = 0
        var result: pid_t
        repeat { result = waitpid(pid, &status, WNOHANG) } while result == -1 && errno == EINTR
        guard result != 0 else { return }
        if let stop { finish(.failure(stop)) }
        else if result != pid { finish(.failure(ClientError.rejected("Could not verify the Git result. Refresh the repository."))) }
        // Darwin's WIFEXITED and WEXITSTATUS macros are unavailable in Swift.
        else { finish(.success(status & 127 == 0 ? (status >> 8) & 255 : -1)) }
    }

    private func finish(_ result: Result<Int32, Error>) {
        guard let continuation = completion else { return }
        completion = nil
        pid = 0
        timer?.cancel()
        timer = nil
        exitSource?.cancel()
        exitSource = nil
        continuation.resume(with: result)
    }
}
