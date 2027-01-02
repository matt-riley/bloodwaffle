import Foundation
import AppKit
import WaffleCore

@main @MainActor
struct NativeIntegration {
    static func main() async throws {
        let scenario = CommandLine.arguments.dropFirst().first
        if scenario == "--request-contract" {
            try encodeRequests()
            return
        }
        if scenario == "--handoff-request" {
            guard let raw = readLine(), let id = UInt64(readLine() ?? "") else { exit(1) }
            try await requestFromSecondDevice(WorkspaceLink(raw), id: id)
            return
        }
        if scenario == "--connections", let link = readLine() {
            try await verifyConnections(link)
            return
        }
        let key = String(repeating: "a", count: 64)
        precondition(WorkspaceAPI(link: "http://127.0.0.1:8798@other.invalid/#owner=\(key)") == nil)
        precondition(WorkspaceAPI(link: "http://127.0.0.1:8798/#owner=short") == nil)
        guard let link = readLine(), let api = WorkspaceAPI(link: link) else { exit(1) }
        try await api.signIn()
        if scenario == "--repeat-checks", let project = readLine() {
            try await verifyRepeatChecks(api: api, project: project)
            return
        }
        if scenario == "--jev", let project = readLine(), let batch = readLine() {
            try await verifyJev(api: api, project: project, batch: batch)
            return
        }
        if let scenario, ["--suggestions", "--git-changes", "--git-sync"].contains(scenario) {
            guard let folder = readLine() else { exit(1) }
            switch scenario {
            case "--suggestions":
                try await verifySuggestions(api: api, project: folder)
                try await verifyWorkflows(api: api, project: folder)
            case "--git-changes":
                _ = NSApplication.shared
                try await verifyGitChanges(api: api, project: folder)
            case "--git-sync":
                _ = NSApplication.shared
                try await verifyGitSync(api: api, project: folder)
            default:
                exit(1)
            }
            return
        }
        let store = WorkspaceStore(api: api)
        defer { store.close() }
        try await NativeIntegration(store: store).run(scenario)
    }

    private let store: WorkspaceStore
    private var api: WorkspaceAPI { store.api }

    private func wait(_ label: String, until condition: () -> Bool) async throws {
        for _ in 0..<800 {
            if condition() { return }
            if store.error != nil || store.offline != nil { break }
            try await Task.sleep(for: .milliseconds(15))
        }
        throw ClientError.rejected("Failed: \(label). \(store.error ?? store.offline ?? "Timeout")")
    }

    private func run(_ scenario: String?) async throws {
        store.refresh()
        try await wait("blank workspace") { store.detail?.models.isEmpty == true }
        guard let server = readLine(), let space = store.detail?.current,
              let project = store.detail?.folder else { exit(1) }
        precondition(store.canSearchProject)

        let runUnit = scenario == nil || scenario == "--unit-and-editor"
        let runFiles = scenario == nil || scenario == "--files-and-watching"
        let runAgent = scenario == nil || scenario == "--agent-and-turns"
        let runRoutes = scenario == nil || scenario == "--routes-and-projection"
        precondition(runUnit || runFiles || runAgent || runRoutes, "Unknown scenario: \(scenario ?? "")")

        // Swift compiles these scenarios much faster as separate async functions.
        if runUnit || runFiles {
            // Recovery needs the draft from before the edit and the token from after it.
            let path = "Samples/edit.swift"
            let source = try await api.files(id: space.id, path: path)
            guard let code = ProjectDraft(id: space.id, folder: project, path: path, file: source) else { exit(1) }
            let nextToken: String
            if runUnit {
                nextToken = try await verifyUnitAndEditor(space: space, code: code)
            } else {
                nextToken = try await store.saveFile(code, text: code.text.replacingOccurrences(of: "42", with: "43"))
            }
            if runFiles {
                try await verifyFilesAndWatching(space: space, code: code, nextToken: nextToken)
            }
        }
        if runAgent {
            try await verifyAgentAndTurns(space: space, project: project, server: server)
        }
        if runRoutes {
            try await verifyRoutesAndProjection(project: project)
        }
    }

