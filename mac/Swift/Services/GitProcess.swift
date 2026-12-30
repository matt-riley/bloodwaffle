import Darwin
import Foundation

// The live Changes panel uses the server's read-only Git library. Branches
// & Sync also queries local refs with Git. Only explicit transfers enable
// Git transports, including local file transfers.
package struct GitProcess: Sendable {
    package enum Transport { case local, transfer }
    package let root: String
    package var index: String?
    package var timeout: DispatchTimeInterval = .seconds(120)
    package var grace: DispatchTimeInterval = .milliseconds(500)

    // Private, unlinked descriptors avoid both pipe deadlocks (including hooks
    // with verbose output) and putting a commit message in process arguments.
    private func temporaryFile() throws -> FileHandle {
        var path = Array((NSTemporaryDirectory() + "/bw-git.XXXXXX").utf8CString)
        let fd = mkstemp(&path)
        guard fd >= 0 else { throw ClientError.rejected("Cannot prepare Git input or output.") }
        guard unlink(path) == 0, fcntl(fd, F_SETFD, FD_CLOEXEC) == 0 else {
            close(fd)
            throw ClientError.rejected("Cannot prepare private Git input or output.")
        }
        // A GUI launch can leave standard descriptors closed. Keep all
        // sources distinct from the targets of the spawn file actions.
        if fd <= STDERR_FILENO {
            let copy = fcntl(fd, F_DUPFD_CLOEXEC, STDERR_FILENO + 1)
            close(fd)
            guard copy >= 0 else { throw ClientError.rejected("Cannot prepare private Git input or output.") }
            return FileHandle(fileDescriptor: copy, closeOnDealloc: true)
        }
        return FileHandle(fileDescriptor: fd, closeOnDealloc: true)
    }

    @discardableResult
    package func run(_ args: [String], allowAbsent: Bool = false, message: String? = nil,
             identity: GitIdentity? = nil, transport: Transport = .local) async throws -> Data {
        try Task.checkCancellation()
        let arguments = ["--no-pager", "-c", "core.fsmonitor=false"] + args
        // In particular, never inherit GIT_DIR, GIT_WORK_TREE, injected Git
        // configuration, server credentials or model API keys from the launcher.
        let keys = ["HOME", "PATH", "USER", "LOGNAME", "TMPDIR", "XDG_CONFIG_HOME", "SSH_AUTH_SOCK", "GNUPGHOME"]
        var env = ProcessInfo.processInfo.environment.filter { keys.contains($0.key) }
        env["LC_ALL"] = "C"
        env["GIT_TERMINAL_PROMPT"] = "0"
        env["GIT_OPTIONAL_LOCKS"] = "0"
        env["GIT_INDEX_FILE"] = index
        // Local reads and writes must not fetch missing objects in a partial
        // clone. Leave the user's configured signing, hooks and filters intact.
        let network = transport == .transfer
        env["GIT_NO_LAZY_FETCH"] = "1"
        env["GIT_NO_REPLACE_OBJECTS"] = "1"
        env["GIT_ALLOW_PROTOCOL"] = network ? "file:https:http:ssh:git" : ""
        if let identity, message != nil {
            for role in ["AUTHOR", "COMMITTER"] {
                env["GIT_\(role)_NAME"] = identity.name
                env["GIT_\(role)_EMAIL"] = identity.email
            }
        }
        let output = try temporaryFile()
        let errors = try temporaryFile()
        let input: FileHandle?
        if let message {
            let file = try temporaryFile()
            try file.write(contentsOf: Data(message.utf8))
            try file.seek(toOffset: 0)
            input = file
        } else {
            input = nil
        }
        let status: Int32
        do {
            status = try await GitChild(timeout: timeout, grace: grace).run(root: root, arguments: arguments,
                environment: env, input: input, output: output, errors: errors)
        } catch let reason as GitChild.Stop {
            if network { throw ClientError.rejected("Git transfer \(reason.rawValue). The remote may have changed. Fetch and review its state before retrying.") }
            throw ClientError.rejected("Git \(reason.rawValue). Review the current branch and staged files before retrying.")
        }
        if message != nil && status == 0 { return Data() }
        try errors.seek(toOffset: 0)
        try output.seek(toOffset: 0)
        guard status == 0 else {
            let diagnostic = try errors.read(upToCount: 4096) ?? Data()
            if allowAbsent && status == 1 && diagnostic.isEmpty { return Data() }
            let text = try diagnostic.isEmpty ? output.read(upToCount: 4096) ?? Data() : diagnostic
            let detail = String(decoding: text, as: UTF8.self).trimmingCharacters(in: .whitespacesAndNewlines)
            if message != nil && (detail.contains("identity unknown") || detail.contains("empty ident name")) {
                throw ClientError.rejected("Git needs your name and email. Choose Review Commit and set them for this commit.")
            }
            if message != nil {
                throw ClientError.rejected("Git could not create the commit. Check staged files, hooks and signing settings.")
            }
            throw GitSyncError.diagnostic(detail, network: network)
        }
        // Bound both the staged-path check and the branch inventory.
        let limit = 10 * 1024 * 1024
        let data = try output.read(upToCount: limit + 1) ?? Data()
        guard data.count <= limit else { throw ClientError.rejected("Git output was too large to verify.") }
        return data
    }
    package init(root: String, index: String? = nil, timeout: DispatchTimeInterval = .seconds(120), grace: DispatchTimeInterval = .milliseconds(500)) {
        self.root = root
        self.index = index
        self.timeout = timeout
        self.grace = grace
    }
}
