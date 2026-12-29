import AppKit
import Observation

@MainActor @Observable
final class WorkspaceStore {
    let api: WorkspaceAPI
    private let frame = UUID().uuidString
    private(set) var instance = ""
    var canSearchProject: Bool {
        !closed && !expired && offline == nil && !instance.isEmpty &&
        detail?.canReview == true && detail?.supportsProjectSearch == true
    }
    private var closed = false
    private(set) var selection: UInt64 = 2
    private(set) var snapshot: Snapshot?
    private(set) var offline: String?
    private(set) var expired = false
    private(set) var busy = false
    private(set) var gitBusy = false
    private var submitted: [UInt64: String] = [:]
    private var drafts: [UInt64: Draft] = [:]
    private var pendingSends: [UInt64: Command] = [:]
    private var navigation = UUID()
    var retryingSend: Bool { pendingSends[selection] != nil }
    @ObservationIgnored private var poll: Task<Void, Never>?
    var error: String?
    var editor: DocumentDraft?
    var fileEditor: EditorTabs? {
        didSet {
            oldValue?.watchFiles(nil)
            if fileEditor == nil { restoreNotice = nil }
            fileEditor?.watchFiles(self)
            if let recovery, snapshot?.who == 1 { fileEditor?.enableRecovery(recovery) }
            workspaceChanged?()
        }
    }
    @ObservationIgnored var workspaceChanged: (() -> Void)?
    private var pendingLayout: WindowLayout? {
        didSet { if pendingLayout == nil { pendingDrafts = [] } }
    }
    private var pendingDrafts: [FileRecovery]
    private let recovery: DraftArchive?
    private(set) var restoring = false
    var restoreNotice: String?
    var closeTabRequest = 0
    var editing: Bool { editor != nil || fileEditor != nil }
    private(set) var fileRevision = 0
    var settingsPage: SettingsPage?
    private(set) var terminal: TerminalSession?
    @ObservationIgnored private var closing: Task<Void, Never>?

    func openTerminal() {
        guard let state = detail, state.canReview, !closed, offline == nil else { return }
        closeTerminal()
        terminal = TerminalSession(api: api, id: state.selected, folder: state.folder, instance: instance)
    }

    func closeTerminal() {
        if let cleanup = terminal?.close() {
            let previous = closing
            closing = Task {
                await previous?.value
                await cleanup.value
            }
        }
        terminal = nil
    }

    var canConfigure: Bool { snapshot?.who == 1 && !busy && !expired && offline == nil }

    func configure(_ command: Command) async throws {
        guard canConfigure else { throw ClientError.rejected("Settings are unavailable. Check the server connection.") }
        busy = true
        defer { busy = false }
        do {
            _ = try await api.perform(command)
        } catch ClientError.expired {
            expire()
            throw ClientError.expired
        }
        if command.op == "defaults", let id = command.id {
            // Keep unsent text and audience while adopting the saved defaults.
            pendingSends[id] = nil
            drafts[id]?.model = command.model ?? ""
            drafts[id]?.thinking = command.thinking ?? ""
        }
        refresh()
    }

    init(api: WorkspaceAPI, restoring layout: WindowLayout? = nil, recovery: DraftArchive? = nil,
         drafts: [FileRecovery] = []) {
        self.api = api
        self.recovery = recovery
        pendingDrafts = drafts
        pendingLayout = layout
        selection = layout?.selection ?? 2
    }

    var windowLayout: WindowLayout {
        if let pendingLayout { return pendingLayout }
        let editor = fileEditor?.active.base.id == selection ? fileEditor?.layout : nil
        return WindowLayout(who: snapshot?.who ?? 1, selection: selection, editor: editor)
    }

    func skipRestore() {
        pendingLayout = nil
        restoring = false
        workspaceChanged?()
        refresh()
    }

