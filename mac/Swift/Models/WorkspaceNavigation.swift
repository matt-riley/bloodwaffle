import AppKit
import Observation

package struct WorkspaceHit: Decodable, Hashable {
    package let id, event: UInt64
    package let name, kind, snippet: String
    package init(id: UInt64, event: UInt64, name: String, kind: String, snippet: String) {
        self.id = id
        self.event = event
        self.name = name
        self.kind = kind
        self.snippet = snippet
    }
}

package enum PlaceAction: String, Identifiable {
    case createSpace = "New Space", rename = "Rename", pin = "Pin", unpin = "Unpin"
    case archive = "Archive", restore = "Restore"
    package var id: String { rawValue }
}

extension Place {
    package var canOrganize: Bool { id != 1 && active && role >= 3 }
    package var canCreateSpace: Bool { active && isSpace && role >= 3 }
    package var canKeepDraft: Bool { (isSpace || kind == "session") && role >= 2 }

    package func allows(_ action: PlaceAction, in state: Snapshot) -> Bool {
        switch action {
        case .createSpace: canCreateSpace
        case .rename, .archive: canOrganize
        case .pin: active && !pinned
        case .unpin: active && pinned
        case .restore: state.canRestore(self)
        }
    }
}

extension Snapshot {
    package static func writableScopes(_ rows: [Place], from selection: UInt64) -> [Place] {
        let byID = Dictionary(rows.map { ($0.id, $0) }, uniquingKeysWith: { first, _ in first })
        var scopes = [Place](), seen = Set<UInt64>()
        var id = selection
        while id != 0, seen.insert(id).inserted, let item = byID[id] {
            if item.canWrite { scopes.append(item) }
            id = item.parent
        }
        return scopes
    }

    package func place(_ id: UInt64) -> Place? { rows.first { $0.id == id } }

    package func canRestore(_ item: Place) -> Bool {
        item.id != 1 && item.archived && item.role >= 3 &&
            (item.parent == 0 || place(item.parent)?.active == true)
    }

    package var home: Place? {
        if let workspace = place(2), workspace.active { return workspace }
        return rows.first { $0.active && $0.isSpace } ?? rows.first { $0.active }
    }

    package func path(to item: Place) -> String {
        var names = [item.name]
        var parent = item.parent
        let byID = Dictionary(rows.map { ($0.id, $0) }, uniquingKeysWith: { first, _ in first })
        while parent != 0, let row = byID[parent], names.count < rows.count {
            names.append(row.name)
            parent = row.parent
        }
        return names.reversed().joined(separator: " › ")
    }
}

// An unshared parent ends the path. Only active rows from the current
// authenticated projection may contribute a name or a navigation target.
package struct WorkspaceLocation {
    package let path: [Place]
    package let activity: [Activity]

    package init(_ state: Snapshot?) {
        guard let state, let item = state.current, item.active else {
            path = []
            activity = []
            return
        }
        var ancestors = [item]
        var seen: Set<UInt64> = [item.id]
        var parent = item.parent
        while parent != 0, let row = state.place(parent), row.active, seen.insert(parent).inserted {
            ancestors.append(row)
            parent = row.parent
        }
        path = ancestors.reversed()
        activity = item.kind == "session" ? state.activity(for: item) : []
    }

    package var title: String { path.last?.name ?? "Workspace" }
    package var parent: String? { path.dropLast().last?.name }
    package var description: String { path.isEmpty ? title : path.map(\.name).joined(separator: " › ") }
}

