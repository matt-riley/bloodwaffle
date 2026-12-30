import Darwin
import Foundation

extension NativeIntegration {
    static func verifyGitProcess(in parent: URL) async throws {
        let files = FileManager.default
        let folder = parent.appendingPathComponent("Git process tests")
        try files.createDirectory(at: folder, withIntermediateDirectories: false)
        let git = GitProcess(root: folder.path)
        try await git.run(["init", "-q"])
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
}
