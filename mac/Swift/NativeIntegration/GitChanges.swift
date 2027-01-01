import Foundation
import AppKit
import WaffleCore

extension NativeIntegration {
    static func verifyAgentCommit(store: WorkspaceStore, project: String, otherSession: UInt64) async throws {
        let id = store.selection
        let git = GitProcess(root: project)
        try await git.run(["config", "user.name", "Test"])
        try await git.run(["config", "user.email", "fixture@example.org"])
        try await git.run(["config", "commit.gpgSign", "false"])
        let changes = try await store.api.changes(id: id, path: "note.txt", folder: project, kind: "unstaged")
        precondition(changes.patch.contains("+Approved\n+Second"))
        let row = changes.changes(split: true).first { $0.path == "note.txt" && $0.scope == .unstaged }!
        let patch = GitPatch(changes.patch)!
        let added = patch.hunks[0].rows.first { $0.source == "Second" }!
        let removed = patch.hunks[0].rows.first { $0.source == "New line" }!
        let visit = store.navigation
        let reference = GitReference(file: row, comparison: .local, line: added, visit: visit)!
        precondition(reference.text == "note.txt:2 (On disk)")
        precondition(GitReference(file: row, comparison: .local, line: removed, visit: visit)?.text == "note.txt:1 (Staged)")
        store.draft?.text = "Discuss this"
        store.draft?.audience = .agent
        store.commitMessage = "Prepare a commit"
        store.openChanges()
        precondition(store.insertReference(reference))
        precondition(store.draft?.text == "Discuss this\nnote.txt:2 (On disk)" && store.draft?.audience == .agent)
        precondition(store.commitMessage == "Prepare a commit" && store.showChanges)
        store.draft?.audience = .inspect
        precondition(store.insertReference(reference) && store.draft?.audience == .inspect)
        store.draft?.audience = .team
        precondition(!store.insertReference(reference))
        store.discardComposer()
        store.closeChanges()
        store.select(otherSession)
        try await eventually("switch away from patch") { store.detail?.selected == otherSession }
        store.draft?.audience = .agent
        store.openChanges()
        let otherDraft = store.draft?.text
        precondition(store.canInsertReference && !store.insertReference(reference) && store.draft?.text == otherDraft)
        store.select(id)
        try await eventually("return to patch") { store.detail?.selected == id }
        precondition(store.commitMessage == "Prepare a commit")
        let stage = try GitRequest(project: id, folder: project, review: changes, action: .toggle(row))
        let prior = store.stagingPrompt
        defer { store.stagingPrompt = prior }
        store.stagingPrompt = { _ in .alertSecondButtonReturn }
        _ = try await store.applyGit(stage)
        let index = try await store.api.changes(id: id, path: "note.txt", folder: project, kind: "staged")
        precondition(index.patch.contains("-Old line\n+Approved\n+Second"))
        let commit = try GitRequest(project: id, folder: project, review: index, action: .commit("Apply approved agent edit"))
        guard case .committed(let oid) = try await store.applyGit(commit) else { preconditionFailure("Expected commit") }
        precondition(store.commitMessage == "Prepare a commit")
        store.commitMessage = ""
        let history = try await store.api.changes(id: id, path: "note.txt")
        precondition(history.history.first?.oid == oid && history.history.first?.subject == "Apply approved agent edit")
        precondition(!history.files.contains { $0.path == "note.txt" })
    }

