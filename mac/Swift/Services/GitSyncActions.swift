import Foundation

package enum GitSyncResult: Sendable {
    case review(GitSyncRequest)
    case done(String)
}

extension GitSyncRepository {
    private func recheck(_ request: GitSyncRequest) async throws -> GitSyncState {
        let fresh = try await inspect()
        guard project == request.state.project, request.state.snapshot.matches(fresh.snapshot),
              request.state.current == fresh.current else { throw GitSyncRequest.stale }
        if let reason = fresh.restriction(for: request.action, drafts: false) { throw ClientError.rejected(reason) }
        if let name = request.action.branch?.remote {
            let reviewed = request.state.remotes.first { $0.name.utf8.elementsEqual(name.utf8) }
            guard let reviewed, fresh.remotes.contains(reviewed) else { throw GitSyncRequest.stale }
        }
        if let transfer = request.transfer {
            guard let remote = request.action.remote, fresh.destination(on: remote) == transfer.target,
                  fresh.comparisonTip(for: request.action) == transfer.tip else { throw GitSyncRequest.stale }
        }
        return fresh
    }

    private func fetch(_ remote: GitRemote, branch: String = "*") async throws {
        guard try await self.remote(named: remote.name) == remote else { throw GitSyncRequest.stale }
        // Like a normal clone, accept rewritten history only into this
        // remote's tracking namespace. Never apply '+' to a push or local head.
        let refspec = "+refs/heads/\(branch):refs/remotes/\(remote.name)/\(branch)"
        try await git.run(["fetch", "--no-tags", "--no-prune", "--no-recurse-submodules", "--no-auto-maintenance",
                     "--atomic", "--no-write-fetch-head", "--refmap=", "--", remote.name, refspec], transport: .transfer)
    }

    private func preview(_ action: GitSyncAction, state: GitSyncState, remote: GitRemote,
                         pulling: Bool) async throws -> GitSyncResult {
        let head = state.snapshot.head
        let target = state.destination(on: remote)
        let tip = state.comparisonTip(for: action)
        let range: String
        let count: Int
        if let tip {
            let delta = try await distance(head, tip)
            if delta.diverged {
                throw ClientError.rejected("The branches have diverged. Reconcile their history before syncing. No merge or force push was attempted.")
            }
            if pulling {
                guard delta.behind > 0 else { return .done("Fetched \(target.display). No incoming commits.") }
                range = "\(head)..\(tip)"
                count = delta.behind
            } else {
                guard delta.behind == 0 else { throw ClientError.rejected("Pull the newer remote commits before pushing.") }
                range = "\(tip)..\(head)"
                count = delta.ahead
            }
        } else {
            guard !pulling else { throw GitSyncRequest.stale }
            range = head
            guard let total = try await Int(text(["rev-list", "--count", head, "--"])) else { throw ClientError.malformed }
            count = total
        }
        let lines = try await text(["log", "--no-show-signature", "--no-decorate", "--no-color",
                              "--format=%h %s", "--max-count=12", range, "--"])
        let subjects = lines.split(separator: "\n").map { String($0.prefix(512)) }
        var plan = GitSyncRequest(state: state, action: action)
        plan.transfer = .init(target: target, tip: tip, count: count, subjects: subjects)
        return .review(plan)
    }

    private func checkTrackingRefs(_ remote: GitRemote, target: GitTarget?) async throws {
        // Git follows symbolic destinations on explicit ref updates. A normal
        // origin/HEAD alias is fine, but never let a transfer move local HEAD.
        let root = "refs/remotes/\(remote.name)/"
        let aliases = try await text(["for-each-ref", "--format=%(symref)", root])
        guard aliases.split(separator: "\n").allSatisfy({ $0.utf8.starts(with: root.utf8) }) else {
            throw ClientError.rejected("A tracking ref points outside this remote. Check the repository before syncing.")
        }
        if let target, try await text(["symbolic-ref", "-q", target.ref], allowAbsent: true).isEmpty == false {
            throw ClientError.rejected("The destination is a symbolic tracking ref. Choose a direct remote branch.")
        }
    }

    private func checkTrackingDestinations(_ target: GitTarget) async throws {
        // Even a push with one explicit refspec updates local refs via the
        // remote's fetch mappings. Do not let those target local branches.
        let mappings = try await text(["config", "--null", "--get-all", "remote.\(target.remote).fetch"], allowAbsent: true)
        for mapping in mappings.split(separator: "\0") {
            guard let colon = mapping.firstIndex(of: ":") else { continue }
            let destination = mapping[mapping.index(after: colon)...]
            if destination.isEmpty || destination.utf8.starts(with: "refs/remotes/\(target.remote)/".utf8) { continue }
            let source = mapping[..<colon].drop(while: { $0 == "+" })
            let prefix = source.prefix { $0 != "*" }
            if source.hasPrefix("refs/"), !"refs/heads/\(target.branch)".utf8.starts(with: prefix.utf8) { continue }
            throw ClientError.rejected("This remote maps updates outside its tracking branches. Choose another remote or check its fetch settings before pushing.")
        }
    }

    private func setUpstream(_ target: GitTarget, local: String) async throws {
        try await git.run(["branch", "--set-upstream-to=\(target.ref)", "--", local])
    }

    private func verifyName(_ request: GitSyncRequest) async throws {
        if let reason = request.nameIssue { throw ClientError.rejected(reason) }
        guard request.action.needsName else { return }
        let checked = try await text(["check-ref-format", "--branch", request.name])
        guard request.name.utf8.elementsEqual(checked.utf8) else { throw GitSyncRequest.stale }
    }