    private func verifyUnitAndEditor(space: Place, code: ProjectDraft) async throws -> String {
        // Production backoff and poll defaults must remain unchanged.
        precondition(WorkspaceStore.defaultOfflineRetrySeconds == 3)
        precondition(WorkspaceStore.defaultOfflineHiddenFloorSeconds == 6)
        precondition(WorkspaceStore.defaultOfflineMaxRetrySeconds == 15)
        precondition(store.offlineBackoffOverride == nil)
        precondition(store.watcherRetryDelay == nil)
        precondition(ProjectFileWatcher.defaultRetryDelay == .seconds(3))
        precondition(ProjectFileWatcher.defaultDebounceDelay == .milliseconds(150))
        let largeSnapshot = try await api.read(id: space.id, frame: "large-response", revision: 0, instance: "")
        precondition(largeSnapshot?.0.text.utf8.count == 9 * 1024 * 1024)
        let prior = try await api.read(id: space.id, frame: "old-server", revision: 0, instance: "")
        precondition(prior?.0.supportsProjectSearch == false)
        precondition(prior?.0.storageWarning == nil)
        let pending = try await api.read(id: space.id, frame: "pending-sync", revision: 0, instance: "")
        precondition(pending?.0.storageWarning?.contains("Waiting for disk sync") == true)
        let current = try await api.read(id: space.id, frame: "current", revision: 0, instance: "old-instance")
        precondition(current?.0.supportsProjectSearch == true && current?.1 != prior?.1)
        // The editor suite can finish before the next background poll. Exercise
        // cursor reuse directly against the same space and server instance.
        guard let (snapshot, instance) = current else { preconditionFailure("Missing current workspace") }
        let incremental = try await api.read(id: space.id, frame: "current", revision: 0,
                                             instance: instance, previous: snapshot)
        precondition(incremental?.0.append == true && incremental?.0.cursor == snapshot.cursor)
        let root = try await api.files(id: space.id, path: "")
        precondition(root.directory && root.ordered.first?.directory == true)
        precondition(root.truncated == false)
        precondition(root.files.contains { $0.directory && $0.name == "Samples" })
        let nested = try await api.files(id: space.id, path: "Samples")
        precondition(nested.files.count == 5)
        let text = try await api.files(id: space.id, path: "Samples/résumé.txt")
        precondition(!text.directory && text.text == "A λ and a waffle 🧇\n")
        let empty = try await api.files(id: space.id, path: "Samples/empty")
        precondition(empty.text.isEmpty && empty.preview.isEmpty && !empty.directory)
        let binary = try await api.files(id: space.id, path: "Samples/binary")
        precondition(binary.preview == "Binary file")
        precondition(binary.root?.isEmpty == false && binary.root == root.root)
        let bytes = try await api.download(id: space.id, path: "Samples/binary", root: binary.root)
        precondition(bytes == Data([0, 1, 2]))
        let large = try await api.files(id: space.id, path: "Samples/large")
        precondition(large.preview.contains("512 KiB") && large.text.isEmpty)
        do {
            _ = try await api.files(id: space.id, path: "../data/site.json")
            preconditionFailure("Project traversal must fail")
        } catch ClientError.rejected {}

        _ = NSApplication.shared
        await Self.verifyVimOperators()
        try await Self.verifyEditorNavigation()
        try Self.verifyActivity()
        try Self.verifyDelivery()
        Self.verifyRichMarkdown()
        Self.verifyReadingStyle()
        Self.verifyWaffleMark()
        let project = code.folder
        let sourcePath = code.path
        guard let syntax = SourceSyntax(path: sourcePath) else { exit(1) }
        precondition(code.crlf && !code.text.contains("\r\n"))
        precondition(ProjectDraft(id: space.id, folder: project, path: "Samples/binary", file: binary) == nil)
        precondition(ProjectDraft(id: space.id, folder: project, path: "Samples/large", file: large) == nil)
        let index = try await api.searchProject(id: space.id, folder: project, query: ProjectQuery(mode: .files))
        let quick = QuickFile("smpledtsw:2:5")
        precondition(quick.ranked(index.files).first == sourcePath && quick.line == 2 && quick.column == 5)
        precondition(QuickFile("edit.swift").ranked(["edit.swift.bak", sourcePath]).first == sourcePath)
        precondition(QuickFile("Sources/a:b.swift:9").query == "sources/a:b.swift")
        let search = ProjectQuery(mode: .text, text: "café", caseSensitive: true)
        let result = try await api.searchProject(id: space.id, folder: project, query: search)
        guard let hit = result.hits.first(where: { $0.path == sourcePath }),
              let match = SourceJump.match(hit, in: code.text),
              let line = SourceJump.position(line: 2, column: 5, in: code.text) else { exit(1) }
        precondition((code.text as NSString).substring(with: match.range) == "café")
        precondition((code.text as NSString).substring(from: line.range.location) == "count = 42\n")
        precondition(SourceJump.position(line: 4, in: code.text) == nil)
        precondition(SourceJump.position(line: 0, in: code.text) == nil)
        precondition(SourceJump.position(line: 1, column: 9, in: "🧇") == nil)
        precondition(SourceJump.position(line: 2, column: 3, in: "abc\r\n🧇é")?.range.location == 8)
        precondition(SourceJump.position(line: 1, in: "")?.range.location == 0)
        precondition(SourceJump.label(offset: 8, in: "abc\r\n🧇é") == "Ln 2, Col 3")
        precondition(SourceJump.label(offset: line.range.location, in: code.text) == "Ln 2, Col 5")
        let spans = syntax.spans(code.text)
        func tokens(_ style: SourceSyntax.Style) -> [String] {
            spans.filter { $0.style == style }.map { (code.text as NSString).substring(with: $0.range) }
        }
        precondition(tokens(.keyword) == ["let", "let"] && tokens(.number) == ["42"])
        precondition(tokens(.comment) == ["// café"] && tokens(.string) == ["\"🧇\""])
        precondition(SourceSyntax(path: "README.txt") == nil)
        let sourceView = WorkspaceTextView(frame: NSRect(x: 0, y: 0, width: 540, height: 260))
        sourceView.isRichText = false
        sourceView.string = code.text
        sourceView.syntax = syntax
        sourceView.setVim(true, focus: false)
        sourceView.highlight()
        try await wait("temporary keyword coloring") {
            sourceView.layoutManager?.temporaryAttribute(.foregroundColor, atCharacterIndex: 0, effectiveRange: nil) != nil
        }
        sourceView.navigate(to: match)
        try await wait("selected UTF-16 match") { sourceView.selectedRange() == match.range }
        sourceView.navigate(to: line)
        try await wait("jump to line and column") { sourceView.selectedRange() == line.range }
        for key in "G$ciw" { sourceView.handle(String(key)) }
        sourceView.insertText("43", replacementRange: sourceView.selectedRange())
        sourceView.handle("esc")
        precondition(sourceView.string == code.text.replacingOccurrences(of: "42", with: "43"))
        let nextToken = try await store.saveFile(code, text: sourceView.string)
        do {
            _ = try await api.files(id: space.id, path: sourcePath, folder: project, token: hit.token)
            preconditionFailure("Outdated match was opened")
        } catch ClientError.rejected {}
        let persistedFile = try await api.files(id: space.id, path: sourcePath)
        precondition(persistedFile.editToken == nextToken && persistedFile.text == code.encoded(sourceView.string))
        do {
            _ = try await store.saveFile(code, text: "Discarded")
            preconditionFailure("Stale file write succeeded")
        } catch ClientError.fileChanged {}

        do {
            // Open files keep independent AppKit buffers, undo stacks and selections.
            guard let notes = ProjectDraft(id: space.id, folder: project, path: "Samples/résumé.txt", file: text),
                  let blank = ProjectDraft(id: space.id, folder: project, path: "Samples/empty", file: empty)
            else { exit(1) }
            let tabs = EditorTabs(notes)
            let first = tabs.active
            first.surface.view.insertText("One ", replacementRange: NSRange(location: 0, length: 0))
            first.surface.view.breakUndoCoalescing()
            let selection = NSRange(location: 4, length: 1)
            first.surface.view.setSelectedRange(selection)
            tabs.toggleSplit()
            tabs.open(blank)
            let second = tabs.active
            precondition(tabs.left === first && tabs.right === second)
            second.surface.view.insertText("Two", replacementRange: NSRange(location: 0, length: 0))
            second.surface.view.breakUndoCoalescing()
            tabs.open(notes)
            precondition(tabs.tabs.count == 2 && tabs.active === first && first.text == "One " + notes.text)
            precondition(first.dirty && second.dirty && second.text == "Two")
            tabs.travel(backwards: true)
            precondition(tabs.active === second && tabs.canGoForward)
            tabs.travel(backwards: false)
            precondition(tabs.active === first && first.pendingJump?.range == selection)
            tabs.select(first, jump: SourceJump(range: NSRange(location: 0, length: 0)))
            tabs.travel(backwards: true)
            precondition(first.pendingJump?.range == selection)
            tabs.cycle(1)
            precondition(!tabs.canGoForward && tabs.active === second)
            precondition(second.surface.view.undoManager?.canUndo == true, "No undo recorded")
            second.surface.view.undo(nil)
            precondition(!second.dirty && first.dirty, "Undo returned \(second.surface.view.string) / \(second.text)")
            second.surface.view.redo(nil)
            precondition(second.text == "Two")
            tabs.toggleSplit()
            precondition(!tabs.split && tabs.left === second && tabs.right == nil)
            tabs.openBeside(first)
            precondition(tabs.left === second && tabs.right === first)
            tabs.focusOther()
            precondition(tabs.active === second)
            tabs.focusOther()
            precondition(tabs.active === first)
            await tabs.save(store, all: false)
            precondition(!first.dirty && second.dirty)
            // The earlier edit changed this token on disk. Save All must focus the
            // conflict, preserve its draft and leave already saved tabs intact.
            tabs.open(code)
            let stale = tabs.active
            stale.surface.view.insertText("// local\n", replacementRange: NSRange(location: 0, length: 0))
            tabs.select(second)
            await tabs.save(store, all: true)
            precondition(!second.dirty && tabs.active === stale && stale.latest?.token == nextToken)
            precondition(stale.dirty && stale.text.hasPrefix("// local"))
            let savedNotes = try await api.files(id: space.id, path: notes.path)
            let savedBlank = try await api.files(id: space.id, path: blank.path)
            precondition(savedNotes.text == "One " + notes.text && savedBlank.text == "Two")
            precondition(SourceJump.sameLine(2, in: "longer\nb", and: "a\nb"))
            precondition(!SourceJump.sameLine(2, in: "longer\nc", and: "a\nb"))
            try await Self.verifyWorkspaceRestoration(api: api, code: code, nextToken: nextToken, notes: notes,
                                                      blank: blank, match: match, line: line)
            tabs.remove(stale)
            precondition(tabs.split && tabs.left !== tabs.right && tabs.active !== stale)
            tabs.remove(first)
            precondition(tabs.left === second && tabs.active === second && !tabs.split)
            while tabs.canGoBack {
                tabs.travel(backwards: true)
                precondition(tabs.active === second)
            }
        }
        return nextToken
    }