// Store only server IDs. A history entry is committed after the destination
// and (for search hits) its exact event are present in an authenticated read.
package struct WorkspaceHistory {
    package struct Location: Equatable {
        package let id: UInt64
        package var event: UInt64?
    }
    package enum Direction { case back, forward, visit, fallback }
    package struct Visit {
        package let target: Location
        package let direction: Direction
        package var review: ReviewRoute? = nil
    }
    package private(set) var current: Location?
    package private(set) var recent: [UInt64] = []
    package private(set) var back: [Location] = []
    package private(set) var forward: [Location] = []
    package var pending: Visit?

    package mutating func filter(_ rows: [Place]) {
        let allowed = Set(rows.lazy.filter(\.active).map(\.id))
        recent.removeAll { !allowed.contains($0) }
        back.removeAll { !allowed.contains($0.id) }
        forward.removeAll { !allowed.contains($0.id) }
        if let current, !allowed.contains(current.id) { self.current = nil }
    }

    package mutating func accept(_ item: UInt64) {
        defer { pending = nil }
        let next = pending?.target ?? Location(id: item)
        guard next != current else { return }
        if let current {
            switch pending?.direction {
            case .back:
                if back.last == next { back.removeLast() }
                forward.append(current)
            case .forward:
                if forward.last == next { forward.removeLast() }
                back.append(current)
            case .visit:
                back.append(current)
                forward.removeAll()
            case .fallback, nil: break
            }
        }
        self.current = next
        recent.removeAll { $0 == next.id }
        recent.insert(next.id, at: 0)
        if recent.count > 20 { recent.removeLast() }
        if back.count > 100 { back.removeFirst() }
        if forward.count > 100 { forward.removeFirst() }
    }

    package mutating func reject() {
        if let target = pending?.target {
            back.removeAll { $0 == target }
            forward.removeAll { $0 == target }
        }
        pending = nil
    }

    package mutating func clearEvent() { current?.event = nil }
    package init() {}
}

@MainActor @Observable
package final class WorkspaceSearch {
    package var query = ""
    package var hits: [WorkspaceHit] = []
    package var pending = false
    package var error: String?
    private var generation = UUID()

    package func cancel() {
        generation = UUID()
        hits = []
        error = nil
        pending = false
    }

    package func update(_ text: String, api: WorkspaceAPI) async {
        cancel()
        query = text
        let request = generation
        pending = true
        defer { if request == generation { pending = false } }
        do {
            try await Task.sleep(for: .milliseconds(130))
            let results = try await api.search(text)
            guard request == generation, !Task.isCancelled else { return }
            hits = results
        } catch {
            if request == generation && !Task.isCancelled { self.error = error.localizedDescription }
        }
    }
    package init() {}
}

