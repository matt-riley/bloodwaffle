import Foundation
import WaffleCore

extension NativeIntegration {
    static func verifyGitSync(api: WorkspaceAPI, project: String) async throws {
        // All network-shaped operations stay inside one disposable fixture.
        let root = URL(fileURLWithPath: project).deletingLastPathComponent()
        try await verifyGitProcess(in: root)
        let repo = root.appendingPathComponent("Sync project")
        let peer = root.appendingPathComponent("Other clone")
        let remote = root.appendingPathComponent("Shared remote.git")
        let secondary = root.appendingPathComponent("Fork.git")
        @discardableResult
        func git(_ at: URL, _ args: String..., transport: GitProcess.Transport = .local) async throws -> String {
            let data = try await GitProcess(root: at.path).run(args, transport: transport)
            return String(decoding: data, as: UTF8.self).trimmingCharacters(in: .newlines)
        }
        func write(_ at: URL, _ contents: String, file: String = "price.txt") throws {
            try Data(contents.utf8).write(to: at.appendingPathComponent(file), options: .atomic)
        }
        func read(_ file: String = "price.txt") throws -> String {
            try String(contentsOf: repo.appendingPathComponent(file), encoding: .utf8)
        }
        func check(_ result: Bool, line: UInt = #line) {
            precondition(result, "Git sync check failed at line \(line)")
        }
        func commit(_ at: URL, _ message: String) async throws {
            try await git(at, "add", "--", "price.txt")
            try await git(at, "-c", "user.name=Test", "-c", "user.email=test@example.org", "commit", "-qm", message)
        }
        try await git(root, "init", "-q", "--initial-branch=main", repo.path)
        try await git(root, "init", "-q", "--bare", "--initial-branch=main", remote.path)
        try await git(root, "init", "-q", "--bare", "--initial-branch=main", secondary.path)
        let id = try await api.perform(Command(op: "create", id: 2, name: "Sync test", kind: "project")).id
        _ = try await api.perform(Command(op: "defaults", id: id, folder: repo.path))
        let store = WorkspaceStore(api: api)
        defer { store.close() }
        store.select(id)
        for _ in 0..<100 {
            if store.detail?.folder == repo.path && store.canConfigure { break }
            try await Task.sleep(for: .milliseconds(30))
        }
        func load() async throws -> GitSyncState { try await store.gitBranches(project: id, folder: repo.path) }
        func reject(_ reason: String, _ request: GitSyncRequest) async throws {
            do { _ = try await store.syncGit(request); preconditionFailure("Expected rejection: \(reason)") }
            catch {
                guard error.localizedDescription.localizedCaseInsensitiveContains(reason) else {
                    throw ClientError.rejected("\(request.action.title) should report \(reason). Received \(error.localizedDescription)")
                }
                check(!store.busy && !store.gitBusy)
            }
        }
        @discardableResult
        func apply(_ request: GitSyncRequest) async throws -> String {
            guard case .done(let message) = try await store.syncGit(request) else { preconditionFailure("Expected result") }
            return message
        }
        func preview(_ state: GitSyncState, _ action: GitSyncAction) async throws -> GitSyncRequest {
            guard case .review(let plan) = try await store.syncGit(GitSyncRequest(state: state, action: action))
            else { preconditionFailure("Expected review") }
            return plan
        }

        try await verifyInitialRepository()
        let first = try await load()
        let origin = first.defaultRemote!
        try await verifyFirstPush()
        try await verifyPartialClone()
        try await verifyLocalBranches()
        try await verifyFetchAndPull()
        try await verifyUpstreamTracking()
        try await verifyDivergedBranches()
        try await verifyRemoteDestinations()

        func verifyInitialRepository() async throws {
            let empty = try await load()
            check(empty.snapshot.head.isEmpty && empty.current == nil && empty.branches.isEmpty)
            try await reject("first commit", GitSyncRequest(state: empty, action: .create, name: "test"))
            try write(repo, "one\n")
            try await commit(repo, "Initial")
            let local = try await load()
            check(local.remotes.isEmpty && local.current?.name == "main")
            try await reject("valid local branch", GitSyncRequest(state: local, action: .create, name: "--force"))
            try await reject("branch name", GitSyncRequest(state: local, action: .create, name: "bad..branch"))
            try await reject("already exists", GitSyncRequest(state: local, action: .create, name: "main"))
            let privateURL = "https://user:fixture@host.invalid/repo"
            try await reject("Leave passwords", GitSyncRequest(state: local, action: .addRemote, name: "origin", address: privateURL))
            try await apply(GitSyncRequest(state: local, action: .addRemote, name: "origin", address: remote.path))
        }

        func verifyFirstPush() async throws {
            for bad in ["-v", "team/origin", "../other", "host:path", "bad.lock", "name with spaces", "one\ntwo"] {
                let invalid = GitRemote(name: bad, fetch: origin.fetch, push: origin.push)
                check(!GitRemote.validName(bad))
                try await reject("remote name", GitSyncRequest(state: first, action: .fetch(invalid)))
                try await reject("remote name", GitSyncRequest(state: first, action: .addRemote, name: bad, address: remote.path))
            }
            try await git(repo, "remote", "add", "team/nested", secondary.path)
            check(try await load().remotes.map(\.name) == ["origin"])
            try await git(repo, "remote", "remove", "team/nested")
            do {
                try await git(repo, "ls-remote", "--", remote.path)
                preconditionFailure("An ordinary local Git call must not connect to a remote.")
            } catch { check(!error.localizedDescription.contains(remote.path)) }
            do {
                try await git(repo, "show", "private-fixture-detail")
                preconditionFailure("Expected unknown revision.")
            } catch { check(!error.localizedDescription.contains("private-fixture-detail")) }
            let publish = try await preview(first, .push(origin))
            check(publish.transfer?.count == 1 && publish.transfer?.tip == nil && publish.transfer?.subjects.first?.contains("Initial") == true)
            check(try await git(remote, "for-each-ref").isEmpty)
            // Change just the reviewed destination at the last authorization
            // boundary, after the remote inventory was checked.
            let config = repo.appendingPathComponent(".git/config")
            let original = try Data(contentsOf: config)
            let changed = String(decoding: original, as: UTF8.self).replacingOccurrences(of: remote.path, with: secondary.path)
            let service = GitSyncRepository(project: id, folder: repo.path, api: api)
            do {
                _ = try await service.run(publish) { try Data(changed.utf8).write(to: config, options: .atomic) }
                preconditionFailure("The destination changed after review.")
            } catch {
                check(error.localizedDescription.contains("remote changed"))
            }
            try original.write(to: config, options: .atomic)
            check(try await git(secondary, "for-each-ref").isEmpty)
            try await git(repo, "remote", "set-url", "--push", "origin", secondary.path)
            try await reject("remote changed", publish)
            check(try await git(secondary, "for-each-ref").isEmpty)
            let split = try await load()
            check(split.defaultRemote?.separatePush == true)
            let splitReview = try await preview(split, .push(split.defaultRemote!))
            check(splitReview.transfer?.tip == nil)
            try await git(repo, "config", "--unset", "remote.origin.pushurl")
            try await git(repo, "symbolic-ref", "refs/remotes/origin/main", "refs/heads/main")
            try await reject("outside this remote", publish)
            try await reject("outside this remote", GitSyncRequest(state: first, action: .fetch(origin)))
            try await git(repo, "symbolic-ref", "--delete", "refs/remotes/origin/main")
            try await git(repo, "config", "remote.origin.fetch", "+refs/heads/*:refs/heads/unrelated/*")
            try await reject("outside its tracking branches", publish)
            check(try await git(remote, "for-each-ref").isEmpty)
            check(try await git(repo, "branch", "--list", "unrelated/*").isEmpty)
            try await git(repo, "config", "remote.origin.fetch", "+refs/heads/*:refs/remotes/origin/*")
            try await git(repo, "config", "push.followTags", "true")
            try await git(repo, "-c", "user.name=Test", "-c", "user.email=test@example.org", "tag", "-a", "local-only", "-m", "Private tag")
            try await git(repo, "config", "remote.origin.push", "refs/heads/*:refs/heads/*")
            try await git(repo, "branch", "not-published")
            try await apply(publish)
            check(try await git(remote, "for-each-ref", "--format=%(refname)") == "refs/heads/main")
            try await git(repo, "symbolic-ref", "refs/remotes/origin/HEAD", "refs/remotes/origin/main")
            let linked = try await load()
            check(linked.upstream == GitTarget(remote: "origin", branch: "main"))
            check(linked.distance == GitDistance(ahead: 0, behind: 0))
        }

        func verifyPartialClone() async throws {
            try await git(root, "clone", "-q", "--no-local", "--", remote.path, peer.path, transport: .transfer)
            try await git(remote, "config", "uploadpack.allowFilter", "true")
            let partial = root.appendingPathComponent("Partial clone")
            try await git(root, "clone", "-q", "--no-local", "--no-checkout", "--filter=blob:none", "--", remote.path, partial.path, transport: .transfer)
            let blob = try await git(repo, "rev-parse", "HEAD:price.txt")
            let missing = "?" + blob
            check(try await git(partial, "rev-list", "--objects", "--all", "--missing=print").contains(missing))
            do {
                try await git(partial, "cat-file", "-e", blob)
                preconditionFailure("Reading a missing object must not trigger a transfer.")
            } catch { check(!error.localizedDescription.contains(remote.path)) }
            check(try await git(partial, "rev-list", "--objects", "--all", "--missing=print").contains(missing))
        }

        func verifyLocalBranches() async throws {
            // Create a branch for agent edits without disturbing its staged or disk versions.
            try write(repo, "two\n")
            try await git(repo, "add", "--", "price.txt")
            try write(repo, "three\n")
            let dirty = try await load()
            try await apply(GitSyncRequest(state: dirty, action: .create, name: "feature/price"))
            let feature = try await load()
            check(feature.current?.name == "feature/price" && feature.upstream == nil)
            check(try read() == "three\n")
            check(try await git(repo, "show", ":price.txt") == "two")
            let main = feature.branches.first { $0.remote == nil && $0.name == "main" }!
            try await reject("modified files", GitSyncRequest(state: feature, action: .switchTo(main)))
            try await apply(GitSyncRequest(state: feature, action: .rename(feature.current!), name: "prices"))
            try await commit(repo, "Prices")
            let renamed = try await load()
            check(renamed.current?.name == "prices")
            store.otherGitDrafts = { _ in true }
            try await reject("unsaved", GitSyncRequest(state: renamed, action: .switchTo(main)))
            store.otherGitDrafts = nil
            let switchReview = GitSyncRequest(state: renamed, action: .switchTo(main))
            store.commitMessage = "Draft while browsing branches"
            try await git(repo, "branch", "-m", "main", "renamed-by-peer")
            try await reject("selected branch changed", switchReview)
            check(try await git(repo, "branch", "--show-current") == "prices")
            check(try read() == "three\n" && store.commitMessage == "Draft while browsing branches")
            try await git(repo, "branch", "-m", "renamed-by-peer", "main")
            try await apply(switchReview)
            check(store.commitMessage == "Draft while browsing branches")
            check(try read() == "one\n")
            let back = try await load()
            try await reject("selected branch changed", GitSyncRequest(state: back, action: .delete(renamed.current!)))
            let unmerged = back.branches.first { $0.name == "prices" }!
            try await reject("missing from HEAD", GitSyncRequest(state: back, action: .delete(unmerged)))
            try await reject("different local", GitSyncRequest(state: back, action: .delete(back.current!)))
            let merged = back.branches.first { $0.name == "not-published" }!
            try await apply(GitSyncRequest(state: back, action: .delete(merged)))
            check(try await git(repo, "branch", "--list", "not-published").isEmpty)
        }

        func verifyFetchAndPull() async throws {
            try await git(repo, "worktree", "add", "-q", root.appendingPathComponent("Linked checkout").path, "prices")
            let worktrees = try await load()
            let used = worktrees.branches.first { $0.name == "prices" }!
            try await reject("another worktree", GitSyncRequest(state: worktrees, action: .switchTo(used)))

            try write(peer, "from peer\n")
            try write(repo, "private.local\n", file: ".git/info/exclude")
            try write(repo, "unsynced local file\n", file: "private.local")
            try write(peer, "tracked remote file\n", file: "private.local")
            try await git(peer, "add", "--", "private.local")
            try await commit(peer, "Incoming")
            try await git(peer, "push", "-q", "origin", "main", "HEAD:refs/heads/releases/v2", transport: .transfer)
            try await apply(GitSyncRequest(state: worktrees, action: .fetch(origin)))
            let fetched = try await load()
            check(try read() == "one\n" && fetched.distance == GitDistance(ahead: 0, behind: 1))
            try await reject("newer remote", GitSyncRequest(state: fetched, action: .push(origin)))
            let file = try await api.files(id: id, path: "price.txt", folder: repo.path)
            let editor = EditorTabs(ProjectDraft(id: id, folder: repo.path, path: "price.txt", file: file)!)
            store.fileEditor = editor
            let incoming = try await preview(fetched, .pull(origin))
            let tip = try await git(peer, "rev-parse", "HEAD")
            check(try incoming.transfer?.count == 1 && incoming.transfer?.tip == tip && read() == "one\n")
            try write(repo, "local edit\n")
            try await reject("modified files", incoming)
            check(try read() == "local edit\n")
            try write(repo, "one\n")
            let collision = try await preview(load(), .pull(origin))
            try await reject("overwritten", collision)
            check(try read("private.local") == "unsynced local file\n" && read() == "one\n")
            try FileManager.default.moveItem(at: repo.appendingPathComponent("private.local"),
                                             to: root.appendingPathComponent("preserved.local"))
            let safePull = try await preview(load(), .pull(origin))
            try await apply(safePull)
            check(try read("private.local") == "tracked remote file\n")
            check(try read() == "from peer\n" && editor.active.text == "from peer\n")
            store.fileEditor = nil
        }

        func verifyUpstreamTracking() async throws {
            let updated = try await load()
            let release = updated.branches.first { $0.display == "origin/releases/v2" }!
            try await apply(GitSyncRequest(state: updated, action: .checkout(release), name: "release"))
            let checked = try await load()
            check(checked.current?.name == "release" && checked.upstream == release.target)
            let releaseReview = try await preview(checked, .push(origin))
            check(releaseReview.transfer?.target == GitTarget(remote: "origin", branch: "releases/v2"))
            let upstream = checked.branches.first { $0.display == "origin/main" }!
            try await apply(GitSyncRequest(state: checked, action: .track(upstream)))
            check(try await load().upstream == upstream.target)
            let fresh = try await load()
            let primary = fresh.branches.first { $0.name == "main" && $0.remote == nil }!
            try await apply(GitSyncRequest(state: fresh, action: .switchTo(primary)))
        }

        func verifyDivergedBranches() async throws {
            try write(repo, "outgoing\n")
            try await commit(repo, "Outgoing")
            let ahead = try await load()
            check(ahead.distance == GitDistance(ahead: 1, behind: 0))
            let stale = try await preview(ahead, .push(origin))
            try write(repo, "outgoing too\n")
            try await commit(repo, "More work")
            try await reject("changed", stale)
            let outbound = try await preview(load(), .push(origin))
            check(outbound.transfer?.count == 2)
            try await apply(outbound)
            check(try await git(remote, "show", "main:price.txt") == "outgoing too")
            try await git(peer, "pull", "--ff-only", "-q", transport: .transfer)
            try write(peer, "peer wins\n")
            try await commit(peer, "Concurrent work")
            try write(repo, "local wins\n")
            try await commit(repo, "Local work")
            let race = try await preview(load(), .push(origin))
            try await git(peer, "push", "-q", "origin", "main", transport: .transfer)
            try await reject("push was rejected", race)
            try await reject("diverged", GitSyncRequest(state: try await load(), action: .pull(origin)))
            check(try read() == "local wins\n")
            check(try await git(remote, "show", "main:price.txt") == "peer wins")
        }

        func verifyRemoteDestinations() async throws {
            // Do not select a mirror or several destinations implicitly. Neither
            // remote credentials nor arbitrary server diagnostics reach SwiftUI.
            try await git(repo, "config", "remote.origin.mirror", "true")
            check(try await load().defaultRemote?.push == nil)
            try await git(repo, "config", "--unset", "remote.origin.mirror")
            try await git(repo, "remote", "set-url", "--push", "origin", secondary.path)
            let redirected = try await load()
            let separate = try await preview(redirected, .push(redirected.defaultRemote!))
            check(separate.transfer?.tip == nil)
            let receipt = try await apply(separate)
            check(receipt.contains("Fetch to compare"))
            check(try await git(secondary, "show", "main:price.txt") == "local wins")
            check(try await git(remote, "show", "main:price.txt") == "peer wins")
            // A named push can advance origin/main even though it went to a fork.
            // An explicit fetch should restore the comparison with the upstream.
            let pushed = try await load()
            try await apply(GitSyncRequest(state: pushed, action: .fetch(pushed.defaultRemote!)))
            check(try await load().distance == GitDistance(ahead: 1, behind: 1))
            check(try read() == "local wins\n")
            try await git(repo, "switch", "--quiet", "--detach")
            let detached = try await load()
            check(detached.current == nil && detached.snapshot.head == pushed.snapshot.head)
            try await reject("Switch to a local branch", GitSyncRequest(state: detached, action: .push(detached.defaultRemote!)))
            try await apply(GitSyncRequest(state: detached, action: .create, name: "feature/rescued"))
            let rescued = try await load()
            check(rescued.current?.name == "feature/rescued" && rescued.snapshot.head == detached.snapshot.head)
            try await git(repo, "remote", "set-url", "--add", "--push", "origin", remote.path)
            check(try await load().defaultRemote?.push == nil)
            let secret = "https://name:fixture_token@host.invalid/team/project.git?key=fixture_token#private"
            check(GitSyncRepository.endpoint(secret)?.label == "https://host.invalid/team/project.git")
            check(GitSyncRepository.endpoint("git@host.invalid:team/repo.git")?.label == "host.invalid:team/repo.git")
            check(GitSyncRepository.endpoint("ext::helper") == nil)
            check(GitSyncRepository.endpoint("http://host.invalid/repo")?.insecure == true)
            check(GitSyncRepository.endpoint("git://host.invalid/repo")?.insecure == true)
            check(GitSyncRepository.endpoint("https://host.invalid/repo")?.insecure == false)
            check(GitSyncRepository.endpoint("git@host.invalid:repo")?.insecure == false)
            check(GitSyncRepository.validAddress(remote.absoluteString))
            check(GitSyncRepository.validAddress("git@host.invalid:org/example.git"))
            check(!GitSyncRepository.validAddress("ssh://username:password@host.invalid/repo"))
            check(!GitSyncRepository.validAddress("https://host.invalid/team/repo?token=foo"))
            check(!GitSyncRepository.validAddress("ext::helper"))
            check(!GitSyncError.diagnostic("fatal: " + secret, network: true).localizedDescription.contains("fixture_token"))
        }
    }
}