    private func verifyFilesAndWatching(space: Place, code: ProjectDraft, nextToken: String) async throws {
        _ = NSApplication.shared
        Self.verifyMergeRules()
        try await Self.verifyTreeWatching()
        try await Self.verifyWatching(api: api, code: code)
        try await Self.verifyDraftRecovery(api: api, code: code, nextToken: nextToken)
        store.openTerminal()
        guard let shell = store.terminal else { exit(1) }
        var buffer = Data()
        shell.output = { buffer.append($0) }
        func output() -> String { String(decoding: buffer, as: UTF8.self) }
        shell.resize(columns: 95, rows: 32)
        shell.start()
        shell.send("echo once >> terminal-proof; pwd; stty size; printf 'value=%s\\n' ")
        shell.send("$((9+2)); cat Samples/résumé.txt\r")
        try await wait("terminal input, size and UTF-8 output") {
            output().contains("value=11") && output().contains("32 95") && output().contains("A λ and a waffle 🧇")
        }
        precondition(output().contains(shell.folder) && shell.connected && shell.status == "Connected")
        precondition(shell.dockHeight(in: 700) == 220)
        shell.preferredHeight = 100
        precondition(shell.dockHeight(in: 600) == 140)
        shell.preferredHeight = 300
        precondition(shell.dockHeight(in: 400) < 200 && shell.dockHeight(in: 750) == 300)
        precondition(shell.dockHeight(in: 520) + 1 <= 520 - 344)
        shell.maximised = true
        store.openTerminal()
        precondition(store.terminal === shell && shell.dockHeight(in: 750) == 750)
        precondition(shell.dockHeight(in: 520) == 520)
        shell.confirmEnd = true
        shell.confirmEnd = false
        precondition(store.terminal === shell && !shell.ended)
        shell.send("stty -icanon min 1 -echo; printf 'escape=%s\\n' ready; dd bs=1 count=1 of=terminal-escape 2>/dev/null; stty sane\r")
        try await wait("raw input") { output().contains("escape=ready") }
        shell.send("\u{1b}")
        let escape = URL(fileURLWithPath: shell.folder).appendingPathComponent("terminal-escape")
        try await wait("Escape delivered as a byte") { (try? Data(contentsOf: escape)) == Data([27]) }
        shell.maximised = false
        shell.send("printf 'idle=%s\\n' foreground\r")
        try await wait("foreground marker") { output().contains("idle=foreground") }
        try await Task.sleep(for: .milliseconds(1800))
        shell.send("printf 'idle=%s\\n' hidden; sleep 2; head -c 131072 /dev/zero | tr '\\0' x; printf 'busy=%s\\n' drained\r")
        try await wait("background marker") { output().contains("idle=hidden") }
        store.setVisible(false)
        try await wait("drain background PTY") { output().contains("busy=drained") }
        let burst = buffer.split(whereSeparator: { $0 != 120 }).map(\.count).max()
        precondition(burst == 131072, "The whole background burst should arrive exactly once")
        store.setVisible(true)
        for n in 1...3 {
            shell.send("printf 'latency=%s\\n' \(n)\r")
            try await wait("foreground resume") { output().contains("latency=\(n)") }
        }
        shell.resize(columns: 84, rows: 21)
        shell.send("stty size; sleep 30\r")
        try await wait("resized PTY") { output().contains("21 84") }
        shell.send("\u{03}")
        shell.send("printf 'resumed=%s\\n' yes\r")
        try await wait("interrupt") { output().contains("resumed=yes") }
        shell.send("exit\r")
        try await wait("process exit") { shell.ended }
        precondition(shell.status == "Exited")
        precondition(shell.failure == nil && output().components(separatedBy: "value=11").count == 2)
        store.openTerminal()
        guard let replacement = store.terminal else { exit(1) }
        replacement.start()
        try await wait("restart") { replacement.connected }
        store.select(3)
        precondition(replacement.ended && store.terminal == nil)
        store.select(space.id)
        try await wait("workspace restored") { store.detail?.selected == space.id }
    }

