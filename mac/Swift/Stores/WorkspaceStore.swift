import AppKit
import Observation

@MainActor @Observable
final class WorkspaceStore {
    let api: WorkspaceAPI
    private let frame = UUID().uuidString
    private var instance = ""
    private var closed = false
    private(set) var selection: UInt64 = 2
    private(set) var snapshot: Snapshot?
    private(set) var offline: String?
    private(set) var expired = false
    private(set) var busy = false
    private(set) var gitBusy = false
    private var submitted: [UInt64: String] = [:]
    private var drafts: [UInt64: Draft] = [:]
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
        terminal = TerminalSession(api: api, id: state.selected, folder: state.folder)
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
        set { drafts[selection] = newValue }
    }

    func select(_ id: UInt64) {
        guard id != selection, !expired else { return }
        error = nil
        closeTerminal()
        pendingLayout = nil
        restoring = false
        restoreNotice = nil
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
            let revision = force || pendingLayout != nil ? 0 : detail?.revision ?? 0
            let result = try await api.read(id: selection, frame: frame, revision: revision, instance: instance)
            guard !Task.isCancelled else { return nil }
            let reconnecting = offline != nil
            offline = nil
            if let (next, server) = result {
                if let terminal, !next.canReview || next.folder != terminal.folder ||
                    next.selected != terminal.id || instance != server { closeTerminal() }
                instance = server
                snapshot = next
                if submitted[next.selected] != next.pendingDecision?.id { submitted[next.selected] = nil }
                let writable = Set(next.rows.filter(\.canWrite).map(\.id))
                drafts = drafts.filter { writable.contains($0.key) }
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

    func applyGit(_ request: GitRequest) async throws -> String? {
        let folder = request.snapshot.root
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
        await write {
            var destination = item.id
            switch outgoing.audience {
            case .agent:
                guard state.work, !state.models.isEmpty else { throw ClientError.rejected("Choose a model first.") }
                var operation = item.running ? "follow_up" : "prompt"
                if let plan = outgoing.plan {
                    guard state.actions.contains(plan) else {
                        throw ClientError.rejected("This planning action is no longer available. Review the session first.")
                    }
                    operation = "plan"
                }
                let result = try await api.perform(Command(op: operation,
                    id: item.id, text: text, model: outgoing.model, thinking: outgoing.thinking))
                if !item.running && result.id != 0 { destination = result.id }
            case .team:
                if item.isSpace {
                    let title = text.split(whereSeparator: \.isWhitespace).joined(separator: " ")
                    var name = ""
                    for character in title.prefix(36) {
                        guard name.utf8.count + character.utf8.count <= 160 else { break }
                        name.append(character)
                    }
                    if name.isEmpty { name = "New session" }
                    destination = try await api.perform(Command(op: "create", id: item.id, name: name, kind: "session")).id
                    // If posting fails, retry in the new session without creating another.
                    drafts[destination] = drafts.removeValue(forKey: item.id)
                    drafts[destination]?.plan = nil
                    if selection == item.id { select(destination) }
                }
                _ = try await api.perform(Command(op: "message", id: destination, text: text))
            }
            if drafts[item.id]?.text == outgoing.text {
                drafts[item.id]?.text = ""
                drafts[item.id]?.plan = nil
            }
            if outgoing.audience == .team && item.isSpace && drafts[destination]?.text == outgoing.text {
                drafts[destination]?.text = ""
            }
            if selection == item.id { select(destination) }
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