    private func restore(_ layout: WindowLayout, state: Snapshot) async throws {
        guard let editor = layout.editor, state.selected == layout.selection, state.who == layout.who,
              state.canReview, !state.folder.isEmpty, state.folder.utf8.elementsEqual(editor.folder.utf8) else {
            pendingLayout = nil
            if layout.editor != nil { restoreNotice = "The project or your access changed. Previous tabs were skipped." }
            workspaceChanged?()
            return
        }
        restoring = true
        let files = try await editor.loadFiles(api: api, id: state.selected)
        try Task.checkCancellation()
        guard !closed, pendingLayout != nil, selection == state.selected, fileEditor == nil else { return }
        let copies = pendingDrafts.filter {
            $0.group == editor.group && $0.who == state.who && $0.selection == state.selected &&
            $0.folder.utf8.elementsEqual(state.folder.utf8) && $0.location.isProjectPath
        }
        pendingLayout = nil
        restoring = false
        fileEditor = EditorTabs(restoring: editor, files: files, drafts: copies)
        let opened = Set(fileEditor?.tabs.map(\.path) ?? [])
        let skipped = editor.tabs.filter { !opened.contains($0.path) }
        if let first = skipped.first {
            let more = skipped.count > 1 ? " and \(skipped.count - 1) more" : ""
            restoreNotice = "Couldn’t reopen \(first.path)\(more)."
        }
    }

    var detail: Snapshot? { snapshot?.selected == selection ? snapshot : nil }
    var draft: Draft? {
        get { drafts[selection] ?? detail.map(Draft.init) }
        set {
            if drafts[selection] != newValue || drafts[selection]?.text.utf8.elementsEqual(newValue?.text.utf8 ?? "".utf8) == false {
                pendingSends[selection] = nil
            }
            drafts[selection] = newValue
        }
    }

    func select(_ id: UInt64) {
        guard id != selection, !expired else { return }
        error = nil
        closeTerminal()
        pendingLayout = nil
        restoring = false
        restoreNotice = nil
        navigation = UUID()
        selection = id
        fileEditor?.watchFiles(nil)
        workspaceChanged?()
        refresh()
    }

    @discardableResult
    func close() -> Task<Void, Never>? {
        closeTerminal()
        closed = true
        fileEditor?.watchFiles(nil)
        poll?.cancel()
        poll = nil
        return closing
    }

    // Only one read loop owns the selection. Cancelling also invalidates any
    // response already decoded when the user switches between conversations.
    func refresh() {
        guard !expired, !closed else { return }
        poll?.cancel()
        poll = Task { [weak self] in
            var force = true
            while !Task.isCancelled {
                guard let delay = await self?.read(force: force) else { return }
                force = false
                do { try await Task.sleep(for: delay) } catch { return }
            }
        }
    }

    private func read(force: Bool) async -> Duration? {
        do {
            let revision = force || offline != nil || pendingLayout != nil ? 0 : detail?.revision ?? 0
            let result = try await api.read(id: selection, frame: frame, revision: revision, instance: instance,
                                            previous: offline == nil ? detail : nil)
            guard !Task.isCancelled else { return nil }
            let reconnecting = offline != nil
            offline = nil
            if let (next, server) = result {
                if let terminal, !next.canReview || next.folder != terminal.folder ||
                    next.selected != terminal.id || instance != server { closeTerminal() }
                if next.who != snapshot?.who { drafts.removeAll(); pendingSends.removeAll() }
                instance = server
                snapshot = next
                if submitted[next.selected] != next.pendingDecision?.id { submitted[next.selected] = nil }
                let writable = Set(next.rows.filter(\.canWrite).map(\.id))
                drafts = drafts.filter { writable.contains($0.key) }
                pendingSends = pendingSends.filter { writable.contains($0.key) }
                if next.current?.active != true, let fallback = next.rows.first(where: { $0.active && $0.isSpace }) {
                    select(fallback.id)
                    return nil
                }
                if let pendingLayout { try await restore(pendingLayout, state: next) }
            }
            if result != nil || reconnecting { fileEditor?.watchFiles(self) }
            return detail?.current?.running == true || detail?.loading == true ? .milliseconds(240) : .milliseconds(1800)
        } catch {
            guard !Task.isCancelled else { return nil }
            restoring = false
            if case ClientError.expired = error { expire(); return nil }
            offline = error.localizedDescription
            fileEditor?.watchFiles(nil)
            return .seconds(3)
        }
    }