    private func verifyAgentAndTurns(space: Place, project: String, server: String) async throws {
        precondition(store.draft?.audience == .team)
        precondition(store.detail?.conversationStart?.title == "New session in " + space.name)
        store.draft?.text = "Review this together"
        var provider = NewProvider(name: "localtest", baseURL: server, models: "test-model, alternate", reasoning: true)
        for invalid in ["http://remote.invalid/v1", "https://user@remote.invalid", "http://127.0.0.1:80@other.invalid"] {
            provider.baseURL = invalid
            precondition((try? provider.command(key: "")) == nil)
        }
        provider.baseURL = server
        do {
            try await store.configure(provider.command(key: "$MISSING_FIXTURE_VARIABLE"))
            preconditionFailure("Missing server variables must be rejected")
        } catch ClientError.rejected(let reason) {
            precondition(reason.contains("missing"))
        }
        try await store.configure(provider.command(key: "$BW_TEST_PROVIDER_KEY"))
        try await wait("model list") { store.detail?.models == ["localtest/test-model", "localtest/alternate"] }
        precondition(store.selection == space.id && store.draft?.text == "Review this together")
        precondition(store.draft?.audience == .team, "Connecting a provider must not redirect a team draft")
        store.discardComposer()
        precondition(store.draft?.audience == .agent)
        let cards = try await api.providers()
        precondition(cards.count == 1 && cards[0].credential && cards[0].models == ["test-model", "alternate"])
        try await store.configure(Command(op: "models"))
        var defaults = try await api.settings(for: space)
        precondition(!defaults.trusted && !defaults.folder.isEmpty)
        var draft = defaults
        draft.trusted = true
        precondition(!draft.canOfferRepeatApproval(saved: defaults))
        let trusted = draft
        precondition(draft.canOfferRepeatApproval(saved: trusted))
        draft.folder += "/other"
        precondition(!draft.canOfferRepeatApproval(saved: trusted))
        precondition(!defaults.canOfferRepeatApproval(saved: trusted))
        defaults.model = "localtest/alternate"
        defaults.thinking = "medium"
        defaults.instructions = "Native settings integration"
        try await store.configure(defaults.defaultsCommand(for: space))
        try await wait("saved defaults") { store.draft?.model == "localtest/alternate" }
        let persisted = try await api.settings(for: space)
        precondition(persisted == defaults)
        // After a successful save, a failed refresh must leave a clean, usable form.
        var savedLimits = persisted
        var fields = RunLimitFields(persisted.limits)
        fields.requests = "7"
        fields.minutes = "10"
        fields.tokens = "25000"
        let limitsCommand = try fields.command(for: space)
        savedLimits.commitRunLimits(limitsCommand.limits)
        precondition(RunLimitFields(savedLimits.limits) == fields)
        precondition(savedLimits.effectiveLimits == nil)
        defaults.coding.own = true
        defaults.coding.bash = false
        defaults.coding.confirm = true
        defaults.coding.maxLines = 500
        try await store.configure(defaults.toolsCommand(for: space))
        store.draft?.text = "First message"
        store.draft?.audience = .team
        await store.send()
        precondition(store.retryingSend && store.error == nil && store.draft?.text == "First message" && store.selection == space.id)
        let delivery = store.pendingSend!
        precondition(delivery.detail == "HTTP 504" && delivery.text == "First message")
        store.refresh()
        await store.send()
        await store.send(retryID: "different-request")
        precondition(store.pendingSend?.id == delivery.id)
        await store.send(retryID: delivery.id)
        try await wait("team session") { store.detail?.events.last?.text == "First message" }
        precondition(store.detail?.conversationStart == nil)
        guard let room = store.detail?.current else { exit(1) }
        let inherited = try await api.settings(for: room)
        precondition(!inherited.coding.own && !inherited.coding.bash && inherited.coding.confirm && inherited.coding.maxLines == 500)
        let session = store.selection
        precondition(session != 2)
        store.draft?.text = "Unsent"
        store.select(3)
        try await wait("document") { store.detail?.text.contains("Welcome") == true }
        store.select(2)
        store.select(session)
        try await wait("session history") { store.detail?.events.first?.kind == "message" }
        precondition(store.draft?.text == "Unsent")
        store.draft?.audience = .agent
        store.draft?.model = "localtest/test-model"
        store.draft?.text = "wait here"
        await store.send()
        precondition(store.retryingSend && store.error == nil && store.draft?.text == "wait here")
        try await wait("streaming") { store.detail?.live.partial == "Hello " }
        precondition(store.detail?.current?.running == true)
        let pending = store.pendingSend!
        store.draft?.text = "My next draft"
        _ = try await api.read(id: session, frame: "pause-partial", revision: 0, instance: "")
        store.refresh()
        try await Self.eventually("stream interrupted") { store.offline != nil }
        precondition(store.connectionDetail == "HTTP 503" && store.detail?.live.partial == "Hello ")
        precondition(store.draft?.text == "My next draft" && store.pendingSend?.id == pending.id)
        _ = try await api.read(id: session, frame: "resume-partial", revision: 0, instance: "")
        store.retryConnection()
        try await Self.eventually("resumed partial") { store.offline == nil && store.detail?.live.partial == "Hello " }
        precondition(store.pendingSend?.id == pending.id && pending.text == "wait here")
        await store.send(retryID: pending.id)
        precondition(store.error == nil && !store.retryingSend && store.draft?.text == "My next draft")
        store.discardComposer()
        await store.control(Command(op: "abort", id: session))
        try await wait("stop") { store.detail?.current?.running == false }
        store.select(2)
        try await wait("space") { store.detail?.current?.isSpace == true }
        store.draft?.audience = .agent
        store.draft?.text = "New prompt"
        await store.send()
        try await wait("new conversation") {
            store.detail?.events.last?.text == "Hello **from Bloodwaffle**."
        }
        precondition(store.selection != session && store.draft?.text == "")
        precondition(store.detail?.usage?.summary.contains("Estimated input · ") == true)
        precondition(store.detail?.usage?.summary.contains("Turn · 1 request · unknown input tokens · unknown output tokens") == true)
        try await verifyToolReview(project: project, session: session)

        await store.create(name: "Session by name", in: 2)
        try await wait("named session") { store.detail?.current?.name == "Session by name" }
        let destination = store.selection
        try await verifyPendingRequests(in: destination)
        try await verifyDocumentEditing(in: destination)
        try await verifyPlans(in: destination)

        try await Self.verifyModels(api: api, server: server)
        try await Self.verifyAttachments(api: api, project: project)
        try await Self.verifyTurns(api: api, project: project)
        try await Self.verifyRequests(api: api)
        try await store.configure(Command(op: "remove-provider", name: "localtest"))
        try await wait("provider removal") { store.snapshot?.models.isEmpty == true }
        let remaining = try await api.providers()
        precondition(remaining.isEmpty)
    }

