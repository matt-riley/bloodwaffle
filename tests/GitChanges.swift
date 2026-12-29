import Foundation
import AppKit

extension NativeIntegration {
    static func verifyAgentCommit(store: WorkspaceStore, project: String) async throws {
        let id = store.selection
        let git = GitProcess(root: project)
        try git.run(["config", "user.name", "Test"])
        try git.run(["config", "user.email", "fixture@example.org"])
        try git.run(["config", "commit.gpgSign", "false"])
        let changes = try await store.api.changes(id: id, path: "note.txt", folder: project, kind: "unstaged")
        precondition(changes.patch.contains("+Approved\n+Second"))
        let row = changes.changes(split: true).first { $0.path == "note.txt" && $0.scope == .unstaged }!
        let stage = try GitRequest(project: id, folder: project, review: changes, action: .toggle(row))
        let prior = store.stagingPrompt
        defer { store.stagingPrompt = prior }
        store.stagingPrompt = { _ in .alertSecondButtonReturn }
        _ = try await store.applyGit(stage)
        let index = try await store.api.changes(id: id, path: "note.txt", folder: project, kind: "staged")
        precondition(index.patch.contains("-Old line\n+Approved\n+Second"))
        let commit = try GitRequest(project: id, folder: project, review: index, action: .commit("Apply approved agent edit"))
        guard case .committed(let oid) = try await store.applyGit(commit) else { preconditionFailure("Expected commit") }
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
        func git(_ args: String...) throws -> String {
            let git = GitProcess(root: repo.path)
            return String(decoding: try git.run(args), as: UTF8.self)
        }
        try git("init", "-q", "--initial-branch=main")
        try git("config", "user.useConfigOnly", "true")
        try git("config", "commit.gpgSign", "false")
        try git("config", "index.skipHash", "true")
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

        // A worker returns a ticket, then pages the diff by UTF-8 byte offset.
        // Reviewing a file must include its tail before it can be staged.
        let long = String(repeating: "line 🧇\n", count: 16000) + "last line\n"
        try write("long.txt", long)
        let paged = try await review("long.txt", "unstaged")
        check(paged.patch.utf8.count > 131072 && paged.patch.hasSuffix("+last line\n"))
        check(paged.patch.components(separatedBy: "+line 🧇\n").count == 16001)
        try fs.removeItem(at: url("long.txt"))

        let literal = ":(glob)* [new].txt"
        let other = "-another file"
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
        check(try git("diff", "--cached", "--name-only", "-z") == literal + "\0")
        let beforeCancel = try read(".git/index")
        consent = false
        check(try await store.applyGit(toggle(literal, .staged)) == .cancelled)
        check(try read(".git/index") == beforeCancel && !exists(".git/index.lock") && store.fileRevision == priorStage + 1)
        consent = true
        _ = try await store.applyGit(toggle(literal, .staged))
        check(try git("ls-files") == "" && read(literal) == Data("equal\n".utf8))
        _ = try await store.applyGit(toggle(literal, .unstaged))
        try await reject("commit message") { _ = try await commit("\n ") }
        let locked = try await commit("Locked")
        try write(".git/index.lock", "owned elsewhere")
        try await reject("locked") { _ = try await store.applyGit(locked) }
        check(try read(".git/index.lock") == Data("owned elsewhere".utf8))
        try fs.removeItem(at: url(".git/index.lock"))
        let message = "First local commit 🧇\n\nKeep $HOME and $(touch unexpected) literal."
        var initial = try await commit(message)
        try await reject("Git needs your name") { _ = try await store.applyGit(initial) }
        initial.identity = GitIdentity(name: "Test", email: "test\n@example.org")
        try await reject("valid name") { _ = try await store.applyGit(initial) }
        initial.identity = GitIdentity(name: "Waffle Test", email: "test@example.org")
        guard case .committed(let oid) = try await store.applyGit(initial) else { preconditionFailure("Expected commit") }
        check(try git("log", "-1", "--format=%an %ae %cn %ce") == "Waffle Test test@example.org Waffle Test test@example.org\n")
        check(try GitProcess(root: repo.path).run(["config", "--local", "--get", "user.email"], allowAbsent: true).isEmpty)
        try git("config", "user.name", "Test")
        try git("config", "user.email", "fixture@example.org")
        check(try git("rev-parse", "HEAD") == oid + "\n")
        check(try git("log", "-1", "--format=%B").trimmingCharacters(in: .whitespacesAndNewlines) == message)
        check(!exists("unexpected") && exists(other))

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
        let sameNames = try await commit("Same names")
        try write(literal, "also staged\n")
        try git("--literal-pathspecs", "add", "--", literal)
        try write(literal, "disk only\n")
        try await reject("changed") { _ = try await store.applyGit(sameNames) }
        check(try git("show", ":" + literal) == "also staged\n")
        try write(literal, "stage me\n")
        try git("--literal-pathspecs", "add", "--", literal)
        try write(literal, "disk only\n")

        let changed = try await commit("Old snapshot")
        try git("--literal-pathspecs", "add", "--", other)
        let updatedIndex = try read(".git/index")
        try await reject("changed") { _ = try await store.applyGit(changed) }
        check(try read(".git/index") == updatedIndex)
        _ = try await store.applyGit(toggle(other, .staged))
        check(try git("show", ":" + literal) == "stage me\n")

        let previous = try await commit("Check branch")
        try git("branch", "-m", "other")
        try await reject("changed") { _ = try await store.applyGit(previous) }
        let hooks = parent.appendingPathComponent("hooks")
        try fs.createDirectory(at: hooks, withIntermediateDirectories: false)
        try git("config", "core.hooksPath", hooks.path)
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
        _ = try await store.applyGit(commit("Commit only staged contents"))
        check(try git("show", "HEAD:" + literal) == "stage me\n")
        check(try read(literal) == Data("disk only\n".utf8) && git("diff", "--cached", "--name-only").isEmpty)
        check(try git("ls-tree", "--name-only", "-z", "HEAD") == literal + "\0")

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
        try git("worktree", "add", "-q", "-b", "feature/linked", linked.path)
        repo = linked
        try await useRepository()
        try await reject("no longer available") { _ = try await store.applyGit(old) }
        try write("new.txt", "linked\n")
        _ = try await store.applyGit(toggle("new.txt", .unstaged))
        _ = try await store.applyGit(commit("Linked commit"))
        check(try git("show", "HEAD:new.txt") == "linked\n" && git("branch", "--show-current") == "feature/linked\n")
        check(try git("rev-list", "--count", "other") == "2\n")
        check(try await review().files.isEmpty)
        try git("switch", "--detach", "--quiet")
        let path = "résumé 🧇.md"
        try write(path, "test-only\n")
        let detached = try await review()
        check(detached.repository?.branch == "" && detached.repository?.head.isEmpty == false)
        _ = try await store.applyGit(toggle(path, .unstaged))
        _ = try await store.applyGit(commit("Detached commit"))
        check(try git("show", "HEAD:" + path) == "test-only\n" && git("branch", "--show-current").isEmpty)
        check(try git("rev-list", "--count", "feature/linked") == "3\n")
    }
}
