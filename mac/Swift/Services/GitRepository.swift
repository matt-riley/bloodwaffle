import CryptoKit
import Darwin
import Foundation

// Keep the real index locked across validation and the change. Git edits the
// candidate index with its own lock-and-rename protocol. A failed add, reset
// or pre-commit hook leaves the original index in place.
package struct GitRepository: Sendable {
    package let request: GitRequest
    package let api: WorkspaceAPI
    private var state: GitSnapshot { request.snapshot }
    private var index: String { state.gitDir + "/index" }

    private func indexData() throws -> (Data, mode_t) {
        let fd = open(index, O_RDONLY | O_NOFOLLOW | O_NONBLOCK | O_CLOEXEC)
        if fd < 0 && errno == ENOENT && state.index == "missing" { return (Data(), 0o600) }
        guard fd >= 0 else { throw GitRequest.stale }
        let file = FileHandle(fileDescriptor: fd, closeOnDealloc: true)
        defer { try? file.close() }
        var info = stat()
        let limit = 256 * 1024 * 1024
        guard fstat(fd, &info) == 0, info.st_mode & S_IFMT == S_IFREG, info.st_size <= limit,
              let bytes = try file.read(upToCount: Int(info.st_size) + 1), bytes.count == info.st_size,
              SHA256.hash(data: bytes).map({ String(format: "%02x", $0) }).joined() == state.index else {
            throw GitRequest.stale
        }
        return (bytes, info.st_mode & 0o666)
    }

    private func verifyHEAD(_ git: GitProcess) async throws {
        let branch = try await git.run(["symbolic-ref", "-q", "HEAD"], allowAbsent: true)
        let head = try await git.run(["rev-parse", "--verify", "--quiet", "HEAD"], allowAbsent: true)
        let expected = state.branch.isEmpty ? "" : "refs/heads/\(state.branch)\n"
        guard branch == Data(expected.utf8),
              head == Data((state.head.isEmpty ? "" : state.head + "\n").utf8) else { throw GitRequest.stale }
    }

    // Confirm the exact staged paths with Git, without rename detection or
    // quoting. Preserve the mode and blob fields to catch side effects on
    // other paths (including a file replaced with an entire directory).
    private func staged(_ git: GitProcess) async throws -> [Data: Data] {
        let raw = try await git.run(["diff", "--cached", "--raw", "-z", "--no-renames", "--no-abbrev",
                               "--no-ext-diff", "--no-textconv", "--"])
        let fields = raw.split(separator: 0)
        guard fields.count.isMultiple(of: 2) else { throw ClientError.malformed }
        var entries = [Data: Data]()
        for i in stride(from: 0, to: fields.count, by: 2) {
            let path = Data(fields[i + 1])
            let info = Data(fields[i])
            guard info.last != Character("U").asciiValue, entries[path] == nil else { throw GitRequest.stale }
            entries[path] = info
        }
        return entries
    }

    private func verifyFile(_ file: GitChange) throws {
        var info = stat()
        let path = state.root + "/" + file.path
        if lstat(path, &info) != 0 {
            guard errno == ENOENT && file.version == "missing" else { throw GitRequest.stale }
        } else {
            guard info.st_mode & S_IFMT == S_IFREG && file.version != "missing" else { throw GitRequest.stale }
        }
    }

    private func revalidate() async throws {
        let current = try await api.changes(id: request.project, folder: state.root, kind: "local")
        try request.validate(current)
    }

    // A hook can still be running after Git has moved HEAD. A short local
    // probe must complete even if the original task was cancelled.
    private func headAfterCommit() async -> String? {
        let git = GitProcess(root: state.root, timeout: .seconds(5))
        return await Task.detached(priority: .userInitiated) { () -> String? in
            guard let raw = try? await git.run(["rev-parse", "--verify", "--quiet", "HEAD"], allowAbsent: true) else { return nil }
            return String(decoding: raw, as: UTF8.self).trimmingCharacters(in: .whitespacesAndNewlines)
        }.value
    }

    // Called off the main actor, only after the owner has chosen an action.
    @concurrent package func apply() async throws -> GitApplyResult {
        var git = GitProcess(root: state.root)
        let destination = try await git.run(["rev-parse", "--show-toplevel", "--absolute-git-dir"])
        guard destination == Data("\(state.root)\n\(state.gitDir)\n".utf8) else { throw GitRequest.stale }
        let lock = index + ".lock"
        let fd = open(lock, O_WRONLY | O_CREAT | O_EXCL | O_NOFOLLOW | O_CLOEXEC, 0o600)
        guard fd >= 0 else {
            if errno == EEXIST { throw ClientError.rejected("Git’s index is locked. Wait for the other Git operation to finish, then refresh.") }
            throw ClientError.rejected("Cannot lock the Git index. Check write access to this repository.")
        }
        func ownsLock() -> Bool {
            var held = stat(), current = stat()
            return fstat(fd, &held) == 0 && lstat(lock, &current) == 0 &&
                held.st_dev == current.st_dev && held.st_ino == current.st_ino
        }
        defer {
            if ownsLock() { unlink(lock) }
            close(fd)
        }
        // The helper may be killed while its own lock is still on disk.
        // Only clean up a private candidate and its nested lock.
        let candidate = state.gitDir + "/bw-index-" + UUID().uuidString
        let temp = open(candidate, O_WRONLY | O_CREAT | O_EXCL | O_NOFOLLOW | O_CLOEXEC, 0o600)
        guard temp >= 0 else { throw ClientError.rejected("Could not prepare the candidate Git index.") }
        defer { unlink(candidate + ".lock"); unlink(candidate) }
        let handle = FileHandle(fileDescriptor: temp, closeOnDealloc: true)
        let (bytes, permissions) = try indexData()
        try handle.write(contentsOf: bytes)
        _ = fchmod(temp, permissions)
        try handle.close()
        git.index = candidate
        if state.index == "missing" { try await git.run(["read-tree", "--empty"]) }
        let before = try await staged(git)
        guard Set(before.keys) == Set(request.staged.map(\.id.path)) else { throw GitRequest.stale }
        try await revalidate()
        try await verifyHEAD(git)
        try Task.checkCancellation()

        let outcome: GitApplyResult
        switch request.action {
        case .toggle(let file):
            outcome = .toggled(file.id)
            if file.scope == .unstaged {
                try verifyFile(file)
                try await git.run(["--literal-pathspecs", "add", "--", file.path])
            } else {
                try await git.run(["--literal-pathspecs", "reset", "--quiet", "--", file.path])
            }
            var after = try await staged(git)
            var prior = before
            prior[file.id.path] = nil
            after[file.id.path] = nil
            guard prior == after else { throw GitRequest.stale }
            try await revalidate()
            try await verifyHEAD(git)
            try Task.checkCancellation()
        case .commit(let message):
            do {
                try await git.run(["commit", "--quiet", "--file=-"], message: message, identity: request.identity)
            } catch {
                guard let head = await headAfterCommit() else {
                    throw ClientError.rejected("Could not verify HEAD. The commit may already exist. Review history and staged files before retrying.")
                }
                guard head == state.head else {
                    throw ClientError.rejected("HEAD changed during the operation. The commit may already exist. Review history and staged files before retrying.")
                }
                _ = try indexData()
                throw error
            }
            outcome = .committed(await headAfterCommit() ?? "")
        }

        do {
            _ = try indexData()
            guard ownsLock(), rename(candidate, index) == 0 else { throw ClientError.rejected("Could not replace the Git index.") }
        } catch {
            if case .committed = outcome { throw ClientError.rejected("Git created the commit but could not update the index. Review HEAD and staged files before continuing.") }
            throw error
        }
        return outcome
    }
}