// A command always targets the foreground workspace. The file editor owns
// its own ⌘[ and ⌘] while it is presented.
package enum WorkspaceCommand: Int, CaseIterable {
    case back, forward, home, reload, search, sidebar
    case details, files, changes, share, requests, quickOpen, projectSearch, focusEditor, terminal
    case newSession, newDocument, checklist, widget
    case save, saveAll, branches

    package var shortcut: (title: String, key: String) {
        switch self {
        case .back: ("Back", "[")
        case .forward: ("Forward", "]")
        case .home: ("Home", "0")
        case .reload: ("Reload", "r")
        case .search: ("Search Workspace…", "k")
        case .sidebar: ("Toggle Sidebar", "s")
        case .details: ("Toggle Details", "i")
        case .files: ("Toggle Files", "e")
        case .changes: ("Changes", "g")
        case .share: ("Share…", "")
        case .requests: ("Needs you…", "")
        case .quickOpen: ("Quick Open…", "p")
        case .projectSearch: ("Search Project…", "f")
        case .focusEditor: ("Focus Editor", "e")
        case .terminal: ("Open Terminal", "`")
        case .newSession: ("New Session…", "n")
        case .newDocument: ("New Document…", "d")
        case .checklist: ("Shared Checklist…", "")
        case .widget: ("Custom HTML…", "")
        case .save: ("Save", "s")
        case .saveAll: ("Save All", "s")
        case .branches: ("Branches & Sync", "b")
        }
    }

    package var modifiers: NSEvent.ModifierFlags {
        switch self {
        case .sidebar: [.control, .command]
        case .details, .focusEditor, .saveAll: [.option, .command]
        case .files, .changes, .branches, .projectSearch, .newSession, .newDocument: [.shift, .command]
        case .terminal: .control
        default: .command
        }
    }

    package var modifierSymbols: String {
        guard !shortcut.key.isEmpty else { return "" }
        return (modifiers.contains(.control) ? "⌃" : "") +
            (modifiers.contains(.option) ? "⌥" : "") +
            (modifiers.contains(.shift) ? "⇧" : "") +
            (modifiers.contains(.command) ? "⌘" : "")
    }

    package var shortcutHint: String { modifierSymbols + shortcut.key.uppercased() }

    @MainActor package func label(in store: WorkspaceStore) -> String {
        switch self {
        case .details: store.showingDetails ? "Hide Details" : "Show Details"
        case .files:
            !store.showingEditor && store.showFiles && (store.reviewSelected || store.placement.review > 0)
                ? "Return to Conversation" : "Show Files"
        case .terminal:
            if let session = store.terminal {
                session.focused || session.maximised ? "Return to Work" : "Focus Terminal"
            } else { "Open Terminal" }
        case .sidebar: store.sidebarVisible ? "Hide Sidebar" : "Show Sidebar"
        default: shortcut.title
        }
    }

    @MainActor package func enabled(in store: WorkspaceStore, fromSearch: Bool = false) -> Bool {
        if self == .save, let draft = store.editor {
            return store.canSaveDocument(draft)
        }
        guard store.canUseWorkSurface, !store.showSearch || fromSearch, !store.showRequests,
              store.projectSearch == nil, store.newSessionParent == nil, store.error == nil else { return false }
        if let editor = store.fileEditor {
            switch self {
            case .back: return store.editorFocused && editor.canGoBack
            case .forward: return store.editorFocused && editor.canGoForward
            case .focusEditor: return true
            case .save: return store.editorFocused && editor.active.canSave(store)
            case .saveAll: return store.editorFocused && editor.tabs.contains { $0.canSave(store) }
            case .branches: break
            case .files, .changes, .requests, .quickOpen, .projectSearch, .sidebar, .details, .terminal, .reload: break
            default: return false
            }
        }
        switch self {
        case .focusEditor, .save, .saveAll: return false
        case .branches: return store.showChanges && store.branchesAvailable && store.canConfigure && store.terminal?.maximised != true
        case .back: return store.canGoBack
        case .forward: return store.canGoForward
        case .home: return store.snapshot?.home != nil
        case .search: return !fromSearch && store.offline == nil && store.snapshot != nil
        case .reload, .sidebar: return true
        case .details: return store.snapshot != nil
        case .files: return store.detail?.canReview == true
        case .changes: return store.detail?.canReview == true && store.offline == nil
        case .share: return store.detail?.current?.canShare == true && !store.busy && store.offline == nil
        case .requests: return store.needsYouCount > 0
        case .quickOpen, .projectSearch: return store.canSearchProject && !store.busy
        case .terminal: return store.terminal != nil || (store.detail?.canReview == true && store.offline == nil)
        case .newSession: return store.detail?.space?.canWrite == true && !store.busy && store.offline == nil
        case .newDocument, .checklist, .widget:
            return store.detail?.current?.canCreateDocument == true && !store.busy && store.offline == nil
        }
    }

    @MainActor package func perform(in store: WorkspaceStore) {
        guard enabled(in: store) else { return }
        // A work command must never focus a pane behind the full terminal.
        switch self {
        case .focusEditor, .files, .changes, .quickOpen, .projectSearch:
            store.terminal?.maximised = false
        default: break
        }
        if let editor = store.fileEditor, store.editorFocused {
            switch self {
            case .back, .forward: editor.travel(backwards: self == .back); return
            case .reload: Task { await editor.checkFiles(store) }; return
            default: break
            }
        }
        switch self {
        case .focusEditor: store.revealEditor()
        case .back: store.goBack()
        case .forward: store.goForward()
        case .home: store.goHome()
        case .reload: store.refresh()
        case .search: store.showSearch = true
        case .sidebar: store.sidebarVisible.toggle()
        case .details: store.toggleDetails()
        case .files: store.toggleFiles()
        case .changes: store.openChanges()
        case .branches: store.branchesRequest += 1
        case .save, .saveAll:
            if let editor = store.fileEditor, store.editor == nil {
                let active = editor.active
                Task {
                    guard store.fileEditor === editor, editor.active === active, enabled(in: store) else { return }
                    await editor.save(store, all: self == .saveAll)
                }
            } else { store.saveDocumentRequest += 1 }
        case .share: store.shareItem = store.detail?.current
        case .requests: store.showRequests = true
        case .quickOpen: store.projectSearch = .files
        case .projectSearch: store.projectSearch = .text
        case .terminal:
            if let session = store.terminal {
                if session.focused || session.maximised { store.returnFromTerminal() }
                else {
                    session.workFocus.capture(store.selection, window: store.window)
                    session.focusRequest += 1
                }
            } else { store.openTerminal() }
        case .newSession: store.newSessionParent = store.detail?.space
        case .newDocument: store.editor = DocumentDraft(id: store.selection)
        case .checklist, .widget:
            store.editor = DocumentDraft(id: store.selection, kind: .widget, text: self == .checklist ? Checklist.html : "")
        }
    }
}