    private func expire() {
        close()
        expired = true
        settingsPage = nil
        snapshot = nil
        drafts.removeAll()
        pendingSends.removeAll()
        offline = ClientError.expired.localizedDescription
    }

    private func write(_ action: () async throws -> Void) async {
        guard !busy, !expired, !closed, offline == nil else { return }
        busy = true
        defer { busy = false }
        do {
            try await action()
        } catch ClientError.expired {
            expire()
        } catch {
            self.error = error.localizedDescription
        }
        refresh()
    }

    func create(name: String, in space: UInt64) async {
        let source = selection
        await write {
            let created = try await api.perform(Command(op: "create", id: space, name: name, kind: "session"))
            if selection == source { select(created.id) }
        }
    }

    // Coordinate local mutations across the workspace windows. Git still
    // owns the on-disk locks for operations from other clients.
    private static var gitProjects = Set<Data>()
    @ObservationIgnored var otherGitDrafts: ((String) -> Bool)?

    func hasGitDrafts(_ folder: String) -> Bool {
        fileEditor?.tabs.contains { $0.base.folder.utf8.elementsEqual(folder.utf8) && $0.dirty } == true ||
            otherGitDrafts?(folder) == true
    }

    private func authorizeGit(_ project: UInt64, _ folder: String) throws {
        guard !closed, !expired, offline == nil, snapshot?.who == 1, selection == project,
              detail?.canReview == true, detail?.folder.utf8.elementsEqual(folder.utf8) == true else {
            throw ClientError.rejected("This project is no longer available for Git changes.")
        }
    }

    private func withGit<T: Sendable>(_ project: UInt64, _ folder: String,
                                      operation: () async throws -> T) async throws -> T {
        try authorizeGit(project, folder)
        let key = Data(folder.utf8)
        guard !busy, Self.gitProjects.insert(key).inserted else {
            throw ClientError.rejected("Another Git operation is running. Wait for it to finish, then refresh.")
        }
        busy = true
        gitBusy = true
        defer {
            Self.gitProjects.remove(key)
            busy = false
            gitBusy = false
            fileRevision += 1
            refresh()
        }
        do { return try await operation() }
        catch ClientError.expired {
            expire()
            throw ClientError.expired
        }
    }

    @ObservationIgnored var stagingPrompt: (NSAlert) -> NSApplication.ModalResponse = { $0.runModal() }

    // Consent applies to one frozen index operation. Run no local Git,
    // including rev-parse, until the person has accepted the exact path.
    private func confirmStaging(_ file: GitChange, in repository: GitSnapshot) -> Bool {
        let stage = file.scope == .unstaged
        let verb = stage ? "Stage" : "Unstage"
        let alert = NSAlert()
        alert.messageText = "\(verb) this file?"
        let effect = stage ? "All saved changes to this file will be staged." :
            "The staged version will be removed. The copy on disk will be kept."
        alert.informativeText = "\(file.displayPath)\n\(repository.root)\n\(repository.destination)\n\n" +
            "\(effect) Local Git configuration and filters can run commands on this Mac. Continue only if you trust this repository."
        alert.addButton(withTitle: "Cancel").keyEquivalent = "\u{1b}"
        alert.addButton(withTitle: "\(verb) File")
        return stagingPrompt(alert) == .alertSecondButtonReturn
    }

    func applyGit(_ request: GitRequest) async throws -> String? {
        let folder = request.snapshot.root
        try authorizeGit(request.project, folder)
        if case .toggle(let file) = request.action, !confirmStaging(file, in: request.snapshot) { return nil }
        return try await withGit(request.project, folder) {
            let review = try await api.changes(id: request.project, folder: folder, kind: "local")
            try request.validate(review)
            try authorizeGit(request.project, folder)
            return try await GitRepository(request: request, api: api).apply()
        }
    }

