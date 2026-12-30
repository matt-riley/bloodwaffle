import Foundation

// Ref names are byte strings to Git. Keep exact identity even when two names
// compare equal after Swift's Unicode normalization.
package struct GitTarget: Sendable, Equatable {
    package let remote, branch: String
    package var display: String { "\(remote)/\(branch)" }
    package var ref: String { "refs/remotes/" + display }
    package static func == (lhs: Self, rhs: Self) -> Bool {
        lhs.remote.utf8.elementsEqual(rhs.remote.utf8) && lhs.branch.utf8.elementsEqual(rhs.branch.utf8)
    }
    package init(remote: String, branch: String) {
        self.remote = remote
        self.branch = branch
    }
}

package struct GitBranch: Identifiable, Equatable, Sendable {
    package let name, oid: String
    package let remote: String?
    package let upstream: GitTarget?
    package let checkedOut: Bool

    package var target: GitTarget? { remote.map { GitTarget(remote: $0, branch: name) } }
    package var display: String { target?.display ?? name }
    package var ref: String { target?.ref ?? "refs/heads/" + name }
    package var id: Data { Data(ref.utf8) }
    package static func == (lhs: Self, rhs: Self) -> Bool {
        lhs.id == rhs.id && lhs.oid == rhs.oid && lhs.target == rhs.target &&
        lhs.upstream == rhs.upstream && lhs.checkedOut == rhs.checkedOut
    }
}

package struct GitRemote: Identifiable, Sendable, Equatable {
    package struct Endpoint: Sendable, Equatable {
        package let label: String
        package let fingerprint: Data
        package var insecure: Bool { label.hasPrefix("http://") || label.hasPrefix("git://") }
    }
    package let name: String
    package let fetch, push: Endpoint?
    package var id: Data { Data(name.utf8) }
    package var separatePush: Bool { push != fetch }

    // Keep remote names distinct from paths, URLs, options and refspecs.
    package static func validName(_ name: String) -> Bool {
        !name.isEmpty && name.utf8.count <= 128 && !name.hasPrefix("-") && !name.hasPrefix(".") &&
        !name.hasSuffix(".") && !name.hasSuffix(".lock") && !name.contains("..") &&
        name.allSatisfy { $0.isLetter || $0.isNumber || "._-".contains($0) }
    }

    package static func == (lhs: Self, rhs: Self) -> Bool {
        lhs.id == rhs.id && lhs.fetch == rhs.fetch && lhs.push == rhs.push
    }
    package init(name: String, fetch: Endpoint?, push: Endpoint?) {
        self.name = name
        self.fetch = fetch
        self.push = push
    }
}

package struct GitDistance: Sendable, Equatable {
    package let ahead, behind: Int
    package var diverged: Bool { ahead > 0 && behind > 0 }
    package var summary: String { "\(ahead) ahead · \(behind) behind" }
    package init(ahead: Int, behind: Int) {
        self.ahead = ahead
        self.behind = behind
    }
}

package struct GitSyncState: Sendable {
    package let project: UInt64
    package let snapshot: GitSnapshot
    package let branches: [GitBranch]
    package let remotes: [GitRemote]
    package let distance: GitDistance?
    package let trackedChanges: Bool
    package let restriction: String?

    package var current: GitBranch? {
        branches.first { $0.remote == nil && $0.name.utf8.elementsEqual(snapshot.branch.utf8) }
    }
    package var upstream: GitTarget? { current?.upstream }
    package var defaultRemote: GitRemote? {
        remotes.first { $0.name.utf8.elementsEqual((upstream?.remote ?? "origin").utf8) }
            ?? remotes.first { $0.name == "origin" } ?? remotes.first
    }

    package func destination(on remote: GitRemote) -> GitTarget {
        if let upstream, upstream.remote.utf8.elementsEqual(remote.name.utf8) { return upstream }
        return GitTarget(remote: remote.name, branch: snapshot.branch)
    }

    package func tracking(_ target: GitTarget) -> GitBranch? { branches.first { $0.target == target } }

    // A push URL can designate an entirely different repository. Its
    // history cannot be inferred from this remote's fetch-tracking ref.
    package func comparisonTip(for action: GitSyncAction) -> String? {
        guard let remote = action.remote else { return nil }
        if case .push = action, remote.separatePush { return nil }
        return tracking(destination(on: remote))?.oid
    }

    package func restriction(for action: GitSyncAction, drafts: Bool) -> String? {
        if let restriction { return restriction }
        if let branch = action.branch {
            guard branches.contains(branch) else { return "The selected branch changed. Refresh the list." }
            if branch.checkedOut && branch != current { return "This branch is open in another worktree." }
        }
        if let remote = action.remote, !remotes.contains(remote) { return "The remote changed. Refresh the list." }
        switch action {
        case .addRemote: break
        case .create:
            if snapshot.head.isEmpty { return "Make a first commit before creating another local branch." }
        case .switchTo(let branch), .delete(let branch):
            if branch == current || branch.remote != nil { return "Select a different local branch." }
        case .rename(let branch):
            if branch.remote != nil { return "Only local branches can be renamed." }
        case .checkout(let branch), .track(let branch):
            guard let target = branch.target else { return "Select a remote branch." }
            if case .track = action {
                if current == nil { return "Switch to a local branch to set its upstream." }
                if upstream == target { return "Already tracking this branch." }
            }
        case .fetch(let remote):
            if remote.fetch == nil { return "Choose a remote with a single supported fetch URL." }
        case .pull(let remote):
            guard current != nil, let upstream, upstream.remote.utf8.elementsEqual(remote.name.utf8) else {
                return "Select the upstream remote or choose a remote branch and set it as upstream."
            }
            if remote.fetch == nil { return "This remote has no supported fetch URL." }
        case .push(let remote):
            if current == nil { return "Switch to a local branch with a commit before pushing." }
            if remote.push == nil { return "Pushing requires a single supported destination and a non-mirror remote." }
        }
        if action.updatesFiles {
            if drafts { return "Save or close unsaved project drafts in all windows first." }
            if trackedChanges { return "Commit the staged and modified files before switching or pulling." }
        }
        return nil
    }
}

