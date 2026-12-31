import Darwin
import Foundation
import Synchronization
import WaffleCore

extension NativeIntegration {
    static func verifyGitProcess(in parent: URL) async throws {
        let files = FileManager.default
        let folder = parent.appendingPathComponent("Git process tests")
        try files.createDirectory(at: folder, withIntermediateDirectories: false)
        let git = GitProcess(root: folder.path)
        try await git.run(["init", "-q"])
        try await verifyEarlyGitExit(in: folder)
        try await verifyGitHookExit(in: folder)
        let prelaunch = Task {
            withUnsafeCurrentTask { $0?.cancel() }
            do {
                try await git.run(["-c", "alias.probe=!touch started", "probe"])
                preconditionFailure("Launched a cancelled Git helper")
            } catch is CancellationError {}
        }
        try await prelaunch.value
        precondition(!files.fileExists(atPath: folder.appendingPathComponent("started").path))

        let helper = folder.appendingPathComponent("hold")
        try Data("""
        #!/bin/sh
        trap '' TERM
        /bin/sleep 20 &
        child=$!
        echo "$$ $child" > starting
        /bin/mv starting ready
        wait "$child"

        """.utf8).write(to: helper)
        try files.setAttributes([.posixPermissions: 0o700], ofItemAtPath: helper.path)
        let ready = folder.appendingPathComponent("ready")
        for reason in ["cancelled", "timed out"] {
            let process = GitProcess(root: folder.path, timeout: reason == "cancelled" ? .seconds(10) : .seconds(2),
                                     grace: .milliseconds(100))
            let run = Task { try await process.run(["-c", "alias.hold=!./hold", "hold"], transport: .transfer) }
            let deadline = ContinuousClock.now + .seconds(5)
            while !files.fileExists(atPath: ready.path) {
                guard ContinuousClock.now < deadline else { run.cancel(); preconditionFailure("Git helper never started") }
                try await Task.sleep(for: .milliseconds(10))
            }
            let group = try String(contentsOf: ready, encoding: .utf8).split(whereSeparator: \.isWhitespace).compactMap { Int32($0) }
            precondition(group.count == 2 && group[0] > 1 && group[1] > 1)
            let owned = getpgid(group[0])
            precondition(owned > 1 && owned != getpgrp() && getpgid(group[1]) == owned)
            // This must progress while the helper is still waiting.
            let output = try await git.run(["--version"])
            precondition(!output.isEmpty && kill(group[0], 0) == 0)
            if reason == "cancelled" { run.cancel() }
            do {
                _ = try await run.value
                preconditionFailure("The Git helper completed without interruption")
            } catch {
                precondition(error.localizedDescription.contains(reason))
                precondition(error.localizedDescription.contains("remote may have changed"))
            }
            let end = ContinuousClock.now + .seconds(3)
            while group.contains(where: { kill($0, 0) == 0 }) && ContinuousClock.now < end {
                try await Task.sleep(for: .milliseconds(10))
            }
            precondition(group.allSatisfy { kill($0, 0) == -1 && errno == ESRCH })
            try files.removeItem(at: ready)
        }
        for _ in 0..<12 {
            let raced = Task { try await git.run(["--version"]) }
            await Task.yield()
            raced.cancel()
            _ = await raced.result
        }
    }

    static func verifyEarlyGitExit(in folder: URL) async throws {
        // Darwin can deliver NOTE_EXIT before the wait status is available.
        // Keep the real child unreaped through launch, registration and exit,
        // then let the kernel publish its actual nonzero exit status.
        // The alias waits for EOF so Git is alive for process-group verification.
        let input = Pipe()
        let writer = input.fileHandleForWriting
        let pending = Mutex(4)
        let child = GitChild(timeout: .seconds(3), grace: .milliseconds(100)) { type, id, info, flags in
            if pending.withLock({ remaining in
                if remaining == 4 { try? writer.close() }
                guard remaining > 0 else { return false }
                remaining -= 1
                return true
            }) { return 0 }
            return waitid(type, id, info, flags)
        }
        let sink = try FileHandle(forWritingTo: URL(fileURLWithPath: "/dev/null"))
        let status = try await child.run(root: folder.path, arguments: ["-c", "alias.probe=!read line; exit 7", "probe"],
                                         environment: ["HOME": folder.path, "PATH": "/usr/bin:/bin", "GIT_ALLOW_PROTOCOL": ""],
                                         input: input.fileHandleForReading, output: sink, errors: sink)
        precondition(status == 7)
        precondition(pending.withLock { $0 == 0 })
    }

    static func verifyGitHookExit(in folder: URL) async throws {
        let hook = folder.appendingPathComponent(".git/hooks/post-commit")
        try FileManager.default.createDirectory(at: hook.deletingLastPathComponent(), withIntermediateDirectories: true)
        // The hook exits successfully only after both children have reported
        // their groups. The attached one ignores TERM to exercise escalation.
        try Data("""
        #!/usr/bin/python3
        import os, signal, time
        for kind in ("owned", "detached"):
            if os.fork() == 0:
                for fd in (0, 1, 2):
                    os.dup2(os.open(os.devnull, os.O_RDWR), fd)
                if kind == "detached":
                    os.setsid()
                else:
                    signal.signal(signal.SIGTERM, signal.SIG_IGN)
                with open(kind, "w") as f:
                    print(os.getpid(), os.getpgrp(), file=f)
                for _ in range(500):
                    if os.path.exists("finished"):
                        break
                    time.sleep(.02)
                os._exit(0)
        for _ in range(300):
            if all(os.path.exists(p) and os.path.getsize(p) for p in ("owned", "detached")):
                break
            time.sleep(.01)

        """.utf8).write(to: hook)
        try FileManager.default.setAttributes([.posixPermissions: 0o700], ofItemAtPath: hook.path)
        let done = folder.appendingPathComponent("finished")
        defer { try? Data().write(to: done) }
        let git = GitProcess(root: folder.path, grace: .milliseconds(100))
        try await git.run(["commit", "--allow-empty", "-q", "-F", "-"], message: "Probe successful hook",
                          identity: GitIdentity(name: "Fixture", email: "fixture@example.org"))
        func read(_ name: String) throws -> [pid_t] {
            let contents = try String(contentsOf: folder.appendingPathComponent(name), encoding: .utf8)
            let ids = contents.split(whereSeparator: \.isWhitespace).compactMap { pid_t($0) }
            guard ids.count == 2, ids.allSatisfy({ $0 > 1 }) else { throw ClientError.malformed }
            return ids
        }
        let owned = try read("owned"), detached = try read("detached")
        precondition(owned[0] != owned[1] && owned[1] != getpgrp())
        precondition(detached[0] == detached[1] && detached[0] != owned[1])
        let deadline = ContinuousClock.now + .seconds(2)
        while kill(owned[0], 0) == 0 && ContinuousClock.now < deadline {
            try await Task.sleep(for: .milliseconds(10))
        }
        guard kill(owned[0], 0) == -1 && errno == ESRCH else {
            throw ClientError.rejected("A successful Git hook left an owned helper running.")
        }
        precondition(getsid(detached[0]) == detached[0], "Git stopped a detached session")
        try Data().write(to: done)
        let cleanup = ContinuousClock.now + .seconds(2)
        while kill(detached[0], 0) == 0 && ContinuousClock.now < cleanup {
            try await Task.sleep(for: .milliseconds(10))
        }
        precondition(kill(detached[0], 0) == -1 && errno == ESRCH, "Detached test fixture did not finish")
    }
}
