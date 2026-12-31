import CryptoKit
import Foundation

// Git may echo a credential-bearing URL or arbitrary output from a hook or
// server. Never forward raw diagnostics to the UI or the workspace.
package enum GitSyncError {
    package static func diagnostic(_ output: String, network: Bool) -> ClientError {
        let text = output.lowercased()
        func mentions(_ strings: String...) -> Bool { strings.contains { text.contains($0) } }
        if !network && mentions("not allowed", "promisor remote", "lazy fetch") {
            return .rejected("Local Git could not read the required objects. Fetch missing history explicitly, then refresh.")
        }
        if mentions("authentication", "permission denied", "username", "access denied", "403", "publickey", "terminal prompts disabled") {
            return .rejected("Git could not authenticate. Check access, your Git credential helper or your SSH agent, then retry.")
        }
        if mentions("non-fast-forward", "fetch first", "tip of your current branch", "failed to push some refs") {
            return .rejected("The push was rejected. Fetch and review the remote branch, branch protections and push hooks before retrying.")
        }
        if mentions("couldn't find remote ref", "could not read from remote", "repository not found", "does not appear to be a git repository") {
            return .rejected("The remote repository or branch is unavailable. Check its address and your access.")
        }
        if mentions("not fully merged") { return .rejected("Git refused to delete an unmerged branch.") }
        if mentions("would be overwritten", "would be lost", "local changes") {
            return .rejected("Local files would be overwritten. Save or move them before retrying.")
        }
        if mentions("already exists", "cannot lock ref", "already checked out", "already used by worktree", "index.lock") {
            return .rejected("Git could not lock or change this branch. Check for a name conflict, another worktree or a running Git operation.")
        }
        if mentions("not a valid branch name", "invalid branch name") { return .rejected("Git rejected that branch name.") }
        if mentions("not possible to fast-forward") { return .rejected("Pull requires a fast-forward. The branches have diverged.") }
        return .rejected(network
            ? "Git could not complete the transfer. Check your connection, remote, credentials and Git hooks."
            : "Git could not complete the operation. Refresh and check the repository, branch and worktree.")
    }
}

