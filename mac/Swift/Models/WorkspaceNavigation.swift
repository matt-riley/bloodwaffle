import Foundation
import Observation

struct WorkspaceHit: Decodable, Hashable {
    let id, event: UInt64
    let name, kind, snippet: String
}

enum PlaceAction: String, Identifiable {
    case createSpace = "New Space", rename = "Rename", pin = "Pin", unpin = "Unpin"
    case archive = "Archive", restore = "Restore"
    var id: String { rawValue }
}

extension Place {
    var canOrganize: Bool { id != 1 && active && role >= 3 }
    var canCreateSpace: Bool { active && isSpace && role >= 3 }
    var canKeepDraft: Bool { (isSpace || kind == "session") && role >= 2 }

    func allows(_ action: PlaceAction, in state: Snapshot) -> Bool {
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
    static func writableScopes(_ rows: [Place], from selection: UInt64) -> [Place] {
        let byID = Dictionary(rows.map { ($0.id, $0) }, uniquingKeysWith: { first, _ in first })
        var scopes = [Place](), seen = Set<UInt64>()
        var id = selection
        while id != 0, seen.insert(id).inserted, let item = byID[id] {
            if item.canWrite { scopes.append(item) }
            id = item.parent
        }
        return scopes
    }

    func place(_ id: UInt64) -> Place? { rows.first { $0.id == id } }

    func canRestore(_ item: Place) -> Bool {
        item.id != 1 && item.archived && item.role >= 3 &&
            (item.parent == 0 || place(item.parent)?.active == true)
    }

    var home: Place? {
        if let workspace = place(2), workspace.active { return workspace }
        return rows.first { $0.active && $0.isSpace } ?? rows.first { $0.active }
    }

    func path(to item: Place) -> String {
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

// Store only server IDs. A history entry is committed after the destination
// and (for search hits) its exact event are present in an authenticated read.
struct WorkspaceHistory {
    struct Location: Equatable {
        let id: UInt64
        var event: UInt64?
    }
    enum Direction { case back, forward, visit, fallback }
    struct Visit {
        let target: Location
        let direction: Direction
    }
    private(set) var current: Location?
    private(set) var back: [Location] = []
    private(set) var forward: [Location] = []
    var pending: Visit?

    mutating func filter(_ rows: [Place]) {
        let allowed = Set(rows.lazy.filter(\.active).map(\.id))
        back.removeAll { !allowed.contains($0.id) }
        forward.removeAll { !allowed.contains($0.id) }
        if let current, !allowed.contains(current.id) { self.current = nil }
    }

    mutating func accept(_ item: UInt64) {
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
        if back.count > 100 { back.removeFirst() }
        if forward.count > 100 { forward.removeFirst() }
    }

    mutating func reject() {
        if let target = pending?.target {
            back.removeAll { $0 == target }
            forward.removeAll { $0 == target }
        }
        pending = nil
    }

    mutating func clearEvent() { current?.event = nil }
}

@MainActor @Observable
final class WorkspaceSearch {
    var query = ""
    var hits: [WorkspaceHit] = []
    var pending = false
    var error: String?
    var index = 0
    private var generation = UUID()

    func cancel() {
        generation = UUID()
        hits = []
        error = nil
        pending = false
        index = 0
    }

    func update(_ text: String, api: WorkspaceAPI) async {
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
}

// A command always targets the foreground workspace. The file editor owns
// its own ⌘[ and ⌘] while it is presented.
enum WorkspaceCommand: Int, CaseIterable {
    case back, forward, home, reload, search, sidebar

    var shortcut: (title: String, key: String) {
        switch self {
        case .back: ("Back", "[")
        case .forward: ("Forward", "]")
        case .home: ("Home", "0")
        case .reload: ("Reload", "r")
        case .search: ("Search Workspace…", "k")
        case .sidebar: ("Toggle Sidebar", "s")
        }
    }

    @MainActor func enabled(in store: WorkspaceStore) -> Bool {
        guard store.canNavigate, !store.showSearch, store.error == nil else { return false }
        switch self {
        case .back: return store.canGoBack
        case .forward: return store.canGoForward
        case .home: return store.snapshot?.home != nil
        case .search: return store.offline == nil && store.snapshot != nil
        case .reload, .sidebar: return true
        }
    }

    @MainActor func perform(in store: WorkspaceStore) {
        guard enabled(in: store) else { return }
        switch self {
        case .back: store.goBack()
        case .forward: store.goForward()
        case .home: store.goHome()
        case .reload: store.refresh()
        case .search: store.showSearch = true
        case .sidebar: store.sidebarVisible.toggle()
        }
    }
}