    func gitBranches(project: UInt64, folder: String) async throws -> GitSyncState {
        try authorizeGit(project, folder)
        do {
            let state = try await GitSyncRepository(project: project, folder: folder, api: api).inspect()
            try authorizeGit(project, folder)
            return state
        } catch ClientError.expired {
            expire()
            throw ClientError.expired
        }
    }

    func syncGit(_ request: GitSyncRequest) async throws -> GitSyncResult {
        let project = request.state.project
        let folder = request.state.snapshot.root
        return try await withGit(project, folder) {
            let service = GitSyncRepository(project: project, folder: folder, api: api)
            let result = try await service.run(request) {
                try self.authorizeGit(project, folder)
                if request.action.updatesFiles && self.hasGitDrafts(folder) {
                    throw ClientError.rejected("Save or close unsaved project drafts in all windows first.")
                }
            }
            if request.action.updatesFiles, case .done = result { await fileEditor?.checkFiles(self) }
            return result
        }
    }

    func canWatch(_ file: ProjectDraft) -> Bool {
        !expired && !closed && offline == nil && selection == file.id && detail?.canReview == true &&
        detail?.folder.utf8.elementsEqual(file.folder.utf8) == true
    }

    func canSave(_ file: ProjectDraft) -> Bool {
        !file.readOnly && !busy && canWatch(file)
    }

    func saveFile(_ file: ProjectDraft, text: String) async throws -> String {
        guard canSave(file) else { throw ClientError.rejected("This project is no longer available for editing.") }
        let contents = file.encoded(text)
        guard contents.utf8.count <= ProjectDraft.limit, !contents.contains("\0") else {
            throw ClientError.rejected("Choose UTF-8 text of up to 512 KiB without null characters.")
        }
        busy = true
        defer { busy = false }
        do {
            let result = try await api.perform(Command(op: "save-file", id: file.id, name: file.path,
                                                       text: contents, token: file.token, folder: file.folder))
            guard !result.token.isEmpty else { throw ClientError.malformed }
            fileRevision += 1
            return result.token
        } catch ClientError.expired {
            expire()
            throw ClientError.expired
        }
    }

    func saveDocument(_ draft: DocumentDraft) async throws {
        guard !busy, !closed, !expired, offline == nil, selection == draft.id,
              let current = detail?.current, draft.isNew ? current.canCreateDocument : current.canEditDocument
        else { throw ClientError.rejected("This document is unavailable for editing.") }
        guard draft.isNew || current.version == draft.version else {
            throw ClientError.rejected("Review the newer version before saving.")
        }
        guard draft.text.utf8.count <= 262144 else { throw ClientError.rejected("Documents are limited to 256 KiB.") }
        busy = true
        defer { busy = false; refresh() }
        do {
            let command = draft.isNew
                ? Command(op: "create", id: draft.id, name: draft.name, kind: "document", text: draft.text)
                : Command(op: "edit", id: draft.id, version: draft.version, text: draft.text)
            let result = try await api.perform(command)
            if selection == draft.id {
                if draft.isNew { select(result.id) }
                else { snapshot = nil } // Hide superseded approval actions until the next state arrives.
            }
        } catch ClientError.expired {
            expire()
            throw ClientError.expired
        }
    }

    func composePlan(_ action: PlanAction) {
        guard action.op == "compose", detail?.actions.contains(action) == true, var outgoing = draft else { return }
        outgoing.audience = .agent
        outgoing.plan = action
        draft = outgoing
    }

