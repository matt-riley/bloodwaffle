import Foundation

// Ref names are byte strings to Git. Keep exact identity even when two names
// compare equal after Swift's Unicode normalization.
struct GitTarget: Sendable, Equatable {
    let remote, branch: String
    var display: String { "\(remote)/\(branch)" }
    var ref: String { "refs/remotes/" + display }
    static func == (lhs: Self, rhs: Self) -> Bool {
        lhs.remote.utf8.elementsEqual(rhs.remote.utf8) && lhs.branch.utf8.elementsEqual(rhs.branch.utf8)
    }
}

struct GitBranch: Identifiable, Equatable, Sendable {
    let name, oid: String
    let remote: String?
    let upstream: GitTarget?
    let checkedOut: Bool

    var target: GitTarget? { remote.map { GitTarget(remote: $0, branch: name) } }
    var display: String { target?.display ?? name }
    var ref: String { target?.ref ?? "refs/heads/" + name }
    var id: Data { Data(ref.utf8) }
    static func == (lhs: Self, rhs: Self) -> Bool {
        lhs.id == rhs.id && lhs.oid == rhs.oid && lhs.target == rhs.target &&
        lhs.upstream == rhs.upstream && lhs.checkedOut == rhs.checkedOut
    }
}

struct GitRemote: Identifiable, Sendable, Equatable {
    struct Endpoint: Sendable, Equatable {
        let label: String
        let fingerprint: Data
        var insecure: Bool { label.hasPrefix("http://") || label.hasPrefix("git://") }
    }
    let name: String
    let fetch, push: Endpoint?
    var id: Data { Data(name.utf8) }
    var separatePush: Bool { push != fetch }

    // Keep remote names distinct from paths, URLs, options and refspecs.
    static func validName(_ name: String) -> Bool {
        !name.isEmpty && name.utf8.count <= 128 && !name.hasPrefix("-") && !name.hasPrefix(".") &&
        !name.hasSuffix(".") && !name.hasSuffix(".lock") && !name.contains("..") &&
        name.allSatisfy { $0.isLetter || $0.isNumber || "._-".contains($0) }
    }

    static func == (lhs: Self, rhs: Self) -> Bool {
        lhs.id == rhs.id && lhs.fetch == rhs.fetch && lhs.push == rhs.push
    }
}

struct GitDistance: Sendable, Equatable {
    let ahead, behind: Int
    var diverged: Bool { ahead > 0 && behind > 0 }
    var summary: String { "\(ahead) ahead · \(behind) behind" }
}

struct GitSyncState: Sendable {
    let project: UInt64
    let snapshot: GitSnapshot
    let branches: [GitBranch]
    let remotes: [GitRemote]
    let distance: GitDistance?
    let trackedChanges: Bool
    let restriction: String?

    var current: GitBranch? {
        branches.first { $0.remote == nil && $0.name.utf8.elementsEqual(snapshot.branch.utf8) }
    }
    var upstream: GitTarget? { current?.upstream }
    var defaultRemote: GitRemote? {
        remotes.first { $0.name.utf8.elementsEqual((upstream?.remote ?? "origin").utf8) }
            ?? remotes.first { $0.name == "origin" } ?? remotes.first
    }

    func destination(on remote: GitRemote) -> GitTarget {
        if let upstream, upstream.remote.utf8.elementsEqual(remote.name.utf8) { return upstream }
        return GitTarget(remote: remote.name, branch: snapshot.branch)
    }

    func tracking(_ target: GitTarget) -> GitBranch? { branches.first { $0.target == target } }

    // A push URL can designate an entirely different repository. Its
    // history cannot be inferred from this remote's fetch-tracking ref.
    func comparisonTip(for action: GitSyncAction) -> String? {
        guard let remote = action.remote else { return nil }
        if case .push = action, remote.separatePush { return nil }
        return tracking(destination(on: remote))?.oid
    }

    func restriction(for action: GitSyncAction, drafts: Bool) -> String? {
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

enum GitSyncAction: Sendable {
    case create, addRemote
    case switchTo(GitBranch), rename(GitBranch), delete(GitBranch)
    case checkout(GitBranch), track(GitBranch)
    case fetch(GitRemote), pull(GitRemote), push(GitRemote)

    var branch: GitBranch? {
        switch self {
        case .switchTo(let b), .rename(let b), .delete(let b), .checkout(let b), .track(let b): b
        default: nil
        }
    }
    var remote: GitRemote? {
        switch self {
        case .fetch(let r), .pull(let r), .push(let r): r
        default: nil
        }
    }
    var updatesFiles: Bool {
        switch self {
        case .switchTo, .checkout, .pull: true
        default: false
        }
    }
    var title: String {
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
    var needsName: Bool {
        switch self {
        case .create, .rename, .checkout: true
        default: false
        }
    }
}

struct GitSyncRequest: Identifiable, Sendable {
    struct Transfer: Sendable {
        let target: GitTarget
        let tip: String?
        let count: Int
        let subjects: [String]
    }

    let id = UUID()
    let state: GitSyncState
    let action: GitSyncAction
    var name = ""
    var address = ""
    var transfer: Transfer?

    var nameIssue: String? {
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

    static var stale: ClientError {
        .rejected("The checkout, branch or remote changed. Refresh and review the new state.")
    }
}