    private func verifyToolReview(project: String, session: UInt64) async throws {
        let reviewID = store.selection
        let initial = try await api.changes(id: reviewID, path: "note.txt")
        precondition(initial.files.contains { $0.path == "note.txt" && $0.status == "MM" })
        guard let first = initial.history.first else { exit(1) }
        let committed = try await api.changes(id: reviewID, commit: first.oid, path: "note.txt")
        precondition(committed.patch.contains("+Old line"))
        precondition(ToolInput.parse("{\"truncated\":") == nil)
        let shellInput = ToolInput.parse(#"{"command":"echo test","timeout":3}"#)
        precondition(shellInput?.command == "echo test" && shellInput?.timeout == 3)
        let legacy = ToolInput.parse(#"{"oldText":"a","newText":"b\n"}"#)
        precondition(legacy?.editPatch == "@@ Replacement 1 @@\n-a\n\\ No newline at end of snippet\n+b\n")

        // Observe the same pending action from two independent windows.
        let other = WorkspaceStore(api: api)
        other.select(reviewID)
        store.draft?.text = "Review tools"
        await store.send()
        try await wait("edit approval") { store.detail?.pendingDecision != nil && other.detail?.pendingDecision != nil }
        guard let edit = store.detail?.pendingDecision, let arguments = ToolInput.parse(edit.message) else { exit(1) }
        precondition(arguments.path == "note.txt" && arguments.replacements.count == 2)
        precondition(arguments.editPatch.contains("-New line\n+Approved\n"))
        precondition(arguments.editPatch.contains("-Another\n+Second\n"))
        let before = try await api.changes(id: reviewID, path: "note.txt")
        precondition(before.patch == initial.patch)
        precondition((1...1800).contains(store.detail?.live.approvalSeconds ?? 0))
        store.select(2)
        await store.respond(in: reviewID, to: edit, allow: true)
        try await wait("tool review from another session") {
            store.detail?.selected == 2 && store.detail?.awaitingReview.contains {
                $0.id == reviewID && $0.needsToolReview && $0.pending == 0
            } == true
        }
        guard let waiting = store.detail?.awaitingReview.first(where: { $0.id == reviewID }) else { exit(1) }
        precondition(store.detail?.live.approvalSeconds == nil)
        store.openRequest(waiting)
        try await wait("still waiting after navigation") { store.detail?.pendingDecision == edit }
        // The actual approved tool call writes behind another window's open
        // buffer. The watcher must preserve its unsaved text for review.
        var livePatch = ""
        let tree = Task {
            await ProjectFileWatcher.observeTree(ProjectFileWatcher.TreeRoot(project)!) { watching in
                precondition(watching == .live)
                livePatch = (try? await api.changes(id: reviewID, path: "note.txt"))?.patch ?? ""
            }
        }
        defer { tree.cancel() }
        try await wait("live changes before approval") { !livePatch.isEmpty && livePatch == before.patch }
        let live = try await api.files(id: reviewID, path: "note.txt", folder: project)
        let watching = EditorTabs(ProjectDraft(id: reviewID, folder: project, path: "note.txt", file: live)!)
        other.fileEditor = watching
        watching.active.surface.view.insertText("personal\n", replacementRange: NSRange(location: 0, length: 0))
        other.draft?.text = "Unsent while reviewing"
        var target: WorkspaceConnection?
        other.openConnection = { target = $0 }
        other.openToolReview(reviewID)
        guard let route = target else { preconditionFailure("Missing review window") }
        precondition(route.api === api && route.destination == reviewID && other.fileEditor === watching)
        let reviewer = WorkspaceStore(api: route.api)
        reviewer.select(reviewID)
        defer { reviewer.close() }
        try await wait("new review window") { reviewer.detail?.pendingDecision == edit }
        await reviewer.respond(in: reviewID, to: edit, allow: true, turn: reviewer.detail?.live.turn)
        try await wait("agent edit watcher") { watching.active.latest?.text == "Approved\nSecond\n" }
        try await wait("live changes after approval") { livePatch.contains("+Approved") }
        tree.cancel()
        await tree.value
        guard let agentReview = watching.active.review else { preconditionFailure() }
        let merge = ThreeWayMerge(base: agentReview.original, mine: agentReview.mine, disk: agentReview.disk.text)
        precondition(merge.result([:]) == "personal\nApproved\nSecond\n")
        precondition(watching.active.text == "personal\nNew line\nAnother\n")
        precondition(!watching.active.canSave(other))
        try await wait("write approval") { store.detail?.live.tool == "write" && store.detail?.pendingDecision != nil }
        guard let write = store.detail?.pendingDecision else { exit(1) }
        precondition(write.id != edit.id && write.message.contains("[redacted]") && !write.message.contains("fixture_value"))
        precondition(ToolInput.parse(write.message)?.path == "declined.txt")
        precondition(write.reason.contains("Possible credential assignment"))
        let preview = ToolDecisionReview(store.detail!)!
        precondition(!preview.canExpandInline && preview.input?.content?.contains("[redacted]") == true)
        precondition(preview.input?.content?.contains("fixture_value") == false)
        await store.respond(in: reviewID, to: edit, allow: true)
        precondition(store.error == nil && store.detail?.pendingDecision == write)
        await store.respond(in: reviewID, to: write, allow: false)
        precondition(!store.canAnswer(preview))
        await store.respond(in: reviewID, to: write, allow: true)
        try await wait("control file approval") {
            guard let next = store.detail?.pendingDecision else { return false }
            return next.id != write.id && ToolInput.parse(next.message)?.path == "AGENTS.md"
        }
        guard let instruction = store.detail?.pendingDecision else { exit(1) }
        precondition(instruction.reason.contains("control file"))
        await store.respond(in: reviewID, to: instruction, allow: false)
        try await wait("tool results") { store.detail?.current?.running == false }
        precondition(store.detail?.lastRun?.paths == ["note.txt"])
        precondition(other.fileEditor === watching && other.draft?.text == "Unsent while reviewing")
        precondition(watching.active.text == "personal\nNew line\nAnother\n")
        try await wait("review target retired") { other.detail?.current?.running == false }
        target = nil
        other.openToolReview(reviewID)
        precondition(target == nil)
        let events = store.detail?.events ?? []
        precondition(events.contains { $0.kind == "tool" && $0.name == "edit" && $0.text == "Edited note.txt" })
        precondition(events.contains { $0.kind == "tool-error" && $0.name == "write" && $0.text.contains("declined") })
        let after = try await api.changes(id: reviewID, path: "note.txt")
        let blocks = DiffBlock.blocks(after.patch)
        precondition(blocks.contains { $0.style == .removed && $0.text == "-Old line" })
        precondition(blocks.contains { $0.style == .added && $0.text == "+Approved\n+Second" })
        other.close()
        try await Self.verifyAgentCommit(store: store, project: project, otherSession: session)
    }

    private func verifyPendingRequests(in destination: UInt64) async throws {
        let declined = try await api.perform(Command(op: "request", id: destination, text: "Declined request"))
        let approved = try await api.perform(Command(op: "request", id: destination, text: "Accepted request"))
        store.refresh()
        try await wait("pending requests") { store.detail?.current?.pending == 2 }
        await store.declineRequest(in: destination, event: declined.id)
        try await wait("declined request") { store.detail?.current?.pending == 1 }
        let run = store.detail!.approving(approved.id)!
        let runCommand = try run.command
        precondition(runCommand.model == nil && runCommand.thinking == nil)
        precondition(runCommand.kind == "reviewed-model" && runCommand.name == "localtest/alternate")
        precondition(runCommand.folder == store.detail?.folder && runCommand.cursor == "medium")
        await store.approve(run)
        try await wait("approved request") {
            store.detail?.current?.pending == 0 && store.detail?.events.last?.kind == "assistant"
        }
        precondition(store.detail?.events.contains { $0.kind == "dismissed" && $0.id == declined.id } == true)
        precondition(store.detail?.events.contains { $0.kind == "approved" && $0.id == approved.id } == true)
    }

    private func verifyDocumentEditing(in destination: UInt64) async throws {
        _ = NSApplication.shared
        let editor = WorkspaceTextView(frame: NSRect(x: 0, y: 0, width: 540, height: 260))
        editor.isRichText = false
        editor.string = "# Notes\nRemove\nCafé"
        editor.setVim(true, focus: false)
        var mode = ""
        var notes = editor.string
        editor.status = { mode = $0 }
        editor.changed = { notes = $0 }
        func keys(_ input: String) { for key in input { editor.handle(String(key)) } }
        func insert(_ text: String) {
            precondition(mode == "INSERT")
            editor.insertText(text, replacementRange: editor.selectedRange())
            editor.handle("esc")
            precondition(mode == "NORMAL")
        }
        keys("ggjddGA")
        insert(" 🧇")
        precondition(notes == "# Notes\nCafé 🧇")
        keys("hvll")
        precondition(mode == "VISUAL" && (notes as NSString).substring(with: editor.selectedRange()) == " 🧇")
        editor.handle("esc")
        keys("0ciw")
        insert("Test")
        precondition(notes == "# Notes\nTest 🧇")
        keys("0dw")
        precondition(notes == "# Notes\n🧇")
        keys("i")
        insert("Café ")
        keys("ggyyp")
        precondition(notes == "# Notes\n# Notes\nCafé 🧇")
        keys("ggVjd")
        precondition(notes == "Café 🧇")
        keys("O")
        insert("# Notes")
        keys("gg2w")
        precondition(editor.selectedRange().location == 8)
        keys("ggfN")
        precondition(editor.selectedRange().location == 2)
        keys("G$x")
        precondition(notes == "# Notes\nCafé ")
        keys("A")
        insert("🧇")
        precondition(notes == "# Notes\nCafé 🧇")
        editor.changed = nil
        editor.string = "(a[b])\n\nnext\n"
        keys("gg%")
        precondition(editor.selectedRange().location == 5)
        keys("}")
        precondition(editor.selectedRange().location == 7)
        keys("G")
        precondition(editor.selectedRange().location == 8)
        keys("gg2dd")
        precondition(editor.string == "next\n")
        editor.setVim(false, focus: false)
        try await store.saveDocument(DocumentDraft(id: destination, name: "Notes", text: notes))
        try await wait("native document") { store.detail?.current?.canEditDocument == true }
        let docID = store.selection
        precondition(store.detail?.text == notes)
        let draft = DocumentDraft(id: docID, version: 1, text: "Local")
        _ = try await api.perform(Command(op: "edit", id: docID, version: 1, text: "Remote"))
        do {
            try await store.saveDocument(draft)
            preconditionFailure("Concurrent edit overwritten")
        } catch ClientError.rejected {}
        store.refresh()
        try await wait("remote edit") { store.detail?.text == "Remote" }
        try await store.saveDocument(DocumentDraft(id: docID, version: 2, text: "Merged"))
        try await wait("merged edit") { store.detail?.current?.version == 3 }
        let history = try await api.history(id: docID, version: 1)
        precondition(history.text == notes && history.versions.map(\.version) == [1, 2, 3])
    }

    private func verifyPlans(in destination: UInt64) async throws {
        func action(_ op: String) -> PlanAction? { store.detail?.actions.first { $0.op == op } }
        store.select(destination)
        try await wait("plan option") { action("compose") != nil }
        store.draft?.audience = .team
        store.draft?.text = "Plan the release"
        store.composePlan(action("compose")!)
        store.composePlan(action("compose")!)
        precondition(store.draft?.text == "Plan the release" && store.draft?.plan != nil && store.draft?.audience == .agent)
        await store.send()
        try await wait("plan generated") { action("open") != nil && action("compose") != nil }
        precondition(store.detail?.status.contains("Read-only") == true)
        await store.planAction(action("open")!)
        try await wait("missing verification") { store.detail?.status.contains("Verification") == true }
        let planID = store.selection
        precondition(action("approve-plan") == nil)
        try await store.saveDocument(DocumentDraft(id: planID, version: 1, text: "# Release\n## Verification\n- Test"))
        try await wait("valid plan") { action("approve-plan") != nil }
        let old = store.detail!.approving(action("approve-plan")!)!
        let oldText = store.detail!.text
        await store.planAction(action("open")!)
        try await wait("revise option") { action("compose")?.label == "Revise plan" }
        store.draft?.text = "Revise the release"
        let discussion = store.draft!
        store.openPlan(action("open")!)
        try await store.readPlan()
        precondition(store.selection == destination && store.draft == discussion)
        precondition(store.currentPlan?.text.utf8.elementsEqual(oldText.utf8) == true)
        precondition(store.currentPlan?.current?.version == 2)
        let historyTwo = try await api.history(id: planID, version: 2)
        precondition(historyTwo.earlierVersions(than: 2) == [1])
        precondition(historyTwo.earlierVersions(than: 1).isEmpty)
        let changes = PlanComparison(earlier: "# Café\nKeep\n🧇\n", current: "# Cafe\u{301}\nKeep\nNew\nMore")
        precondition(changes.removed == "− # Café\n− 🧇")
        precondition(changes.added == "+ # Cafe\u{301}\n+ New\n+ More")
        let unchanged = PlanComparison(earlier: oldText, current: oldText)
        precondition(unchanged.removed.isEmpty && unchanged.added.isEmpty)
        let largePlan = String(repeating: "λ 🧇\r\n", count: 20_000)
        let appended = PlanComparison(earlier: largePlan, current: largePlan + "最後の行")
        precondition(appended.removed.isEmpty && appended.added == "+ 最後の行")
        let paneApproval = store.currentPlan!.approving(old.plan!)!
        store.reviewPlan(paneApproval)
        let dismissed = store.planReview!
        store.planReview = nil
        await store.confirmPlan(dismissed)
        precondition(store.error == nil && store.detail?.current?.running == false)
        store.reviewPlan(paneApproval)
        let stalePane = store.planReview!
        store.closePlan()
        await store.confirmPlan(stalePane)
        precondition(store.error == nil && store.detail?.current?.running == false)
        precondition(store.currentPlan == nil && store.draft == discussion)
        store.composePlan(action("compose")!)
        let remotePlan = oldText + "\n- Check latest revision"
        _ = try await api.perform(Command(op: "edit", id: planID, version: 2, text: remotePlan))
        await store.send()
        precondition(store.error != nil && store.draft?.text == "Revise the release")
        store.error = nil
        try await wait("newer plan action") { action("compose")?.version == 3 }
        store.composePlan(action("compose")!)
        await store.send()
        try await wait("revised plan") {
            store.detail?.rows.first { $0.id == planID }?.version == 4 && action("open") != nil
        }
        await store.planAction(action("open")!)
        try await wait("review revision") { action("approve-plan")?.version == 4 }
        await store.approve(old)
        precondition(store.error != nil && store.selection == planID)
        store.error = nil
        let changed = store.detail!.text + "\n- Native check 🧇"
        let reviewed = store.detail!.approving(action("approve-plan")!)!
        _ = try await api.perform(Command(op: "edit", id: planID, version: 4, text: changed))
        await store.approve(reviewed)
        precondition(store.error != nil && store.selection == planID)
        store.error = nil
        try await wait("concurrent plan change") { action("approve-plan")?.version == 5 }
        let reviewedFive = store.detail!.approving(action("approve-plan")!)!
        try await store.restoreRevision(id: planID, from: 2, current: 5, text: oldText)
        try await wait("restored plan is unapproved") { action("approve-plan")?.version == 6 }
        await store.approve(reviewedFive)
        precondition(store.error != nil && store.selection == planID)
        store.error = nil
        try await store.restoreRevision(id: planID, from: 5, current: 6, text: changed)
        try await wait("restored text needs new approval") { action("approve-plan")?.version == 7 }
        await store.approve(reviewedFive)
        precondition(store.error != nil && store.selection == planID)
        store.error = nil
        let reviewedSeven = store.detail!.approving(action("approve-plan")!)!
        _ = try await api.perform(Command(op: "defaults", id: planID, thinking: "high"))
        store.refresh()
        try await wait("child settings") { store.detail?.thinking == "high" }
        precondition(reviewedSeven.matches(store.detail))
        let planCommand = try reviewedSeven.command
        precondition(planCommand.cursor == "medium")
        _ = try await api.perform(Command(op: "defaults", id: destination, thinking: "low"))
        store.refresh()
        try await wait("session settings") { store.detail?.approval?.thinking == "low" }
        await store.approve(reviewedSeven)
        precondition(store.error != nil && store.selection == planID)
        store.error = nil
        store.select(destination)
        try await wait("open plan in discussion") { action("open") != nil }
        store.draft?.text = "Keep this message"
        let unsent = store.draft!
        store.openPlan(action("open")!)
        try await store.readPlan()
        store.reviewPlan(store.currentPlan!.approving(store.currentPlan!.actions.first { $0.op == "approve-plan" }!)!)
        let staleDestination = store.planReview!
        _ = try await api.perform(Command(op: "defaults", id: destination, model: "localtest/test-model", thinking: "low"))
        await store.confirmPlan(staleDestination)
        precondition(store.error != nil && store.selection == destination && store.draft?.text == unsent.text)
        store.error = nil
        try await wait("provider change in discussion") { store.detail?.model == "localtest/test-model" }
        try await store.readPlan()
        precondition(!store.matches(staleDestination))
        store.reviewPlan(store.currentPlan!.approving(store.currentPlan!.actions.first { $0.op == "approve-plan" }!)!)
        let confirmed = store.planReview!
        precondition(confirmed.approval.target.version == 7 && confirmed.approval.target.model == "localtest/test-model")
        await store.confirmPlan(confirmed)
        await store.confirmPlan(confirmed)
        try await wait("implementation") {
            store.selection == destination && store.detail?.events.last?.kind == "assistant" && action("cancel-plan") == nil
        }
        precondition(store.planPane == nil && store.draft?.text == unsent.text)
        precondition(store.detail!.events.filter { $0.text == "Approved plan version 7 for implementation." }.count == 1)
        store.draft?.text = "/plan Plan the release"
        await store.send()
        try await wait("second plan") { action("cancel-plan") != nil }
        await store.planAction(action("cancel-plan")!)
        try await wait("exit without implementing") { action("compose")?.label == "Plan" && action("open") == nil }
        store.draft?.text = String(repeating: "x", count: 65537)
        await store.send()
        precondition(store.error != nil && store.draft?.text.count == 65537)
        store.error = nil
    }

    private func verifyRoutesAndProjection(project: String) async throws {
        try await Self.verifyTransfers(api: api, project: project)
        try await Self.verifyWorkspaceRoutes(api: api, project: project)
        try await Self.verifyAccounts(api: api, project: project)
        try await Self.verifyWidgets(api: api)
        try await Self.verifyProjection(api: api)
        let dir = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: false)
        defer { try? FileManager.default.removeItem(at: dir) }
        let archive = ConversationArchive(directory: dir)
        let expiring = WorkspaceStore(api: api, messages: archive)
        expiring.refresh()
        try await wait("expiring account") { expiring.detail != nil }
        expiring.setConversationRecovery(true)
        expiring.draft?.text = "signed out"
        archive.record(expiring.draft, in: UUID(), item: expiring.selection)
        precondition(archive.flush() && archive.enabled)
        _ = try await api.perform(Command(op: "logout"))
        expiring.refresh()
        try await wait("account finished") { expiring.expired }
        precondition(!expiring.hasUnsent && !FileManager.default.fileExists(atPath: archive.url.path))
        store.refresh()
        try await wait("revocation") { store.expired }
        precondition(store.snapshot == nil && store.draft == nil)
    }
}