    static func verifyGitChanges(api: WorkspaceAPI, project: String) async throws {
        // A sibling of the disposable server fixture. No global Git identity,
        // credentials, hooks or developer repository are needed.
        let parent = URL(fileURLWithPath: project).deletingLastPathComponent()
        var repo = parent.appendingPathComponent("Git actions")
        let fs = FileManager.default
        try fs.createDirectory(at: repo, withIntermediateDirectories: false)
        func url(_ path: String) -> URL { repo.appendingPathComponent(path) }
        func write(_ path: String, _ text: String) throws { try Data(text.utf8).write(to: url(path), options: .atomic) }
        func read(_ path: String) throws -> Data { try Data(contentsOf: url(path)) }
        func exists(_ path: String) -> Bool { fs.fileExists(atPath: url(path).path) }
        @discardableResult
        func git(_ args: String...) async throws -> String {
            let git = GitProcess(root: repo.path)
            return String(decoding: try await git.run(args), as: UTF8.self)
        }
        try await git("init", "-q", "--initial-branch=main")
        try await git("config", "user.useConfigOnly", "true")
        try await git("config", "commit.gpgSign", "false")
        try await git("config", "index.skipHash", "true")
        let id = try await api.perform(Command(op: "create", id: 2, name: "Git actions", kind: "project")).id
        let store = WorkspaceStore(api: api)
        defer { store.close() }
        func useRepository() async throws {
            _ = try await api.perform(Command(op: "defaults", id: id, folder: repo.path))
            store.select(id)
            store.refresh()
            for _ in 0..<100 {
                if store.detail?.folder == repo.path && store.canConfigure { return }
                try await Task.sleep(for: .milliseconds(30))
            }
            throw ClientError.rejected("Git project never loaded")
        }
        try await useRepository()
        let peer = WorkspaceStore(api: api)
        defer { peer.close() }
        peer.select(id)
        peer.refresh()
        try await eventually("second changes window") { peer.detail?.folder == repo.path }
        store.openChanges()
        precondition(store.showingPane && store.showChanges && store.reviewSelected)
        store.commitMessage = "First window\n\nReview the index"
        peer.openChanges()
        precondition(peer.commitMessage.isEmpty)
        precondition(store.hasUnsavedWork && !peer.hasUnsavedWork)
        peer.commitMessage = "Second window"
        store.toggleFiles()
        precondition(!store.showChanges && store.showFiles)
        store.openChanges()
        precondition(!store.showFiles && store.commitMessage == "First window\n\nReview the index")
        let close = CloseReview([peer]) { prompt in
            precondition(prompt.kind == .commit && !prompt.canKeep)
            return .cancel
        }
        precondition(close == nil && peer.commitMessage == "Second window")
        let staleClose = CloseReview([peer]) { _ in .discard }!
        peer.commitMessage = "Second window, updated"
        do {
            try staleClose.finish()
            preconditionFailure("Discarded a newer commit message")
        } catch ClientError.rejected {}
        let discard = CloseReview([peer]) { _ in .discard }!
        try discard.finish()
        precondition(peer.commitMessage.isEmpty && !store.commitMessage.isEmpty)
        precondition(store.hasUnsavedWork && !peer.hasUnsavedWork)
        func review(_ path: String = "", _ kind: String = "local") async throws -> RepositoryReview {
            try await api.changes(id: id, path: path, folder: repo.path, kind: kind)
        }
        func toggle(_ path: String, _ scope: GitChange.Scope) async throws -> GitRequest {
            let state = try await review(path, scope.rawValue)
            guard let file = state.changes(split: true).first(where: { $0.scope == scope && $0.path == path }) else {
                throw ClientError.rejected("Missing \(scope) row for \(path) in \(state.files)")
            }
            return try GitRequest(project: id, folder: repo.path, review: state, action: .toggle(file))
        }
        func commit(_ message: String) async throws -> GitRequest {
            try await GitRequest(project: id, folder: repo.path, review: review(), action: .commit(message))
        }
        func reject(_ reason: String, _ work: () async throws -> Void) async throws {
            do { try await work(); preconditionFailure("Expected Git rejection: \(reason)") }
            catch {
                guard error.localizedDescription.localizedCaseInsensitiveContains(reason) else { throw error }
                precondition(!store.busy && !store.gitBusy)
            }
        }
        func check(_ value: Bool, line: UInt = #line) {
            precondition(value, "Git integration failed on line \(line)")
        }

        let literal = ":(glob)* [new].txt"
        let other = "-another file"
        let hooks = parent.appendingPathComponent("hooks")

        check(try await review().clean)
        try write(".env", "private")
        let filtered = try await review()
        check(filtered.files.isEmpty && !filtered.clean)
        try fs.removeItem(at: url(".env"))
        try await verifyPagedDiff()
        try await verifyStagingConsent()
        let oid = try await verifyInitialCommit()
        try await verifyStaleReviews()
        try await verifyCommitHooks()
        try await verifyWorktreeChanges(initialCommit: oid)
        try await verifyDetachedCommit()
        try await verifyCommitCancellation()

        func verifyPagedDiff() async throws {
            // A worker returns a ticket, then pages the diff by UTF-8 byte offset.
            // Reviewing a file must include its tail before it can be staged.
            verifyPatch()
            let long = String(repeating: "line 🧇\n", count: 16000) + "last line\n"
            try write("long.txt", long)
            let paged = try await review("long.txt", "unstaged")
            check(paged.patch.utf8.count > 131072 && paged.patch.hasSuffix("+last line\n"))
            check(paged.patch.components(separatedBy: "+line 🧇\n").count == 16001)
            try fs.removeItem(at: url("long.txt"))
        }

        func verifyStagingConsent() async throws {
            try write(literal, "first\n")
            try write(other, "untouched\n")
            let first = try await review(literal, "unstaged")
            check(first.repository?.index == "missing" && first.repository?.branch == "main" && first.patch.contains("+first"))
            try await reject("Stage a file") { _ = try await commit("Empty") }
            var consent = false
            var prompts = 0
            store.stagingPrompt = { alert in
                prompts += 1
                precondition(alert.buttons[0].title == "Cancel" && alert.informativeText.contains("filters"))
                precondition(alert.informativeText.contains(repo.path))
                return consent ? .alertSecondButtonReturn : .alertFirstButtonReturn
            }
            let stale = try await toggle(literal, .unstaged)
            let revision = store.fileRevision
            let cancelled = try await store.applyGit(stale)
            check(!exists(".git/index") && !exists(".git/index.lock") && prompts == 1)
            check(cancelled == .cancelled && store.fileRevision == revision && !store.busy && !store.gitBusy)
            consent = true
            try write(literal, "equal\n")
            try await reject("changed") { _ = try await store.applyGit(stale) }
            check(!exists(".git/index"))
            let stage = try await toggle(literal, .unstaged)
            guard case .toggle(let expected) = stage.action else { preconditionFailure("Expected file") }
            let priorStage = store.fileRevision
            let staged = try await store.applyGit(stage)
            check(staged == .toggled(expected.id) && store.fileRevision == priorStage + 1)
            check(try await git("diff", "--cached", "--name-only", "-z") == literal + "\0")
            let beforeCancel = try read(".git/index")
            consent = false
            check(try await store.applyGit(toggle(literal, .staged)) == .cancelled)
            check(try read(".git/index") == beforeCancel && !exists(".git/index.lock") && store.fileRevision == priorStage + 1)
            consent = true
            _ = try await store.applyGit(toggle(literal, .staged))
            check(try await git("ls-files") == "" && read(literal) == Data("equal\n".utf8))
            _ = try await store.applyGit(toggle(literal, .unstaged))
            try await reject("commit message") { _ = try await commit("\n ") }
            let locked = try await commit("Locked")
            try write(".git/index.lock", "owned elsewhere")
            try await reject("locked") { _ = try await store.applyGit(locked) }
            check(try read(".git/index.lock") == Data("owned elsewhere".utf8))
            try fs.removeItem(at: url(".git/index.lock"))
        }

        func verifyInitialCommit() async throws -> String {
            let message = "First local commit 🧇\n\nKeep $HOME and $(touch unexpected) literal."
            var initial = try await commit(message)
            try await reject("Git needs your name") { _ = try await store.applyGit(initial) }
            initial.identity = GitIdentity(name: "Test", email: "test\n@example.org")
            try await reject("valid name") { _ = try await store.applyGit(initial) }
            initial.identity = GitIdentity(name: "Waffle Test", email: "test@example.org")
            guard case .committed(let oid) = try await store.applyGit(initial) else { preconditionFailure("Expected commit") }
            check(try await git("log", "-1", "--format=%an %ae %cn %ce") == "Waffle Test test@example.org Waffle Test test@example.org\n")
            check(try await GitProcess(root: repo.path).run(["config", "--local", "--get", "user.email"], allowAbsent: true).isEmpty)
            try await git("config", "user.name", "Test")
            try await git("config", "user.email", "fixture@example.org")
            check(try await git("rev-parse", "HEAD") == oid + "\n")
            check(try await git("log", "-1", "--format=%B").trimmingCharacters(in: .whitespacesAndNewlines) == message)
            check(!exists("unexpected") && exists(other))
            return oid
        }

        func verifyStaleReviews() async throws {
            try write(literal, "stage me\n")
            _ = try await store.applyGit(toggle(literal, .unstaged))
            try write(literal, "disk only\n")
            let index = try await review(literal, "staged")
            let disk = try await review(literal, "unstaged")
            check(index.patch.contains("-equal\n+stage me") && !index.patch.contains("disk only"))
            check(disk.patch.contains("-stage me\n+disk only"))
            check(disk.changes(split: true).filter { $0.path == literal }.count == 2)
            // Even if the file list, statuses, HEAD and branch are identical,
            // another client can have staged a different version of this file.
            store.commitMessage = "Same names"
            let sameNames = try await commit(store.commitMessage)
            store.otherGitDrafts = { $0 == repo.path }
            try await reject("draft") { _ = try await store.applyGit(sameNames) }
            store.otherGitDrafts = nil
            check(store.commitMessage == "Same names")
            try write(literal, "also staged\n")
            try await git("--literal-pathspecs", "add", "--", literal)
            try write(literal, "disk only\n")
            try await reject("changed") { _ = try await store.applyGit(sameNames) }
            check(try await git("show", ":" + literal) == "also staged\n")
            try write(literal, "stage me\n")
            try await git("--literal-pathspecs", "add", "--", literal)
            try write(literal, "disk only\n")

            let changed = try await commit("Old snapshot")
            try await git("--literal-pathspecs", "add", "--", other)
            let updatedIndex = try read(".git/index")
            try await reject("changed") { _ = try await store.applyGit(changed) }
            check(try read(".git/index") == updatedIndex)
            _ = try await store.applyGit(toggle(other, .staged))
            check(try await git("show", ":" + literal) == "stage me\n")

            let previous = try await commit("Check branch")
            try await git("branch", "-m", "other")
            try await reject("changed") { _ = try await store.applyGit(previous) }
        }

        func verifyCommitHooks() async throws {
            try fs.createDirectory(at: hooks, withIntermediateDirectories: false)
            try await git("config", "core.hooksPath", hooks.path)
            let hook = hooks.appendingPathComponent("pre-commit")
            try Data("""
            #!/bin/sh
            /usr/bin/git add -- '-another file'
            printf '%s|%s|%s' "$GIT_ALLOW_PROTOCOL" "$GIT_NO_LAZY_FETCH" "$GIT_NO_REPLACE_OBJECTS" > hook-policy
            echo 'private fixture hook output' >&2
            exit 1

            """.utf8).write(to: hook)
            try fs.setAttributes([.posixPermissions: 0o700], ofItemAtPath: hook.path)
            let beforeHook = try read(".git/index")
            try await reject("signing settings") { _ = try await store.applyGit(commit("Failed")) }
            check(try read("hook-policy") == Data("|1|1".utf8))
            try fs.removeItem(at: url("hook-policy"))
            check(try read(".git/index") == beforeHook && !exists(".git/index.lock"))
            try fs.removeItem(at: hook)
            check(store.commitMessage == "Same names")
            store.commitMessage = "Commit only staged contents"
            _ = try await store.applyGit(commit(store.commitMessage))
            check(store.commitMessage.isEmpty)
            check(try await git("show", "HEAD:" + literal) == "stage me\n")
            check(try read(literal) == Data("disk only\n".utf8))
            check(try await git("diff", "--cached", "--name-only").isEmpty)
            check(try await git("ls-tree", "--name-only", "-z", "HEAD") == literal + "\0")
        }

        func verifyWorktreeChanges(initialCommit oid: String) async throws {
            try fs.removeItem(at: url(literal))
            _ = try await store.applyGit(toggle(literal, .unstaged))
            check(try await review(literal, "staged").patch.contains("-stage me"))
            try write(literal, "replacement\n")
            let replacement = try await review()
            check(replacement.changes(split: true).filter { $0.path == literal }.count == 2)
            _ = try await store.applyGit(toggle(literal, .staged))
            check(try read(literal) == Data("replacement\n".utf8))
            try write(".git/MERGE_HEAD", oid + "\n")
            try await reject("current Git operation") { _ = try await toggle(other, .unstaged) }
            try fs.removeItem(at: url(".git/MERGE_HEAD"))
            try fs.createSymbolicLink(atPath: url("outside").path, withDestinationPath: parent.path)
            let link = try await review("outside", "unstaged")
            check(!link.changes(split: true).contains(where: { $0.path == "outside" && $0.canToggle }))

            let old = try await toggle(other, .unstaged)
            let linked = parent.appendingPathComponent("Linked worktree")
            try await git("worktree", "add", "-q", "-b", "feature/linked", linked.path)
            store.commitMessage = "Original checkout"
            repo = linked
            try await useRepository()
            check(store.commitMessage.isEmpty)
            try await reject("no longer available") { _ = try await store.applyGit(old) }
            try write("new.txt", "linked\n")
            _ = try await store.applyGit(toggle("new.txt", .unstaged))
            _ = try await store.applyGit(commit("Linked commit"))
            check(try await git("show", "HEAD:new.txt") == "linked\n")
            check(try await git("branch", "--show-current") == "feature/linked\n")
            check(try await git("rev-list", "--count", "other") == "2\n")
            check(try await review().files.isEmpty)
        }

        func verifyDetachedCommit() async throws {
            try await git("switch", "--detach", "--quiet")
            let path = "résumé 🧇.md"
            try write(path, "test-only\n")
            let detached = try await review()
            check(detached.repository?.branch == "" && detached.repository?.head.isEmpty == false)
            // The filesystem may return a decomposed spelling. Git identifies
            // tree entries by the exact path bytes in the reviewed change.
            let detachedStage = try await toggle(path, .unstaged)
            guard case .toggle(let selected) = detachedStage.action else { preconditionFailure("Expected file") }
            _ = try await store.applyGit(detachedStage)
            _ = try await store.applyGit(commit("Detached commit"))
            check(try await git("show", "HEAD:" + selected.path) == "test-only\n")
            check(try await git("ls-tree", "--name-only", "-z", "HEAD", "--", selected.path).utf8.elementsEqual((selected.path + "\0").utf8))
            check(try await git("branch", "--show-current").isEmpty)
            check(try await git("rev-list", "--count", "feature/linked") == "3\n")
        }

        func verifyCommitCancellation() async throws {
            // The same cancellation can happen on either side of Git's ref
            // update. Neither path may replay a commit or publish an unknown index.
            try write("cancel.txt", "one commit\n")
            _ = try await store.applyGit(toggle("cancel.txt", .unstaged))
            for stage in ["pre-commit", "post-commit"] {
                let script = hooks.appendingPathComponent(stage)
                // Simulate a helper holding its own candidate-index lock when
                // the group is interrupted. No candidate files should escape.
                try Data("#!/bin/sh\ntrap '' TERM\ntouch \"$GIT_INDEX_FILE.lock\"\necho $$ > hook-running\nexec /bin/sleep 15\n".utf8).write(to: script)
                try fs.setAttributes([.posixPermissions: 0o700], ofItemAtPath: script.path)
                store.commitMessage = "Interrupted \(stage)"
                let request = try await commit(store.commitMessage)
                let index = URL(fileURLWithPath: request.snapshot.gitDir).appendingPathComponent("index")
                let lock = index.path + ".lock"
                let initial = try Data(contentsOf: index)
                let operation = Task { try await store.applyGit(request) }
                let deadline = ContinuousClock.now + .seconds(10)
                while !exists("hook-running") {
                    guard ContinuousClock.now < deadline else { operation.cancel(); preconditionFailure("Hook did not start") }
                    try await Task.sleep(for: .milliseconds(10))
                }
                check(fs.fileExists(atPath: lock) && store.gitBusy)
                operation.cancel()
                do {
                    _ = try await operation.value
                    preconditionFailure("Interrupted Git command reported success")
                } catch {
                    let expected = stage == "pre-commit" ? "cancelled" : "HEAD changed"
                    precondition(error.localizedDescription.contains(expected), "Wrong recovery for \(stage): \(error.localizedDescription)")
                }
                check(store.commitMessage == "Interrupted \(stage)")
                check(!store.gitBusy && !store.busy && !fs.fileExists(atPath: lock) && !fs.fileExists(atPath: lock + ".lock"))
                check(try !fs.contentsOfDirectory(atPath: request.snapshot.gitDir).contains(where: { $0.hasPrefix("bw-index-") }))
                check(try Data(contentsOf: index) == initial)
                check(try await git("rev-list", "--count", request.snapshot.head + "..HEAD") == (stage == "pre-commit" ? "0\n" : "1\n"))
                try fs.removeItem(at: script)
                try fs.removeItem(at: url("hook-running"))
            }
        }
    }
}


