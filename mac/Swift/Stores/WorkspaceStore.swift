import AppKit
import Observation

// Project tickets share a connection across windows but use the activity
// of the particular window that opened their panel.
@MainActor package final class WindowActivity {
    package fileprivate(set) var visible = true
}

// Only expose the text and recipient for review. The original request,
// including any model and turn approvals, stays in this window's memory.
package struct PendingSend: Identifiable {
    package let id: String
    fileprivate let command: Command
    fileprivate let draft: Draft
    package var text: String { command.text ?? "" }
    package var audience: String { draft.audience.rawValue }
    package var files: [String] { draft.attachments.map(\.name) }
    package fileprivate(set) var detail = ""
}

private func diagnostic(_ error: Error) -> String {
    if case ClientError.unavailable(let status) = error { return "HTTP \(status)" }
    if case ClientError.timeout = error { return "The request timed out." }
    if case ClientError.responseTooLarge = error { return "The response exceeded the size limit." }
    return "No usable response from the workspace."
}

@MainActor @Observable
package final class WorkspaceStore {
    package let api: WorkspaceAPI
    package let activity = WindowActivity()
    @ObservationIgnored private var retrySeconds = 0
    private let frame = UUID().uuidString
    package private(set) var instance = ""
    package var canSearchProject: Bool {
        !closed && !expired && offline == nil && !instance.isEmpty &&
        detail?.canReview == true && detail?.supportsProjectSearch == true
    }
    package private(set) var closed = false
    package private(set) var selection: UInt64 = 2
    package private(set) var snapshot: Snapshot?
    package private(set) var offline: String?
    package private(set) var restoredSnapshot = false
    package private(set) var connectionDetail: String?
    package private(set) var failedRoute: UInt64?
    package private(set) var expired = false
    package private(set) var busy = false
    package private(set) var gitBusy = false
    private var submitted: [UInt64: String] = [:]
    package var decisionDrafts: [UInt64: DecisionDraft] = [:]
    private var drafts: [UInt64: Draft] = [:]
    private var pendingSends: [UInt64: PendingSend] = [:]
    package private(set) var navigation = UUID()
    private var history = WorkspaceHistory()
    package var showSearch = false
    package var showJoin = false
    package var shareItem: Place?
    package var showRequests = false
    package var focusComposer = 0
    package var geometry = WorkspaceGeometry() {
        didSet { if geometry != oldValue { workspaceChanged?() } }
    }
    package var sidebarVisible: Bool {
        get { geometry.sidebarVisible }
        set { geometry.sidebarVisible = newValue }
    }
    package var detailsVisible: Bool {
        get { geometry.detailsVisible }
        set { geometry.detailsVisible = newValue }
    }
    package var compactDetails = false
    package var showFiles = false
    package struct PlanPane {
        package let id = UUID()
        package let document: UInt64
        package var source: Snapshot?
    }
    package private(set) var planPane: PlanPane?
    package var planReview: PlanReview?
    @ObservationIgnored package let planFocus = WorkspaceFocus()
    package var reviewSelected = false
    @ObservationIgnored package let conversationFocus = WorkspaceFocus()
    @ObservationIgnored package let reviewFocus = WorkspaceFocus()
    @ObservationIgnored package let detailsFocus = WorkspaceFocus()
    package var projectSearch: ProjectSearchMode?
    package var showChanges = false

    // The same space can contain several conversations. Keep the draft in
    // this window, bound to the exact project and checkout, never on disk.
    struct CommitProject: Hashable {
        let space: UInt64
        let folder: Data
        let instance: String
    }
    private(set) var commitMessages: [CommitProject: String] = [:]
    private var commitProject: CommitProject? {
        guard canUseLocalFiles, let state = detail, state.canReview, !state.folder.isEmpty else { return nil }
        return CommitProject(space: state.space?.id ?? state.selected, folder: state.folder.pathBytes, instance: instance)
    }
    package var commitMessage: String {
        get { commitProject.flatMap { commitMessages[$0] } ?? "" }
        set {
            guard let project = commitProject, !gitBusy, !reviewingClose else { return }
            commitMessages[project] = newValue.isEmpty ? nil : newValue
        }
    }

    func discardCommitMessages() { commitMessages.removeAll() }
    package var newSessionParent: Place?
    @ObservationIgnored package weak var window: NSWindow?
    @ObservationIgnored package var windowFrame: NSRect?
    package var sidebarFolded: Set<UInt64> = []
    package var conversationTextSize = ConversationTextSize.standard
    package var retryingSend: Bool { pendingSends[selection] != nil }
    package var pendingSend: PendingSend? {
        guard detail?.current?.canWrite == true, let pending = pendingSends[selection], !pending.detail.isEmpty else { return nil }
        return pending
    }

    package func dismissDelivery(_ id: String) {
        guard !busy, pendingSend?.id == id else { return }
        pendingSends[selection] = nil
        focusComposer += 1
    }
    package static let defaultOfflineRetrySeconds = 3
    package static let defaultOfflineHiddenFloorSeconds = 6
    package static let defaultOfflineMaxRetrySeconds = 15
    @ObservationIgnored package var offlineBackoffOverride: ((_ visible: Bool, _ attempt: Int) -> Duration)?
    @ObservationIgnored package var watcherRetryDelay: Duration?
    @ObservationIgnored private var poll: Task<Void, Never>?
    package var error: String?
    package var editor: DocumentDraft?
    package var editorSelected = false
    package var showingEditor: Bool { editorSelected && fileEditor != nil }
    package var editorFocused: Bool {
        guard showingEditor, let view = window?.firstResponder as? NSView, let editor = fileEditor else { return false }
        let scroll = editor.active.surface.scroll
        return view === scroll || view.isDescendant(of: scroll)
    }

    package func openFile(_ file: ProjectDraft) {
        guard !reviewingClose, !busy, canWatch(file) || (canSearchProject && file.readOnly &&
              selection == file.id && detail?.folder.pathBytes == file.folder.pathBytes) else { return }
        if let fileEditor {
            guard fileEditor.active.base.id == file.id, fileEditor.active.base.folder.pathBytes == file.folder.pathBytes,
                  !fileEditor.saving, fileEditor.review == nil else { return }
            fileEditor.open(file)
            revealEditor()
        } else {
            fileEditor = EditorTabs(file)
        }
    }

    package var fileEditor: EditorTabs? {
        didSet {
            oldValue?.watchFiles(nil)
            if fileEditor != nil { revealEditor() } else { editorSelected = false }
            if fileEditor == nil { restoreNotice = nil }
            fileEditor?.watchFiles(self)
            if let recovery, api.localOwner, snapshot?.who == 1 { fileEditor?.enableRecovery(recovery) }
            workspaceChanged?()
        }
    }
    @ObservationIgnored package var workspaceChanged: (() -> Void)?
    private var pendingLayout: WindowLayout?
    // Navigation and a layout fallback may outlive one another. Keep the
    // recovery identity until the right project actually reopens the files.
    private var pendingDrafts: [FileRecovery]
    package var recoverableFiles: [FileRecovery] {
        guard api.localOwner, let state = detail, state.who == 1, state.canReview,
              !restoring, fileEditor == nil, !expired, !closed, offline == nil else { return [] }
        return pendingDrafts.filter {
            $0.who == state.who && $0.selection == state.selected &&
            $0.folder.utf8.elementsEqual(state.folder.utf8) && $0.location.isProjectPath
        }
    }

    package func recoverFiles() {
        guard let recovery, let first = recoverableFiles.first, !editing else { return }
        // Another window may have saved or discarded the records meanwhile.
        let saved = recovery.restore([]).windows.first { $0.layout.editor?.group == first.group }
        guard let saved, saved.layout.who == first.who, saved.layout.selection == first.selection,
              saved.layout.editor?.folder.utf8.elementsEqual(first.folder.utf8) == true else {
            restoreNotice = "Couldn’t locate these recovery files. Check the recovery folder and try again."
            return
        }
        pendingLayout = saved.layout
        refreshGroup(first.group, copies: saved.drafts)
        restoring = true
        refresh()
    }
    private let recovery: DraftArchive?
    package private(set) var restoring = false
    package var canSkipRestore: Bool { pendingLayout != nil && (restoring || offline != nil) }

    private func refreshGroup(_ id: UUID, copies: [FileRecovery]) {
        pendingDrafts.removeAll { $0.group == id }
        pendingDrafts.append(contentsOf: copies)
    }
    package var restoreNotice: String?
    package var closeTabRequest = 0
    package var saveDocumentRequest = 0
    package var branchesRequest = 0
    package var branchesAvailable = false
    package var editing: Bool { editor != nil || fileEditor != nil }
    package private(set) var fileRevision = 0
    package var settings: SettingsNavigation?
    package var lastSettingsPage: SettingsPage?
    package private(set) var terminal: TerminalSession?
    @ObservationIgnored private var closing: Task<Void, Never>?

    package let messages: ConversationArchive?
    package let windowID: UUID
    @ObservationIgnored package var recoveryChanged: (() -> Void)?

    package var reviewingClose = false
    package var closeBlocked: Bool {
        busy || gitBusy || fileEditor?.saving == true || fileEditor?.review != nil || settingsPending
    }
    package var unsentDrafts: [UInt64: Draft] { drafts.filter { $0.value.hasContent } }
    package var unsentRequests: [UInt64: String] {
        guard let snapshot, !expired else { return [:] }
        return drafts.filter { id, draft in
            draft.audience.isRequest && draft.hasContent && snapshot.place(id)?.canWrite != true
        }.mapValues(\.text)
    }

    package func discardRequest(_ id: UInt64) {
        guard !busy, unsentRequests[id] != nil else { return }
        drafts[id] = nil
        pendingSends[id] = nil
    }

    package var recentPlaces: [UInt64] { history.recent }
    package var needsYouCount: UInt64 { snapshot?.needsYouCount ?? 0 }

    package func openRequest(_ item: Place) {
        if let route = snapshot?.reviewRoutes.first(where: { $0.place.id == item.id }) {
            openReview(route)
        }
    }

    package func openReview(_ route: ReviewRoute) {
        guard canUseWorkSurface, offline == nil, let current = snapshot?.reviewRoutes.first(where: { $0.id == route.id }),
              route.decision == current.decision else { return }
        showRequests = false
        if fileEditor != nil {
            if current.place.id == selection {
                switchPane(toReview: false)
                focusComposer += 1
            } else {
                openConnection?(WorkspaceConnection(api: api, destination: current.place.id))
            }
            return
        }
        visit(.init(id: current.place.id, event: current.event), direction: .visit, review: current)
    }

    // Keep editors and Git sheets (including their unsaved text) mounted.
    // The new window fetches its own current decision and turn before review.
    package func openToolReview(_ id: UInt64) {
        guard !closed, !expired, !reviewingClose, offline == nil,
              snapshot?.awaitingReview.contains(where: { $0.id == id && $0.needsToolReview }) == true else { return }
        openConnection?(WorkspaceConnection(api: api, destination: id))
    }

    package var hasUnsent: Bool {
        !pendingSends.isEmpty || drafts.values.contains { $0.hasContent } || !(messages?.copies(for: windowID).isEmpty ?? true)
    }

    package var unprotectedMessages: Bool {
        guard pendingSends.isEmpty, let messages, messages.enabled, messages.warning == nil else { return hasUnsent }
        let stored = messages.copies(for: windowID)
        return drafts.contains { id, draft in
            !draft.attachments.isEmpty || !draft.text.isEmpty && (stored[id] != ConversationCopy(draft) ||
                stored[id]?.text.utf8.elementsEqual(draft.text.utf8) != true)
        }
    }

    package func setConversationRecovery(_ enabled: Bool) {
        guard api.localOwner, snapshot?.who == 1, let messages else { return }
        messages.setEnabled(enabled)
        if enabled {
            updateConversationRecovery()
            recoveryChanged?()
        }
        messages.flush()
        workspaceChanged?()
    }

    package func updateConversationRecovery() {
        guard api.localOwner, snapshot?.who == 1, messages?.enabled == true else { return }
        for (item, value) in drafts { messages?.record(value, in: windowID, item: item) }
    }

    package func discardComposer() {
        guard !busy, !navigating else { return }
        pendingSends[selection] = nil
        draft = nil
    }

    package func discardMessages() {
        messages?.forget(windowID)
        drafts.removeAll()
        pendingSends.removeAll()
        decisionDrafts.removeAll()
    }

    private func restoreConversation(_ state: Snapshot) {
        guard api.localOwner, let messages, state.who == 1, messages.enabled else { return }
        messages.restrict(to: state)
        guard let item = state.current, item.canWrite, drafts[item.id] == nil,
              let copy = messages.copies(for: windowID)[item.id],
              copy.audience == .team || state.work else { return }
        var restored = Draft(state)
        restored.text = copy.text
        // The server checks it again, so a stale choice fails instead of changing.
        restored.chosen = copy.chosen
        restored.jevOptOut = true
        restored.audience = copy.audience
        // Never reconstruct a plan revision or grant approval on relaunch.
        restored.needsPlanReview = copy.planning
        restored.needsAttachmentReview = copy.hadAttachments == true
        drafts[item.id] = restored
    }

    package func openTerminal() {
        guard let state = detail, state.canReview, !closed, offline == nil else { return }
        if let terminal, !terminal.ended {
            terminal.focusRequest += 1
            return
        }
        closeTerminal()
        terminal = TerminalSession(api: api, id: state.selected, folder: state.folder, instance: instance)
        terminal?.workFocus.capture(selection, window: window)
        terminal?.setVisible(activity.visible)
    }

    package func returnFromTerminal() {
        guard let session = terminal else { return }
        session.maximised = false
        Task { @MainActor in
            await Task.yield()
            guard terminal === session, !closed, window?.attachedSheet == nil else { return }
            window?.makeFirstResponder(nil)
            session.workFocus.restore(selection)
            if window?.firstResponder === window { focusComposer += 1 }
        }
    }

    package func closeTerminal() {
        if let cleanup = terminal?.close() {
            let previous = closing
            closing = Task {
                await previous?.value
                await cleanup.value
            }
        }
        terminal = nil
    }

    @ObservationIgnored package var accountWindows: (() -> [WorkspaceStore])?
    @ObservationIgnored package var openConnection: ((WorkspaceConnection) -> Void)?

    package var canUseLocalFiles: Bool { api.localOwner && snapshot?.who == 1 && !expired && !closed }
    package var canConfigure: Bool { snapshot?.who == 1 && !busy && !closed && !expired && !reviewingClose && offline == nil }

    package func configure(_ command: Command) async throws {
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
            drafts[id]?.refreshSettings(model: command.model ?? "", thinking: command.thinking ?? "")
        }
        refresh()
    }

    package init(api: WorkspaceAPI, restoring layout: WindowLayout? = nil, recovery: DraftArchive? = nil,
         drafts: [FileRecovery] = [], messages: ConversationArchive? = nil) {
        let layout = api.localOwner ? layout : nil
        self.messages = api.localOwner ? messages : nil
        windowID = layout?.windowID ?? UUID()
        self.api = api
        self.recovery = api.localOwner ? recovery : nil
        pendingDrafts = api.localOwner && layout?.who == 1 ? drafts : []
        pendingLayout = layout
        if let layout, layout.who == 1 {
            geometry = layout.geometry?.clamped ?? WorkspaceGeometry()
            windowFrame = layout.frame
        }
        selection = layout?.selection ?? 2
    }

    package var windowLayout: WindowLayout {
        let preferences = geometry == WorkspaceGeometry() ? nil : geometry.clamped
        let position = api.localOwner && (snapshot?.who ?? 1) == 1 ? windowFrame : nil
        if var pendingLayout {
            if messages != nil { pendingLayout.windowID = windowID }
            pendingLayout.geometry = preferences
            pendingLayout.frame = position
            return pendingLayout
        }
        let editor = fileEditor?.active.base.id == selection ? fileEditor?.layout : nil
        return WindowLayout(who: snapshot?.who ?? 1, selection: history.current?.id ?? selection,
                            editor: editor, windowID: messages == nil ? nil : windowID,
                            geometry: preferences, frame: position)
    }

    package func skipRestore() {
        pendingLayout = nil
        restoring = false
        if offline != nil && snapshot == nil { selection = 2 }
        workspaceChanged?()
        refresh()
    }

    private func restore(_ layout: WindowLayout, state: Snapshot) async throws {
        guard api.localOwner, state.who == 1, let editor = layout.editor, state.selected == layout.selection, state.who == layout.who,
              state.canReview, !state.folder.isEmpty, state.folder.utf8.elementsEqual(editor.folder.utf8) else {
            pendingLayout = nil
            restoring = false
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
        let opened = Set(fileEditor?.tabs.map(\.path.pathBytes) ?? [])
        let consumed = Set(copies.filter { opened.contains($0.location.path.pathBytes) }.map(\.id))
        pendingDrafts.removeAll { consumed.contains($0.id) }
        let skipped = editor.tabs.filter { !opened.contains($0.path.pathBytes) }
        if let first = skipped.first {
            let more = skipped.count > 1 ? " and \(skipped.count - 1) more" : ""
            restoreNotice = "Couldn’t reopen \(first.path)\(more)."
        }
    }

    package var detail: Snapshot? { !navigating && selection != 0 && snapshot?.selected == selection ? snapshot : nil }
    package var draft: Draft? {
        get { navigating ? nil : drafts[selection] ?? detail.map(Draft.init) }
        set {
            guard !navigating, !expired, !closed else { return }
            drafts[selection] = newValue
            if snapshot?.who == 1 { messages?.record(newValue, in: windowID, item: selection) }
        }
    }

    package var navigating: Bool { history.pending != nil }
    package var revealedEvent: UInt64? { navigating ? nil : history.current?.event }
    package func followLatest() { history.clearEvent() }
    package var canNavigate: Bool { canUseWorkSurface && fileEditor == nil }
    package var canUseWorkSurface: Bool {
        !expired && !closed && editor == nil && fileEditor?.saving != true && fileEditor?.review == nil &&
            !reviewingClose && shareItem == nil && !showJoin &&
            !gitBusy && !restoring && !navigating
    }
    package var canGoBack: Bool { canNavigate && !history.back.isEmpty }
    package var canGoForward: Bool { canNavigate && !history.forward.isEmpty }
    package func goBack() {
        if canGoBack, let location = history.back.last { visit(location, direction: .back) }
    }
    package func goForward() {
        if canGoForward, let location = history.forward.last { visit(location, direction: .forward) }
    }
    package func goHome() {
        if canNavigate, let place = snapshot?.home { select(place.id) }
    }
    package func go(to hit: WorkspaceHit) {
        guard canNavigate, offline == nil else { return }
        if showSearch && snapshot?.place(hit.id)?.active != true { return }
        showSearch = false
        visit(.init(id: hit.id, event: hit.event == 0 ? nil : hit.event), direction: .visit)
    }

    package func select(_ id: UInt64) {
        guard !editing, !reviewingClose,
              id != selection || revealedEvent != nil else { return }
        visit(.init(id: id), direction: .visit)
    }

    private func visit(_ target: WorkspaceHistory.Location, direction: WorkspaceHistory.Direction,
                       review: ReviewRoute? = nil) {
        guard !expired, !closed, !gitBusy else { return }
        stayHere()
        error = nil
        showChanges = false
        showFiles = false
        planPane = nil
        reviewSelected = false
        compactDetails = false
        projectSearch = nil
        closeTerminal()
        pendingLayout = nil
        restoring = false
        if direction != .fallback { restoreNotice = nil }
        navigation = UUID()
        history.pending = .init(target: target, direction: direction, review: review)
        selection = target.id
        fileEditor?.watchFiles(nil)
        refresh()
    }

    // Reject a lost destination without copying the failed request into
    // history. A revoked selection falls back only to a currently visible row.
    private func accept(_ state: Snapshot) -> Bool {
        history.filter(state.rows)
        sidebarFolded.formIntersection(state.rows.lazy.filter(\.active).map(\.id))
        let event = history.pending?.target.event
        guard state.selected == selection, state.current?.active == true,
              history.pending?.review?.matches(state) != false,
              event == nil || state.events.contains(where: { $0.id == event }) else {
            if let editor = fileEditor, let recovery, api.localOwner, state.who == 1 {
                if editor.finishRecovery(discard: false) {
                    let copies = recovery.restore([]).windows.first { $0.layout.editor?.group == editor.id }
                    if let copies { refreshGroup(editor.id, copies: copies.drafts) }
                    fileEditor = nil
                } else {
                    restoreNotice = "Your project is unavailable. Copy your unsaved edits before closing."
                }
            }
            let fromVisit = history.pending?.direction == .visit || event != nil
            if history.pending?.direction == .fallback { history.clearEvent() }
            history.reject()
            let fallback = history.current?.id ?? state.home?.id
            if let fallback {
                visit(.init(id: fallback, event: history.current?.event), direction: .fallback)
            } else {
                selection = 0
                pendingLayout = nil
                restoring = false
                workspaceChanged?()
            }
            if fromVisit { error = "That item, message or review is no longer available." }
            return false
        }
        let moved = history.pending != nil
        history.accept(state.selected)
        if let revealedEvent, !state.events.contains(where: { $0.id == revealedEvent }) { followLatest() }
        if moved { workspaceChanged?() }
        return true
    }

    package func organize(_ action: PlaceAction, item: Place, name: String = "", folder: String = "", isolated: Bool = false) async throws {
        guard !busy, !navigating, !closed, offline == nil, !expired, let state = snapshot,
              let current = state.place(item.id), current.parent == item.parent, current.name.utf8.elementsEqual(item.name.utf8),
              current.allows(action, in: state) else {
            throw ClientError.rejected("This item or your access changed. Check the sidebar and try again.")
        }
        let command: Command
        switch action {
        case .createSpace:
            guard folder.isEmpty || state.who == 1 && api.localOwner && folder.hasPrefix("/") else {
                throw ClientError.rejected("Only the local owner can choose a project folder.")
            }
            guard !isolated || current.canShare else { throw ClientError.rejected("Only an Admin can create a private space.") }
            command = Command(op: "create", id: item.id, name: name, kind: "project", flag: isolated, folder: folder)
        case .rename: command = Command(op: "rename", id: item.id, name: name, text: item.name)
        case .pin, .unpin: command = Command(op: "pin", id: item.id, flag: action == .pin)
        case .archive, .restore: command = Command(op: "archive", id: item.id, flag: action == .archive)
        }
        let origin = navigation
        busy = true
        defer { busy = false; refresh() }
        do {
            let result = try await api.perform(command)
            if origin == navigation, action == .createSpace || action == .restore { select(result.id) }
        } catch ClientError.expired {
            expire()
            throw ClientError.expired
        }
    }

    @discardableResult
    package func close() -> Task<Void, Never>? {
        settings?.invalidate()
        closeTerminal()
        planPane = nil
        planReview = nil
        closed = true
        fileEditor?.watchFiles(nil)
        poll?.cancel()
        poll = nil
        return closing
    }

    package func setVisible(_ visible: Bool) {
        guard activity.visible != visible, !closed else { return }
        activity.visible = visible
        terminal?.setVisible(visible)
        if visible { refresh() }
    }

    // Only one read loop owns the selection. Cancelling also invalidates any
    // response already decoded when the user switches between conversations.
    package func stayHere() {
        failedRoute = nil
        if offline == nil { connectionDetail = nil }
    }

    package func retryConnection() {
        guard !expired, !closed, !navigating else { return }
        if let failedRoute, canNavigate { select(failedRoute) }
        else { refresh() }
    }

    package func refresh() {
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
            if failedRoute == nil { connectionDetail = nil }
            retrySeconds = 0
            if let (next, server) = result {
                if let terminal, !next.canReview || next.folder.pathBytes != terminal.folder.pathBytes ||
                    next.selected != terminal.id || instance != server { closeTerminal() }
                if let previous = snapshot?.who, next.who != previous {
                    clearAccount()
                    restoreNotice = "Account changed. Unsent drafts from the previous account were cleared."
                    history = WorkspaceHistory()
                    editor = nil
                    fileEditor = nil
                    showSearch = false
                }
                if snapshot == nil && next.who != 1 {
                    geometry = WorkspaceGeometry()
                    windowFrame = nil
                }
                if let pane = planPane, next.planDocument?.id != pane.document || instance != server {
                    closePlan()
                }
                if let settings, settings.account != next.who || settings.instance != server {
                    settings.invalidate()
                    lastSettingsPage = nil
                    restoreNotice = "The workspace changed. Reopen Settings to review this account."
                }
                instance = server
                if !next.canReview || snapshot?.folder.pathBytes != next.folder.pathBytes {
                    showFiles = false
                    projectSearch = nil
                    showChanges = false
                }
                if let parent = newSessionParent, next.place(parent.id)?.canWrite != true { newSessionParent = nil }
                restoredSnapshot = reconnecting
                snapshot = next
                settings?.clearUnavailableScope()
                if !api.localOwner && (!next.canReview || fileEditor?.active.base.folder.pathBytes != next.folder.pathBytes) {
                    fileEditor = nil
                }
                if let shareItem, next.place(shareItem.id)?.canShare != true { self.shareItem = nil }
                if submitted[next.selected] != next.pendingDecision?.id { submitted[next.selected] = nil }
                decisionDrafts = decisionDrafts.filter { id, draft in
                    next.place(id)?.needsToolReview == true &&
                        (id != next.selected || (draft.turn == next.live.turn && draft.id == next.pendingDecision?.id))
                }
                let writable = Set(next.rows.filter(\.canKeepDraft).map(\.id))
                let before = unsentDrafts.count
                drafts = drafts.filter { id, draft in
                    // A request contains only the sender’s own text. Keep it
                    // available to copy until the account itself signs out.
                    if draft.audience.isRequest { return draft.hasContent || writable.contains(id) }
                    return writable.contains(id) && (next.work || draft.audience == .team || !draft.text.isEmpty)
                }
                if !next.work {
                    for id in drafts.keys {
                        guard let draft = drafts[id], draft.audience.isAgent || draft.audience.duringTurn else { continue }
                        drafts[id] = draft.withoutMachineAccess(next)
                        pendingSends[id] = nil
                    }
                }
                for id in drafts.keys where drafts[id]?.attachments.isEmpty == false { drafts[id]?.checkDocuments(next) }
                pendingSends = pendingSends.filter { id, pending in
                    writable.contains(id) && drafts[id] != nil &&
                        (next.work || pending.draft.audience == .team || pending.draft.audience.isRequest) &&
                        pending.command.files?.contains(where: { file in
                            file.document.map { next.place($0) == nil } ?? false
                        }) != true
                }
                if let failedRoute, next.place(failedRoute) == nil { stayHere() }
                if before > unsentDrafts.count {
                    restoreNotice = "Access changed. Unsent drafts in conversations you can no longer write to were cleared."
                }
                if let draft = editor, next.place(draft.id) == nil {
                    editor = nil
                    restoreNotice = "Access to this item was removed. Its editor and unsaved draft were cleared."
                }
                restoreConversation(next)
                if pendingSends[next.selected] == nil {
                    drafts[next.selected]?.refreshSettings(model: next.model, thinking: next.thinking)
                }
                if !accept(next) { return navigating ? nil : .seconds(2) }
                if let pendingLayout { try await restore(pendingLayout, state: next) }
            }
            if result != nil || reconnecting { fileEditor?.watchFiles(self) }
            if !activity.visible { return .seconds(6) }
            if !editing && checklistContext != nil { return .milliseconds(550) }
            return detail?.current?.running == true || detail?.loading == true ? .milliseconds(240) : .milliseconds(1800)
        } catch {
            guard !Task.isCancelled else { return nil }
            restoring = false
            if case ClientError.expired = error { expire(); return nil }
            if navigating, let prior = history.current {
                failedRoute = selection
                history.reject()
                selection = prior.id
            }
            connectionDetail = diagnostic(error)
            offline = "Connection interrupted. Showing the last available update. New edits are unsaved."
            fileEditor?.watchFiles(nil)
            retrySeconds = min(Self.defaultOfflineMaxRetrySeconds, max(Self.defaultOfflineRetrySeconds, retrySeconds * 2))
            if let offlineBackoffOverride {
                return offlineBackoffOverride(activity.visible, retrySeconds)
            }
            return .seconds(activity.visible ? retrySeconds : max(Self.defaultOfflineHiddenFloorSeconds, retrySeconds))
        }
    }

    package func openAccepted(_ item: UInt64) {
        guard !closed, !expired, !editing else { return }
        if item == selection { refresh() }
        else { visit(.init(id: item), direction: .visit) }
    }

    private func sameAccount(_ other: WorkspaceStore) -> Bool {
        guard let state = snapshot, other.snapshot?.who == state.who else { return false }
        if api.origin == other.api.origin { return true }
        // Only a local launcher can vouch for a public alias. An instance
        // header on its own does not identify a different server.
        guard !instance.isEmpty, instance == other.instance else { return false }
        let local = api.localOwner ? self : other
        let remote = api.localOwner ? other : self
        guard local.api.localOwner, let host = local.snapshot?.publicHost, !host.isEmpty else { return false }
        return remote.api.origin == "https://" + host
    }

    package enum AccountAction {
        case reload, profile(String), link, revoke(AccountDevice), signOut(everywhere: Bool)
    }

    package struct AccountUpdate {
        package var devices: [AccountDevice]?
        package var link: WorkspaceLink?
        package var warning: String?
    }

    @ObservationIgnored private var changingAccount = false

    // Claim the account on the main actor before creating a task. Dismissal,
    // settings navigation and duplicate submissions see the same busy state.
    package func accountAction(_ action: AccountAction) -> Task<AccountUpdate, Error>? {
        guard !busy, !closed, !expired, !reviewingClose, offline == nil, let state = snapshot else { return nil }
        let windows = accountWindows?() ?? [self]
        guard !windows.contains(where: { $0.changingAccount && sameAccount($0) }) else {
            return Task { throw ClientError.rejected("Finish the account change in the other window first.") }
        }
        busy = true
        changingAccount = true
        return Task {
            defer { changingAccount = false; busy = false; refresh() }
            do {
                guard !closed, snapshot?.who == state.who else { throw ClientError.expired }
                var result = AccountUpdate()
                switch action {
                case .reload: break
                case .profile(let name):
                    _ = try await api.perform(Command(op: "profile", name: name))
                case .link:
                    result.link = try await api.issueLink(.login, id: state.who, stamp: nil, host: state.publicHost ?? "")
                case .revoke(let device):
                    try await revokeDevice(device)
                case .signOut(let everywhere):
                    try await signOut(everywhere: everywhere, windows: windows)
                    return result
                }
                guard !closed, snapshot?.who == state.who else { throw ClientError.expired }
                do { result.devices = try await api.devices() }
                catch ClientError.expired { throw ClientError.expired }
                catch {
                    if case .reload = action { throw error }
                    // A failed refresh must not discard a newly issued link
                    // or suggest repeating a successful account mutation.
                    result.warning = "Change saved. Reload the devices list. " + error.localizedDescription
                }
                return result
            } catch ClientError.expired {
                if !expired { expire() }
                throw ClientError.expired
            }
        }
    }

    private var settingsPending: Bool { settings?.dirty == true || settings?.blocked == true }

    private var readyForSignOut: Bool {
        !settingsPending && !hasUnsent && commitMessages.isEmpty && !editing && !gitBusy && !reviewingClose && !restoring && !navigating &&
            shareItem == nil && !showJoin && messages?.hasCopies != true
    }

    private func revokeDevice(_ device: AccountDevice) async throws {
        let id = device.id
        let devices = try await api.devices()
        guard !closed, !device.current, devices.contains(device) else {
            throw ClientError.rejected("The list of devices changed. Reload and review it again.")
        }
        if device.pending {
            _ = try await api.perform(Command(op: "revoke", id: id))
            return
        }
        let others = (accountWindows?() ?? []).filter { !$0.closed && $0.api !== api && sameAccount($0) }
        var affected = [WorkspaceStore]()
        for other in others {
            do {
                if try await other.api.devices().contains(where: { $0.id == id && $0.current }) { affected.append(other) }
            } catch ClientError.expired { other.expire() }
        }
        guard !closed, affected.allSatisfy({ !$0.busy && $0.readyForSignOut }) else {
            throw ClientError.rejected("Finish edits, settings and unsent drafts on that device before revoking it.")
        }
        affected.forEach { $0.reviewingClose = true }
        defer { affected.forEach { $0.reviewingClose = false } }
        _ = try await api.perform(Command(op: "revoke", id: id))
        affected.forEach { $0.expire() }
    }

    package func checkSignOut(everywhere: Bool) throws {
        _ = try signOutTargets(everywhere: everywhere, windows: accountWindows?() ?? [self])
    }

    private func signOutTargets(everywhere: Bool, windows: [WorkspaceStore]) throws -> [WorkspaceStore] {
        let targets = ([self] + windows.filter { $0 !== self && !$0.closed }).filter { other in
            other.api === api || (everywhere && sameAccount(other))
        }
        // A voluntary sign-out cannot bypass a draft or confirmation sheet
        // in another window. Keep all work intact if any window is blocked.
        guard targets.allSatisfy({ window in
            window.readyForSignOut && (window === self || !window.busy)
        }) else {
            throw ClientError.rejected("Finish open edits and settings, then send or discard unsent drafts in all affected windows before signing out.")
        }
        return targets
    }

    private func signOut(everywhere: Bool, windows: [WorkspaceStore]) async throws {
        let targets = try signOutTargets(everywhere: everywhere, windows: windows)
        targets.forEach { $0.reviewingClose = true }
        defer { targets.forEach { $0.reviewingClose = false } }
        do {
            _ = try await api.perform(Command(op: everywhere ? "logoutAll" : "logout"))
        } catch ClientError.expired {
            targets.filter { $0.api === api }.forEach { $0.expire() }
            throw ClientError.expired
        }
        for store in targets {
            store.expire()
            store.offline = "Signed out. Use an invitation or a one-use sign-in link to open another workspace."
        }
    }

    private func expire() {
        close()
        expired = true
        pendingLayout = nil
        pendingDrafts = []
        editor = nil
        fileEditor = nil
        history = WorkspaceHistory()
        showSearch = false
        showRequests = false
        shareItem = nil
        snapshot = nil
        clearAccount()
        offline = "Sign-in expired. Unauthorized drafts were cleared. Reopen Bloodwaffle to sign in again."
    }

    private func clearAccount() {
        connectionDetail = nil
        failedRoute = nil
        discardMessages()
        discardCommitMessages()
        if messages?.enabled == true { messages?.setEnabled(false) }
        pendingDrafts.removeAll()
        pendingLayout = nil
        submitted.removeAll()
        conversationFocus.reset()
        reviewFocus.reset()
        detailsFocus.reset()
        planFocus.reset()
        planReview = nil
        showRequests = false
        shareItem = nil
        newSessionParent = nil
        projectSearch = nil
        showChanges = false
        showFiles = false
        planPane = nil
        reviewSelected = false
        compactDetails = false
        geometry = WorkspaceGeometry()
        windowFrame = nil
        error = nil
        restoreNotice = nil
    }

    private func write(_ action: () async throws -> Void) async {
        guard !busy, !expired, !closed, !navigating, offline == nil else { return }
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

    package func create(name: String, in space: UInt64, isolated: Bool = false) async {
        let source = selection
        await write {
            let created = try await api.perform(Command(op: "create", id: space, name: name, kind: "session", flag: isolated))
            if selection == source { select(created.id) }
        }
    }

    // Coordinate local mutations across the workspace windows. Git still
    // owns the on-disk locks for operations from other clients.
    private static var gitProjects = Set<Data>()
    @ObservationIgnored package var otherGitDrafts: ((String) -> Bool)?

    package var canInsertReference: Bool {
        guard canUseLocalFiles, !closed, !busy, !reviewingClose, !retryingSend, offline == nil, showChanges,
              let state = detail, state.canReview, state.current?.kind == "session", state.current?.running == false,
              let draft, draft.audience.isAgent else { return false }
        return draft.text.utf8.count < 65536
    }

    @discardableResult
    package func insertReference(_ reference: GitReference) -> Bool {
        guard canInsertReference, reference.visit == navigation, var value = draft else { return false }
        if !value.text.isEmpty && !value.text.hasSuffix("\n") { value.text += "\n" }
        value.text += reference.text
        guard value.text.utf8.count <= 65536 else { return false }
        draft = value
        focusComposer += 1
        return true
    }

    package func hasGitDrafts(_ folder: String) -> Bool {
        fileEditor?.tabs.contains { $0.base.folder.utf8.elementsEqual(folder.utf8) && $0.dirty } == true ||
            otherGitDrafts?(folder) == true
    }

    private func authorizeGit(_ project: UInt64, _ folder: String) throws {
        guard api.localOwner, !closed, !expired, offline == nil, snapshot?.who == 1, selection == project,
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

    @ObservationIgnored package var stagingPrompt: (NSAlert) -> NSApplication.ModalResponse = { $0.runModal() }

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

    package func applyGit(_ request: GitRequest) async throws -> GitApplyResult {
        let folder = request.snapshot.root
        let project = commitProject
        try authorizeGit(request.project, folder)
        if case .toggle(let file) = request.action, !confirmStaging(file, in: request.snapshot) { return .cancelled }
        let result = try await withGit(request.project, folder) {
            let review = try await api.changes(id: request.project, folder: folder, kind: "local")
            try request.validate(review)
            try authorizeGit(request.project, folder)
            guard !hasGitDrafts(folder) else {
                throw ClientError.rejected("Save or close unsaved project drafts in all windows first.")
            }
            return try await GitRepository(request: request, api: api).apply()
        }
        if case .committed = result, case .commit(let text) = request.action, let project,
           commitMessages[project]?.utf8.elementsEqual(text.utf8) == true {
            commitMessages[project] = nil
        }
        return result
    }

    package func gitBranches(project: UInt64, folder: String) async throws -> GitSyncState {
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

    package func syncGit(_ request: GitSyncRequest) async throws -> GitSyncResult {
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

    package func canWatch(_ file: ProjectDraft) -> Bool {
        canUseLocalFiles && offline == nil && selection == file.id && detail?.canReview == true &&
        detail?.folder.utf8.elementsEqual(file.folder.utf8) == true
    }

    package func canSave(_ file: ProjectDraft) -> Bool {
        !file.readOnly && !busy && canWatch(file)
    }

    package func saveFile(_ file: ProjectDraft, text: String) async throws -> String {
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

    private var restoredRevision: (id: UInt64, version: UInt64)?
    package var waitingForRevision: Bool {
        guard let restoredRevision, let item = detail?.current else { return false }
        return item.id == restoredRevision.id && item.version < restoredRevision.version
    }

    @discardableResult
    package func restoreRevision(id: UInt64, from: UInt64, current: UInt64, text: String) async throws -> UInt64 {
        guard !busy, !closed, !expired, !editing, offline == nil, !waitingForRevision,
              let item = detail?.current, item.id == id, item.canEditSource, item.version == current,
              from > 0, from < current else {
            throw ClientError.rejected("The item or your edit access changed. Reopen History before restoring.")
        }
        busy = true
        defer { busy = false; refresh() }
        do {
            // Confirm the exact source still exists and use the version the
            // user reviewed as a server-side write precondition.
            let source = try await api.history(id: id, version: from)
            guard !closed, !expired, source.text.utf8.elementsEqual(text.utf8),
                  source.versions.last?.version == current, detail?.current?.id == id,
                  detail?.current?.canEditSource == true, detail?.current?.version == current else {
                throw ClientError.rejected("The item changed. Review its latest version before restoring.")
            }
            let answer = try await api.perform(Command(op: "edit", id: id, version: current, text: source.text))
            guard answer.id == id, let version = answer.version, version > current else { throw ClientError.malformed }
            restoredRevision = (id, version)
            return version
        } catch ClientError.expired {
            expire()
            throw ClientError.expired
        }
    }

    package func canSaveDocument(_ draft: DocumentDraft) -> Bool {
        guard draft.dirty, !busy, !closed, !expired, !reviewingClose, offline == nil,
              selection == draft.id, let current = detail?.current, draft.canSave(in: current),
              draft.isNew || current.version == draft.version, draft.text.utf8.count <= 262144 else { return false }
        return !draft.isNew || (!draft.name.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty &&
                                draft.name.utf8.count <= 160)
    }

    package func saveDocument(_ draft: DocumentDraft) async throws {
        guard !busy, !closed, !expired, offline == nil, selection == draft.id,
              let current = detail?.current, draft.canSave(in: current)
        else { throw ClientError.rejected("This item is unavailable for editing.") }
        guard draft.isNew || current.version == draft.version else {
            throw ClientError.rejected("Review the newer version before saving.")
        }
        guard !draft.isNew || (!draft.name.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty &&
                draft.name.utf8.count <= 160) else { throw ClientError.rejected("Choose a name for this item.") }
        guard draft.text.utf8.count <= 262144 else { throw ClientError.rejected("Source text is limited to 256 KiB.") }
        busy = true
        defer { busy = false; refresh() }
        do {
            let command = draft.isNew
                ? Command(op: "create", id: draft.id, name: draft.name, kind: draft.kind.rawValue, text: draft.text, flag: draft.isolated)
                : Command(op: "edit", id: draft.id, version: draft.version, text: draft.text)
            let result = try await api.perform(command)
            if selection == draft.id {
                if draft.isNew { visit(.init(id: result.id), direction: .visit) }
                else { snapshot = nil } // Hide superseded approval actions until the next state arrives.
            }
        } catch ClientError.expired {
            expire()
            throw ClientError.expired
        }
    }

    package var currentPlan: Snapshot? {
        guard !closed, offline == nil, let source = planPane?.source, detail?.containsPlan(source) == true else { return nil }
        return source
    }

    package func openPlan(_ action: PlanAction) {
        guard canUseWorkSurface, !busy, offline == nil, action.op == "open",
              detail?.actions.contains(action) == true, detail?.planDocument?.id == action.id else { return }
        conversationFocus.capture(selection, window: window)
        editorSelected = false
        showChanges = false
        showFiles = false
        planPane = PlanPane(document: action.id)
        reviewSelected = true
    }

    package func closePlan() {
        guard planPane != nil else { return }
        planPane = nil
        planReview = nil
        reviewSelected = false
    }

    package func readPlan() async throws {
        guard let pane = planPane, let session = detail, session.planDocument?.id == pane.document,
              !closed, offline == nil else { throw CancellationError() }
        let source: Snapshot
        do {
            source = try await api.reviewPlan(id: pane.document, instance: instance)
        } catch {
            guard !Task.isCancelled, planPane?.id == pane.id, detail?.revision == session.revision else {
                throw CancellationError()
            }
            planPane?.source = nil
            if case ClientError.expired = error { expire() }
            throw error
        }
        try Task.checkCancellation()
        guard planPane?.id == pane.id, detail?.revision == session.revision else { throw CancellationError() }
        guard source.revision >= session.revision, session.containsPlan(source) else {
            planPane?.source = nil
            refresh()
            throw ClientError.rejected("The plan changed. Review its latest version.")
        }
        planPane?.source = source
    }

    private var planScope: UUID { planPane?.id ?? navigation }
    private var planSource: Snapshot? { planPane == nil ? detail : currentPlan }

    package func reviewPlan(_ approval: RunApproval) {
        guard !busy, canUseWorkSurface, offline == nil, !waitingForRevision, planReview == nil,
              approval.plan != nil, approval.matches(planSource) else { return }
        planFocus.capture(selection, window: window)
        planReview = PlanReview(scope: planScope, server: instance, approval: approval)
    }

    package func matches(_ review: PlanReview) -> Bool {
        review.scope == planScope && review.server == instance && review.approval.matches(planSource)
    }

    package func confirmPlan(_ review: PlanReview) async {
        guard planReview?.id == review.id else { return }
        planReview = nil
        guard matches(review), canUseWorkSurface, !waitingForRevision else { return }
        await write {
            let approval = review.approval
            let source = try await api.reviewPlan(id: approval.target.document, instance: instance)
            guard canUseWorkSurface, offline == nil, matches(review), approval.matches(source),
                  source.who == detail?.who, source.revision >= (detail?.revision ?? 0) else {
                throw ClientError.rejected("The plan or its destination changed. Review it again.")
            }
            var command = try approval.command
            if source.supportsDecisions { command.decisions = true }
            if source.supportsRepeatChecks { command.repeatChecks = true }
            let result = try await api.perform(command)
            guard review.scope == planScope else { return }
            if planPane != nil { closePlan() }
            else if selection != result.id { select(result.id) }
        }
    }

    package func composePlan(_ action: PlanAction) {
        guard action.op == "compose", detail?.actions.contains(action) == true, var outgoing = draft else { return }
        outgoing.audience = .agent
        outgoing.plan = action
        outgoing.needsPlanReview = false
        outgoing.targetTurn = nil
        draft = outgoing
    }

    package func planAction(_ action: PlanAction) async {
        guard let state = detail, state.actions.contains(action), !editing, !waitingForRevision else {
            error = "The plan changed. Review its latest version."
            return
        }
        switch action.op {
        case "open": select(action.id)
        case "cancel-plan":
            await write {
                let result = try await api.perform(Command(op: action.op, id: action.id))
                if selection == state.selected { select(result.id) }
            }
        default: break
        }
    }

    package func chooseMode(_ mode: Audience) {
        guard let state = detail, var value = draft, !busy,
              mode == .team || (mode.isRequest ? state.canRequest : state.canReview),
              !mode.duringTurn || (state.current?.running == true && state.live.turn?.isEmpty == false) else { return }
        value.audience = mode
        value.targetTurn = mode.duringTurn ? state.live.turn : nil
        value.plan = nil
        value.needsPlanReview = false
        draft = value
        focusComposer += 1
    }

    package func canResend(_ entry: Entry) -> Bool {
        guard let state = detail, !busy, !closed, offline == nil, !reviewingClose, state.canReview,
              state.current?.running == false, entry.author == state.who,
              entry.kind == "steer" || entry.kind == "follow_up",
              entry.delivery == "unsent" || entry.delivery == "unconfirmed",
              draft?.hasContent == false, draft?.plan == nil, !retryingSend else { return false }
        return state.events.contains {
            $0.id == entry.id && $0.author == entry.author && $0.delivery == entry.delivery &&
            $0.kind == entry.kind && $0.text.utf8.elementsEqual(entry.text.utf8)
        }
    }

    package func editForResend(_ entry: Entry) {
        guard canResend(entry) else { return }
        chooseMode(entry.purpose == "inspect" ? .inspect : .agent)
        draft?.text = entry.text
    }

    package func stop(displayed: Snapshot) async {
        guard let state = detail, state.canReview, state.selected == displayed.selected,
              state.current?.running == true, displayed.current?.running == true,
              state.live.turn == displayed.live.turn else { return }
        await control(Command(op: "abort", id: state.selected, token: state.live.turn))
    }

    package func send(displayed: Snapshot? = nil, retryID: String? = nil) async {
        guard let state = detail, let item = state.current, item.canWrite, let outgoing = draft else { return }
        // A normal Send (including a delayed shortcut) must never replay a
        // request. Only an explicit review of this exact send can retry it.
        guard retryID == pendingSends[item.id]?.id else { return }
        if let displayed, !retryingSend {
            guard displayed.selected == item.id, displayed.who == state.who,
                  outgoing.audience == .team || (displayed.current?.running == item.running &&
                    displayed.live.turn == state.live.turn && displayed.modelCatalog == state.modelCatalog &&
                    displayed.jev?.stamp == state.jev?.stamp &&
                    displayed.folder.utf8.elementsEqual(state.folder.utf8) &&
                    displayed.effectiveModel(outgoing.selectedModel ?? displayed.model) == state.effectiveModel(outgoing.model) &&
                    displayed.effectiveThinking(outgoing.selectedThinking ?? displayed.thinking) == state.effectiveThinking(outgoing.thinking)) else {
                error = "The destination or active turn changed. Review it before sending."
                return
            }
        }
        let text = outgoing.text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard retryingSend || !text.isEmpty else { return }
        guard retryingSend || text.utf8.count <= 65536 else {
            error = "Enter up to 64 KiB of text."
            return
        }
        let origin = navigation
        await write {
            let pending: PendingSend
            if let existing = pendingSends[item.id] {
                pending = existing
            } else {
                let id = UUID().uuidString
                let request = try outgoing.submission(text: text, item: item, state: state, instance: instance, requestId: id)
                pending = PendingSend(id: id, command: request, draft: outgoing)
                pendingSends[item.id] = pending
            }
            let command = pending.command
            let answer: Answer
            do {
                answer = try await api.perform(command)
            } catch {
                // A transport failure or truncated reply leaves the result
                // unknown. Preserve the operation even if the run has ended.
                if case ClientError.expired = error { throw error }
                guard pendingSends[item.id]?.id == pending.id else { return }
                if case ClientError.rejected = error {
                    pendingSends[item.id] = nil
                    if origin == navigation { throw error }
                } else {
                    pendingSends[item.id]?.detail = diagnostic(error)
                }
                return
            }
            guard !closed, pendingSends[item.id]?.id == pending.id else { return }
            pendingSends[item.id] = nil
            guard let current = drafts[item.id], current == pending.draft,
                  current.text.utf8.elementsEqual(pending.draft.text.utf8) else { return }
            if command.files != nil {
                drafts[item.id]?.attachments = []
                drafts[item.id]?.attachmentTarget = nil
            }
            if command.op == "prompt" { drafts[item.id]?.jevOptOut = false }
            drafts[item.id]?.text = ""
            drafts[item.id]?.plan = nil
            // Stay read-only until the person picks a mode that can edit.
            if current.audience == .review { drafts[item.id]?.audience = .inspect }
            messages?.record(nil, in: windowID, item: item.id)
            guard origin == navigation, selection == item.id else { return }
            let destination = command.op == "message" || command.op == "request" ? answer.destination ?? 0 : answer.id
            if destination != 0 { select(destination) }
        }
    }

    // A second window can resolve a dialog while this window is reviewing it.
    // Only send the exact decision still on screen, once per server acknowledgment.
    package func canAnswer(_ review: ToolDecisionReview) -> Bool {
        review.matches(detail) && submitted[review.session] != review.id && !closed && !expired &&
            !reviewingClose && !busy && offline == nil
    }

    package func askJev(_ id: UInt64, batch: String) async {
        guard selection == id, detail?.jev?.direct == true, detail?.current?.running == false else { return }
        await write {
            var command = Command(op: "ask-jev", id: id, text: batch, purpose: "code")
            command.jevClient = true
            _ = try await api.perform(command)
        }
    }

    package func respond(in id: UInt64, to decision: Decision, allow: Bool, text: String = "", turn: String? = nil, custom: Bool = false, repeatCheck: Bool = false) async {
        guard let detail, let review = ToolDecisionReview(detail), review.session == id, review.decision == decision,
              review.decision.message.utf8.elementsEqual(decision.message.utf8),
              turn == nil || turn == review.turn, !allow || review.canSubmit, canAnswer(review) else { return }
        await write {
            var command = try Command.turn("dialog", id: id, turn: review.turn,
                                           name: decision.id, flag: allow, text: repeatCheck ? "" : text, repeatCheck: repeatCheck)
            if decision.method == "disclosure" {
                command.kind = allow ? "send-once" : "cancel"
                command.text = allow ? decision.message : ""
            } else if decision.method == "select" {
                command.kind = allow ? (custom ? "custom" : "answer") : "skip"
                command.flag = nil
            } else if !allow && detail.supportsDecisions {
                command.kind = "decline"
                command.text = text
            }
            _ = try await api.perform(command)
            decisionDrafts[id] = nil
            submitted[id] = decision.id
        }
    }

    package func approve(_ review: RunApproval) async {
        guard canUseWorkSurface, !waitingForRevision, review.matches(detail), selection == detail?.selected else {
            error = "The request, draft or session settings changed. Review again."
            return
        }
        let original = selection
        await write {
            var command = try review.command
            if detail?.supportsDecisions == true { command.decisions = true }
            if detail?.supportsRepeatChecks == true { command.repeatChecks = true }
            let result = try await api.perform(command)
            if selection == original && result.id != selection { select(result.id) }
        }
    }

    package func declineRequest(in id: UInt64, event: UInt64) async {
        guard selection == id, let state = detail, state.canReview,
              state.events.contains(where: { $0.id == event && $0.kind == "request" }) else { return }
        await control(Command(op: "dismiss", id: id, subject: event))
    }

    package func revokeRepeats(in id: UInt64, turn: String?, grant: String) async {
        guard let state = detail, state.selected == id, state.canReview, state.live.turn == turn,
              state.live.repeatGrant?.id == grant else { return }
        await write {
            _ = try await api.perform(Command.turn("revoke_repeat", id: id, turn: turn, name: grant))
        }
    }

    package func control(_ request: Command) async {
        guard request.id == selection, let state = detail, state.current?.canWrite == true else { return }
        if request.op == "abort" {
            guard state.canReview, state.current?.running == true,
                  request.token == nil || request.token == state.live.turn else { return }
            await write {
                _ = try await api.perform(Command.turn("abort", id: state.selected, turn: state.live.turn))
            }
        } else {
            await write { _ = try await api.perform(request) }
        }
    }

    package func openBrowser() async {
        guard let state = detail, let window = NSApp.keyWindow, NSApp.isActive, canNavigate else { return }
        let widget = state.current?.kind == "widget" ? state.current : nil
        let origin = navigation
        await write {
            let ticket = try await api.browserLogin(who: state.who, widget: widget)
            guard canNavigate, !Task.isCancelled, NSApp.isActive, window.isKeyWindow, window.attachedSheet == nil,
                  navigation == origin, detail?.who == state.who, detail?.selected == state.selected,
                  widget == nil || detail?.current?.version == widget?.version,
                  NSWorkspace.shared.open(ticket.url) else {
                _ = try? await api.perform(Command(op: "revoke", id: ticket.id))
                throw ClientError.rejected("The window changed or the browser couldn’t open. Review the current item and try again.")
            }
        }
    }
}

extension WorkspaceStore {
    // Capture the originating window and visit before presenting a sheet.
    // The front window may change while the chooser is open.
    package func chooseFiles(_ panel: NSSavePanel, inSheet: Bool = false,
                             allowed: (Snapshot) -> Bool = { $0.canReview },
                             present: (NSSavePanel, NSWindow) async -> [URL] = { panel, owner in
        guard await panel.beginSheetModal(for: owner) == .OK else { return [] }
        if let open = panel as? NSOpenPanel { return open.urls }
        return panel.url.map { [$0] } ?? []
    }) async throws -> [URL] {
        guard let window, let state = detail, allowed(state), !closed, !expired, !busy, !reviewingClose,
              offline == nil, !instance.isEmpty else { return [] }
        guard let owner = inSheet ? window.attachedSheet : window, owner.attachedSheet == nil else { return [] }
        let visit = navigation, server = instance, draftID = drafts[selection]?.id
        func current() -> Bool {
            guard self.window === window, !closed, !expired, !busy, !reviewingClose, offline == nil,
                  navigation == visit, instance == server, drafts[selection]?.id == draftID,
                  let detail, allowed(detail), detail.who == state.who, detail.selected == state.selected,
                  detail.current?.role == state.current?.role, detail.folder.pathBytes == state.folder.pathBytes else { return false }
            return inSheet ? window.attachedSheet === owner : owner.attachedSheet == nil
        }
        let urls = await present(panel, owner)
        guard !urls.isEmpty, current(), !Task.isCancelled else { return [] }
        // An occluded workspace may have missed a grant or project change.
        guard let (latest, instance) = try await api.read(id: state.selected, frame: frame, revision: 0, instance: ""),
              current(), !Task.isCancelled, instance == server, latest.who == state.who,
              latest.selected == state.selected, latest.current?.role == state.current?.role,
              latest.folder.pathBytes == state.folder.pathBytes,
              allowed(latest) else { return [] }
        return urls
    }

    package func attachmentTarget() throws -> AttachmentTarget {
        guard !busy, !closed, !expired, !reviewingClose, offline == nil, let state = detail,
              state.canReview, state.current?.running == false, var value = draft else {
            throw ClientError.rejected("Choose an idle, writable conversation to attach files.")
        }
        let target = AttachmentTarget(item: selection, window: windowID, draft: value.id,
                                      folder: state.folder, instance: instance)
        if let prior = value.attachmentTarget, !value.attachments.isEmpty, prior != target {
            throw ClientError.rejected("The project changed. Remove the earlier attachments first.")
        }
        if drafts[selection] == nil {
            value.attachmentTarget = target
            drafts[selection] = value
        }
        return target
    }

    private func append(_ item: PromptAttachment, to target: AttachmentTarget) throws {
        guard try attachmentTarget() == target, var value = draft else {
            throw ClientError.rejected("The draft changed. Choose the file again.")
        }
        try PromptAttachment.validate(value.attachments + [item])
        value.attachmentTarget = target
        value.attachments.append(item)
        if value.audience != .inspect && value.audience != .review {
            value.audience = .agent
        }
        value.targetTurn = nil
        draft = value
    }

    package func attachDocument(_ id: UInt64) throws {
        let target = try attachmentTarget()
        guard let row = detail?.place(id), row.active, row.kind == "document" else {
            throw ClientError.rejected("That document is no longer available.")
        }
        if draft?.attachments.contains(where: { $0.source == .document(id, row.version) }) == true { return }
        guard let size = row.documentBytes, size <= 262144 else {
            throw ClientError.rejected("Choose a shared document up to 256 KiB.")
        }
        try append(PromptAttachment(name: row.name, size: Int(size), source: .document(id, row.version)), to: target)
    }

    package func removeAttachment(_ id: UUID) {
        guard !busy, var value = draft else { return }
        value.attachments.removeAll { $0.id == id }
        if value.attachments.isEmpty { value.attachmentTarget = nil }
        draft = value
    }

    // Reserve slots before starting I/O and bytes before reading the open
    // descriptor. Completion updates only the draft that initiated the read,
    // even if another window navigates or this one changes its audience.
    private func updateImport(_ id: UUID, _ target: AttachmentTarget, size: Int, source: PromptAttachment.Source?) throws {
        guard !closed, target.window == windowID, var value = drafts[target.item], target.draft == value.id,
              let index = value.attachments.firstIndex(where: { $0.id == id && $0.pending }) else { throw CancellationError() }
        if let source {
            value.attachments[index].size = size
            value.attachments[index].source = source
            try PromptAttachment.validate(value.attachments)
        } else {
            value.attachments.remove(at: index)
            if value.attachments.isEmpty { value.attachmentTarget = nil }
        }
        drafts[target.item] = value
    }

    package func attachLocal(_ file: URL, to target: AttachmentTarget) async throws {
        let item = PromptAttachment(name: file.lastPathComponent, size: 0, source: .pending)
        try append(item, to: target)
        do {
            let bytes = try await LocalImport.read(file) { [self] size in
                try updateImport(item.id, target, size: size, source: .pending)
            }
            try updateImport(item.id, target, size: bytes.count, source: .local(bytes))
        } catch {
            try? updateImport(item.id, target, size: 0, source: nil)
            throw error
        }
    }

    package func attachProject(_ file: ProjectSelection) async throws {
        try file.check(self)
        let target = try attachmentTarget()
        let item = PromptAttachment(name: file.path, size: 0, source: .pending)
        try append(item, to: target)
        do {
            let info = try await api.files(id: file.id, path: file.path, folder: file.folder)
            guard !info.directory, info.root == file.root, let size = info.size, size <= LocalImport.limit else {
                throw ClientError.rejected("Choose a file up to 4 MiB in the current project.")
            }
            try updateImport(item.id, target, size: Int(size), source: .pending)
            let bytes = try await file.bytes(in: self)
            try PromptAttachment.validate(bytes)
            try updateImport(item.id, target, size: bytes.count, source: .project(file.path, file.root))
        } catch {
            try? updateImport(item.id, target, size: 0, source: nil)
            throw error
        }
    }
}

extension WorkspaceStore {
    package var checklistContext: Checklist.Context? {
        guard !closed, !expired, !instance.isEmpty, let state = detail,
              let item = state.current, item.active, state.isChecklist else { return nil }
        return Checklist.Context(id: item.id, source: item.version, who: state.who,
                                 server: instance, navigation: navigation)
    }

    package func changeChecklist(_ edit: Checklist.Change, in context: Checklist.Context,
                         visible: () -> Bool = { true }) async throws {
        let stale = ClientError.rejected("This checklist changed or is no longer visible. Review it and try again.")
        guard !busy, var state = detail else { throw stale }
        busy = true
        defer { busy = false; refresh() }
        do {
            // Replay the operation, never an old snapshot, and only on a
            // confirmed state conflict in the same live source revision.
            for attempt in 0..<4 {
                try Task.checkCancellation()
                guard checklistContext == context, canNavigate, !showRequests, !showSearch, offline == nil, visible(),
                      let data = state.data, let version = state.dataVersion, version > 0 else { throw stale }
                guard let updated = try Checklist(data: data).applying(edit) else { return }
                let command = Command(op: "widget-state", id: context.id, subject: context.source, version: version,
                                      text: updated, root: context.server)
                do {
                    let result = try await api.perform(command)
                    guard result.id == context.id, let next = result.version, next > version else { throw ClientError.malformed }
                    if checklistContext == context, (snapshot?.dataVersion ?? 0) < next {
                        snapshot?.data = updated
                        snapshot?.dataVersion = next
                    }
                    return
                } catch ClientError.widgetChanged {
                    try Task.checkCancellation()
                    guard attempt < 3, checklistContext == context, canNavigate, visible(),
                          let (fresh, server) = try await api.read(id: context.id, frame: frame, revision: 0, instance: ""),
                          context.matches(fresh, instance: server), let latest = fresh.dataVersion, latest > version else {
                        throw stale
                    }
                    state = fresh
                }
            }
        } catch ClientError.expired {
            expire()
            throw ClientError.expired
        }
    }
}
