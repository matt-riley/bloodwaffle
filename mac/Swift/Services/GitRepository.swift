import CryptoKit
import Darwin
import Foundation

// Keep the real index locked across validation and the change. Git edits the
// candidate index with its own lock-and-rename protocol. A failed add, reset
// or pre-commit hook leaves the original index in place.
struct GitRepository: Sendable {
    let request: GitRequest
    let api: WorkspaceAPI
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

    private func verifyHEAD(_ git: GitProcess) throws {
        let branch = try git.run(["symbolic-ref", "-q", "HEAD"], allowAbsent: true)
        let head = try git.run(["rev-parse", "--verify", "--quiet", "HEAD"], allowAbsent: true)
        let expected = state.branch.isEmpty ? "" : "refs/heads/\(state.branch)\n"
        guard branch == Data(expected.utf8),
              head == Data((state.head.isEmpty ? "" : state.head + "\n").utf8) else { throw GitRequest.stale }
    }

    // Confirm the exact staged paths with Git, without rename detection or
    // quoting. Preserve the mode and blob fields to catch side effects on
    // other paths (including a file replaced with an entire directory).
    private func staged(_ git: GitProcess) throws -> [Data: Data] {
        let raw = try git.run(["diff", "--cached", "--raw", "-z", "--no-renames", "--no-abbrev",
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

    // Called off the main actor, only after the owner has chosen an action.
    @concurrent func apply() async throws -> GitApplyResult {
        var git = GitProcess(root: state.root)
        let destination = try git.run(["rev-parse", "--show-toplevel", "--absolute-git-dir"])
        guard destination == Data("\(state.root)\n\(state.gitDir)\n".utf8) else { throw GitRequest.stale }
        let lock = index + ".lock"
        let fd = open(lock, O_WRONLY | O_CREAT | O_EXCL | O_NOFOLLOW | O_CLOEXEC, 0o600)
        guard fd >= 0 else {
            if errno == EEXIST { throw ClientError.rejected("Git’s index is locked. Wait for the other Git operation to finish, then refresh.") }
            throw ClientError.rejected("Cannot lock the Git index. Check write access to this repository.")
        }
        var published = false
        defer { if !published { unlink(lock) } }
        let handle = FileHandle(fileDescriptor: fd, closeOnDealloc: true)
        let (bytes, permissions) = try indexData()
        try handle.write(contentsOf: bytes)
        _ = fchmod(fd, permissions)
        try handle.close()
        git.index = lock
        if state.index == "missing" { try git.run(["read-tree", "--empty"]) }
        let before = try staged(git)
        guard Set(before.keys) == Set(request.staged.map(\.id.path)) else { throw GitRequest.stale }
        try await revalidate()
        try verifyHEAD(git)
        try Task.checkCancellation()

        let outcome: GitApplyResult
        switch request.action {
        case .toggle(let file):
            outcome = .toggled(file.id)
            if file.scope == .unstaged {
                try verifyFile(file)
                try git.run(["--literal-pathspecs", "add", "--", file.path])
            } else {
                try git.run(["--literal-pathspecs", "reset", "--quiet", "--", file.path])
            }
            var after = try staged(git)
            var prior = before
            prior[file.id.path] = nil
            after[file.id.path] = nil
            guard prior == after else { throw GitRequest.stale }
            try await revalidate()
            try verifyHEAD(git)
        case .commit(let message):
            try git.run(["commit", "--quiet", "--file=-"], message: message, identity: request.identity)
            let head = try? git.run(["rev-parse", "--verify", "HEAD"])
            outcome = .committed(head.map { String(decoding: $0, as: UTF8.self).trimmingCharacters(in: .whitespacesAndNewlines) } ?? "")
        }

        do {
            _ = try indexData()
            guard rename(lock, index) == 0 else { throw ClientError.rejected("Could not replace the Git index.") }
            published = true
        } catch {
            if case .committed = outcome { throw ClientError.rejected("Git created the commit but could not update the index. Review HEAD and staged files before continuing.") }
            throw error
        }
        return outcome
    }
}