extension NativeIntegration {
    static func verifyPatch() {
        let raw = """
        diff --git a/src/file b/src/file
        --- a/src/file
        +++ b/src/file
        @@ -9,3 +10,4 @@ heading
         context
        ---literal
        +++literal
        +added
         tail
        @@ -20 +22,0 @@
        -gone
        \\ No newline at end of file
        """
        guard let patch = GitPatch(raw) else { preconditionFailure("Expected a complete patch") }
        precondition(patch.hunks.count == 2 && patch.hunks[0].rows.count == 5)
        let rows = patch.hunks[0].rows
        precondition(rows.map(\.old) == [9, 10, nil, nil, 11])
        precondition(rows.map(\.new) == [10, nil, 11, 12, 13])
        precondition(rows.map(\.source) == ["context", "--literal", "++literal", "added", "tail"])
        precondition(patch.hunks[1].rows.count == 1 && patch.hunks[1].rows[0].old == 20)
        precondition(patch.hunks[1].rows[0].new == nil && patch.hunks[1].rows[0].missingNewline)
        let changed = GitPatch("@@ -1 +1 @@\n-title: hello\n+title: world")!.hunks[0].rows
        precondition(changed.count == 2 && changed[1].source[changed[1].emphasis!] == "world")
        precondition(GitPatch("old mode 100644\nnew mode 100755") == nil)
        precondition(GitPatch("Binary files a/src/file and b/src/file differ") == nil)
        precondition(GitPatch("@@ -1 +1 @@\n-removed") == nil)
        precondition(GitPatch("@@ -1 +1 @@\n-removed\n+added\n+extra") == nil)
        precondition(GitPatch("@@ -0,0 +1 @@\n+added", incomplete: true) == nil)
        let long = String(repeating: "a", count: 65536)
        let addition = GitPatch("@@ -0,0 +1 @@\n+" + long)
        precondition(addition?.hunks.first?.rows.first?.source == long)
    }
}