package struct GitSyncRepository: Sendable {
    package let project: UInt64
    package let folder: String
    package let api: WorkspaceAPI
    package var git: GitProcess { GitProcess(root: folder) }

    package func text(_ arguments: [String], allowAbsent: Bool = false) async throws -> String {
        let bytes = try await git.run(arguments, allowAbsent: allowAbsent)
        guard var result = String(data: bytes, encoding: .utf8) else {
            throw ClientError.rejected("Git returned a name that cannot be displayed as UTF-8.")
        }
        if result.last == "\n" { result.removeLast() }
        return result
    }

    // Keep only a display address and a change token. The real URL (including
    // any credentials or query parameters) stays in Git's own configuration.
    package static func endpoint(_ url: String) -> GitRemote.Endpoint? {
        guard !url.isEmpty, !url.hasPrefix("-"), url.rangeOfCharacter(from: .controlCharacters) == nil else { return nil }
        let label: String
        if url.contains("://") {
            guard let parts = URLComponents(string: url), let scheme = parts.scheme?.lowercased(),
                  ["https", "http", "ssh", "file", "git"].contains(scheme),
                  let host = parts.host, !host.isEmpty || scheme == "file" else { return nil }
            let port = parts.port.map { ":\($0)" } ?? ""
            label = "\(scheme)://\(host)\(port)\(parts.percentEncodedPath)"
        } else if let colon = url.firstIndex(of: ":"), !url[..<colon].contains("/") {
            // scp-style SSH addresses can include a username before the host.
            let path = url[url.index(after: colon)...]
            guard !path.hasPrefix(":"), !path.contains("@"), !path.isEmpty,
                  let host = url[..<colon].split(separator: "@").last else { return nil }
            label = "\(host):\(path.prefix { $0 != "?" && $0 != "#" })"
        } else {
            label = url
        }
        return .init(label: label, fingerprint: Data(SHA256.hash(data: Data(url.utf8))))
    }

    package static func validAddress(_ address: String) -> Bool {
        guard address.utf8.count <= 4096, endpoint(address) != nil else { return false }
        if address.hasPrefix("/") { return true }
        guard !address.contains("?"), !address.contains("#"), !address.contains(" ") else { return false }
        if address.contains("://") {
            guard let parts = URLComponents(string: address), parts.password == nil else { return false }
            return parts.user == nil || parts.scheme?.lowercased() == "ssh"
        }
        return address.wholeMatch(of: /(?:[\w.-]+@)?[\w.-]+:.+/) != nil
    }

    package func remote(named name: String) async throws -> GitRemote {
        guard GitRemote.validName(name) else { throw GitSyncRequest.stale }
        let fetch = try await text(["remote", "get-url", "--all", "--", name])
        let push = try await text(["remote", "get-url", "--push", "--all", "--", name])
        let mirror = try await text(["config", "--type=bool", "--default=false", "--get", "remote.\(name).mirror"])
        return GitRemote(name: name, fetch: Self.endpoint(fetch), push: mirror == "true" ? nil : Self.endpoint(push))
    }

    private func remotes() async throws -> [GitRemote] {
        let names = try await text(["remote"]).split(separator: "\n").map(String.init)
        var result = [GitRemote]()
        for name in names where GitRemote.validName(name) { result.append(try await remote(named: name)) }
        return result
    }

    private func branches(_ remotes: [GitRemote]) async throws -> [GitBranch] {
        let format = "%(refname)%00%(objectname)%00%(upstream:remotename)%00%(upstream:remoteref)%00%(symref)%00" +
                     "%(if)%(worktreepath)%(then)1%(else)0%(end)"
        let refs = try await text(["for-each-ref", "--sort=refname", "--format=" + format, "refs/heads", "refs/remotes"])
        let names = remotes.map(\.name).sorted { $0.utf8.count > $1.utf8.count }
        return try refs.split(separator: "\n").compactMap { line in
            let fields = line.split(separator: "\0", omittingEmptySubsequences: false).map(String.init)
            guard fields.count == 6, [40, 64].contains(fields[1].utf8.count), fields[1].allSatisfy(\.isHexDigit)
            else { throw ClientError.malformed }
            guard fields[4].isEmpty else { return nil } // e.g. refs/remotes/origin/HEAD
            if fields[0].hasPrefix("refs/heads/") {
                var upstream: GitTarget?
                if !fields[2].isEmpty, fields[3].hasPrefix("refs/heads/") {
                    upstream = GitTarget(remote: fields[2], branch: String(fields[3].dropFirst("refs/heads/".count)))
                }
                return GitBranch(name: String(fields[0].dropFirst("refs/heads/".count)), oid: fields[1],
                                 remote: nil, upstream: upstream, checkedOut: fields[5] == "1")
            }
            guard let remote = names.first(where: { fields[0].utf8.starts(with: "refs/remotes/\($0)/".utf8) }) else { return nil }
            let name = String(fields[0].dropFirst("refs/remotes/\(remote)/".count))
            return GitBranch(name: name, oid: fields[1], remote: remote, upstream: nil, checkedOut: false)
        }
    }

    package func distance(_ from: String, _ to: String) async throws -> GitDistance {
        let counts = try await text(["rev-list", "--left-right", "--count", "\(from)...\(to)", "--"])
            .split(whereSeparator: \.isWhitespace)
        guard counts.count == 2, let ahead = Int(counts[0]), let behind = Int(counts[1]) else { throw ClientError.malformed }
        return GitDistance(ahead: ahead, behind: behind)
    }

    package func verify(_ state: GitSnapshot) async throws {
        let root = try await text(["rev-parse", "--show-toplevel", "--absolute-git-dir"])
        let branch = try await text(["symbolic-ref", "-q", "HEAD"], allowAbsent: true)
        let head = try await text(["rev-parse", "--verify", "--quiet", "HEAD"], allowAbsent: true)
        guard root.utf8.elementsEqual("\(folder)\n\(state.gitDir)".utf8),
              branch.utf8.elementsEqual((state.branch.isEmpty ? "" : "refs/heads/" + state.branch).utf8),
              head == state.head else { throw GitSyncRequest.stale }
    }

    @concurrent package func inspect() async throws -> GitSyncState {
        let review = try await api.changes(id: project, folder: folder, kind: "local")
        guard let state = review.repository, folder.hasPrefix("/"), state.root.utf8.elementsEqual(folder.utf8),
              state.gitDir.hasPrefix("/") else {
            throw ClientError.rejected("Open the repository root as your project and use the updated local server.")
        }
        try await verify(state)
        let remotes = try await remotes()
        let branches = try await branches(remotes)
        let current = branches.first { $0.remote == nil && $0.name.utf8.elementsEqual(state.branch.utf8) }
        var counts: GitDistance?
        if let local = current, let target = local.upstream,
           let remote = branches.first(where: { $0.target == target }) {
            counts = try await distance(local.oid, remote.oid)
        }
        guard state.branch.isEmpty || state.head.isEmpty || current?.oid == state.head else { throw GitSyncRequest.stale }
        return GitSyncState(project: project, snapshot: state, branches: branches, remotes: remotes,
                            distance: counts, trackedChanges: review.files.contains { $0.status != "??" && $0.status != "!!" },
                            restriction: review.writeRestriction(folder: folder))
    }
    package init(project: UInt64, folder: String, api: WorkspaceAPI) {
        self.project = project
        self.folder = folder
        self.api = api
    }
}