    // A pull has a fetch phase, followed by review of an immutable commit
    // range. A push preview is entirely local. No remote write before review.
    @concurrent package func run(_ request: GitSyncRequest,
                         authorize: @MainActor @Sendable () throws -> Void) async throws -> GitSyncResult {
        if let name = request.action.remote?.name ?? request.action.branch?.remote, !GitRemote.validName(name) {
            throw ClientError.rejected("Unsupported remote name. Use a simple remote name without paths or options.")
        }
        let state = try await recheck(request)
        try await verifyName(request)
        if let remote = request.action.remote {
            try await git.run(["check-ref-format", "refs/remotes/" + remote.name + "/branch"])
            if !state.snapshot.branch.isEmpty {
                try await git.run(["check-ref-format", "refs/heads/" + state.destination(on: remote).branch])
            }
        }
        if request.action.updatesFiles {
            let status = try await git.run(["status", "--porcelain=v1", "-z", "--untracked-files=no", "--ignore-submodules=none"])
            guard status.isEmpty else { throw ClientError.rejected("Commit the staged and modified files before switching or pulling.") }
        }
        let snapshot = state.snapshot
        try await verify(snapshot)
        try Task.checkCancellation()
        try await authorize()
        let options = ["switch", "--no-overwrite-ignore", "--no-recurse-submodules", "--no-guess"]
        switch request.action {
        case .addRemote:
            try await git.run(["remote", "add", "--", request.name, request.address])
            return .done("Added \(request.name). Fetch to load its branches.")
        case .create:
            try await git.run(options + ["--no-track", "-c", request.name, "--", snapshot.head])
            return .done("Created and switched to \(request.name).")
        case .switchTo(let branch):
            try await git.run(options + ["--", branch.name])
            return .done("Switched to \(branch.name).")
        case .checkout(let branch):
            try await git.run(options + ["--track", "-c", request.name, "--", branch.ref])
            return .done("Switched to \(request.name), tracking \(branch.display).")
        case .rename(let branch):
            try await git.run(["branch", "-m", "--", branch.name, request.name])
            return .done("Renamed \(branch.name) to \(request.name) locally.")
        case .delete(let branch):
            // Git -d may compare against the upstream instead of HEAD. Require
            // the reviewed tip to be contained in this checkout as well.
            guard !snapshot.head.isEmpty,
                  try await text(["rev-list", "--max-count=1", "\(snapshot.head)..\(branch.oid)", "--"]).isEmpty
            else { throw ClientError.rejected("This branch has commits missing from HEAD. Merge them before deleting it.") }
            try await git.run(["branch", "-d", "--", branch.name])
            return .done("Deleted local branch \(branch.name).")
        case .track(let branch):
            guard let target = branch.target else { throw GitSyncRequest.stale }
            try await setUpstream(target, local: snapshot.branch)
            return .done("\(snapshot.branch) now tracks \(target.display).")
        case .fetch(let remote):
            try await checkTrackingRefs(remote, target: nil)
            try await fetch(remote)
            return .done("Fetched branches from \(remote.name).")
        case .pull(let remote):
            guard let transfer = request.transfer else {
                guard let upstream = state.upstream else { throw GitSyncRequest.stale }
                try await checkTrackingRefs(remote, target: upstream)
                try await fetch(remote, branch: upstream.branch)
                let fresh = try await recheck(request)
                try await authorize()
                return try await preview(request.action, state: fresh, remote: remote, pulling: true)
            }
            guard let tip = transfer.tip else { throw GitSyncRequest.stale }
            try await git.run(["-c", "merge.autoStash=false", "-c", "submodule.recurse=false", "merge", "--ff-only",
                         "--no-autostash", "--no-edit", "--no-overwrite-ignore", "--", tip])
            return .done("Fast-forwarded \(snapshot.branch) to \(tip.prefix(8)).")
        case .push(let remote):
            let destination = state.destination(on: remote)
            try await checkTrackingRefs(remote, target: destination)
            try await checkTrackingDestinations(destination)
            guard let transfer = request.transfer else {
                return try await preview(request.action, state: state, remote: remote, pulling: false)
            }
            let target = transfer.target
            // Pin the source object, specify just one destination branch and
            // opt out of implicit tags, mirrors and recursive submodule pushes.
            let refspec = "\(snapshot.head):refs/heads/\(target.branch)"
            guard try await self.remote(named: remote.name) == remote else { throw GitSyncRequest.stale }
            try await git.run(["-c", "remote.\(remote.name).mirror=false", "push", "--porcelain", "--no-mirror",
                         "--no-follow-tags", "--recurse-submodules=no", "--no-force", "--no-prune",
                         "--", remote.name, refspec], transport: .transfer)
            let sent = "Pushed \(snapshot.head.prefix(8)) to \(target.display)."
            if remote.separatePush {
                return .done(sent + " Git can update the local tracking ref on push. Fetch to compare with the separate upstream.")
            }
            if state.upstream == nil {
                do {
                    let fresh = try await inspect()
                    guard fresh.snapshot.matches(snapshot), fresh.current == state.current,
                          fresh.remotes.contains(remote), fresh.tracking(target)?.oid == snapshot.head
                    else { throw GitSyncRequest.stale }
                    try await authorize()
                    try await setUpstream(target, local: snapshot.branch)
                } catch {
                    return .done(sent + " Upstream was not set. Refresh and check tracking.")
                }
            }
            return .done(sent)
        }
    }
}