    func planAction(_ action: PlanAction, reviewedText: String? = nil) async {
        guard let state = detail, state.actions.contains(action), !editing else {
            error = "The plan changed. Review its latest version."
            return
        }
        switch action.op {
        case "open": select(action.id)
        case "cancel-plan", "approve-plan":
            await write {
                var command = Command(op: action.op, id: action.id)
                if action.op == "approve-plan" {
                    guard action.subject == selection, action.version == state.current?.version,
                          let reviewedText, state.text.utf8.elementsEqual(reviewedText.utf8) else {
                        throw ClientError.rejected("Review the current plan before approving it.")
                    }
                    command.subject = action.subject
                    command.version = action.version
                }
                let result = try await api.perform(command)
                if selection == state.selected { select(result.id) }
            }
        default: break
        }
    }

    func send() async {
        guard let state = detail, let item = state.current, item.canWrite, let outgoing = draft else { return }
        let text = outgoing.text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !text.isEmpty else { return }
        guard text.utf8.count <= 65536 else {
            error = "Enter up to 64 KiB of text."
            return
        }
        let origin = navigation
        await write {
            let command: Command
            if let pending = pendingSends[item.id] {
                command = pending
            } else {
                command = try submission(outgoing, text: text, item: item, state: state)
                pendingSends[item.id] = command
            }
            let answer: Answer
            do {
                answer = try await api.perform(command)
            } catch {
                // A transport failure or truncated reply leaves the result
                // unknown. Preserve the operation even if the run has ended.
                if case ClientError.rejected = error, pendingSends[item.id]?.requestId == command.requestId {
                    pendingSends[item.id] = nil
                }
                if case ClientError.expired = error { throw error }
                if origin == navigation { throw error }
                return
            }
            guard !closed, pendingSends[item.id]?.requestId == command.requestId else { return }
            pendingSends[item.id] = nil
            drafts[item.id]?.text = ""
            drafts[item.id]?.plan = nil
            guard origin == navigation, selection == item.id else { return }
            let destination = command.op == "message" ? answer.destination ?? 0 : answer.id
            if destination != 0 { select(destination) }
        }
    }

    private func submission(_ outgoing: Draft, text: String, item: Place, state: Snapshot) throws -> Command {
        let requestID = UUID().uuidString
        switch outgoing.audience {
        case .team:
            return Command(op: "message", id: item.id, kind: item.isSpace ? "session" : nil,
                           text: text, requestId: requestID)
        case .agent:
            guard state.work, !state.models.isEmpty else { throw ClientError.rejected("Choose a model first.") }
            let plan = outgoing.plan
            if let plan, !state.actions.contains(plan) {
                throw ClientError.rejected("This planning action is no longer available. Review the session first.")
            }
            let operation = plan != nil ? "plan" : item.running ? "follow_up" : "prompt"
            return Command(op: operation, id: item.id, subject: plan?.subject, version: plan?.version,
                           text: text, model: outgoing.model, thinking: outgoing.thinking, requestId: requestID)
        }
    }

    // A second window can resolve a dialog while this window is reviewing it.
    // Only send the exact decision still on screen, once per server acknowledgment.
    func respond(in id: UInt64, to decision: Decision, allow: Bool, text: String = "") async {
        guard selection == id, detail?.pendingDecision == decision,
              submitted[id] != decision.id else { return }
        await write {
            _ = try await api.perform(Command(op: "dialog", id: id, name: decision.id,
                                              text: allow ? text : "", flag: allow))
            submitted[id] = decision.id
        }
    }

    func reviewRequest(in id: UInt64, event: UInt64, run: Bool) async {
        guard selection == id, let state = detail, state.canReview,
              state.events.contains(where: { $0.id == event && $0.kind == "request" }),
              !run || state.current?.running == false else { return }
        await control(Command(op: run ? "approve" : "dismiss", id: id, subject: event))
    }

    func control(_ command: Command) async {
        guard command.id == selection else { return }
        await write { _ = try await api.perform(command) }
    }

    func openBrowser() async {
        guard let who = snapshot?.who else { return }
        await write {
            let link = try await api.browserLogin(who: who)
            guard NSWorkspace.shared.open(link) else { throw ClientError.rejected("Could not open the browser.") }
        }
    }
}