package enum GitSyncAction: Sendable {
    case create, addRemote
    case switchTo(GitBranch), rename(GitBranch), delete(GitBranch)
    case checkout(GitBranch), track(GitBranch)
    case fetch(GitRemote), pull(GitRemote), push(GitRemote)

    package var branch: GitBranch? {
        switch self {
        case .switchTo(let b), .rename(let b), .delete(let b), .checkout(let b), .track(let b): b
        default: nil
        }
    }
    package var remote: GitRemote? {
        switch self {
        case .fetch(let r), .pull(let r), .push(let r): r
        default: nil
        }
    }
    package var updatesFiles: Bool {
        switch self {
        case .switchTo, .checkout, .pull: true
        default: false
        }
    }
    package var title: String {
        switch self {
        case .create: "Create and Switch"
        case .addRemote: "Add Remote"
        case .switchTo: "Switch Branch"
        case .rename: "Rename Branch"
        case .delete: "Delete Local Branch"
        case .checkout: "Check Out"
        case .track: "Set Upstream"
        case .fetch: "Fetch"
        case .pull: "Pull"
        case .push: "Push"
        }
    }
    package var needsName: Bool {
        switch self {
        case .create, .rename, .checkout: true
        default: false
        }
    }
}

package struct GitSyncRequest: Identifiable, Sendable {
    package struct Transfer: Sendable {
        package let target: GitTarget
        package let tip: String?
        package let count: Int
        package let subjects: [String]
    }

    package let id = UUID()
    package let state: GitSyncState
    package let action: GitSyncAction
    package var name = ""
    package var address = ""
    package var transfer: Transfer?

    package var nameIssue: String? {
        if case .addRemote = action {
            guard GitRemote.validName(name) else {
                return "Use letters, numbers, dots, underscores or dashes for the remote name."
            }
            guard !state.remotes.contains(where: { $0.name == name }) else { return "This remote already exists." }
            guard GitSyncRepository.validAddress(address) else {
                return "Enter a Git URL or an absolute folder path. Leave passwords, tokens and query strings out."
            }
            return nil
        }
        guard action.needsName else { return nil }
        guard !name.isEmpty, !name.hasPrefix("-"), !name.hasPrefix("refs/"), name != "HEAD",
              !name.contains("@{"), !name.contains(".."), !name.hasSuffix("."), name.utf8.count <= 1024,
              name.rangeOfCharacter(from: .controlCharacters) == nil,
              !name.contains(where: { " ~^:?*[\\".contains($0) }),
              name.split(separator: "/", omittingEmptySubsequences: false)
                .allSatisfy({ !$0.isEmpty && !$0.hasPrefix(".") && !$0.hasSuffix(".lock") }) else {
            return "Enter a valid local branch name."
        }
        if state.branches.contains(where: { $0.remote == nil && $0.name.utf8.elementsEqual(name.utf8) }) {
            return "That local branch already exists."
        }
        return nil
    }

    package static var stale: ClientError {
        .rejected("The checkout, branch or remote changed. Refresh and review the new state.")
    }
    package init(state: GitSyncState, action: GitSyncAction, name: String = "", address: String = "", transfer: Transfer? = nil) {
        self.state = state
        self.action = action
        self.name = name
        self.address = address
        self.transfer = transfer
    }
}
