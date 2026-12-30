import Foundation

enum SearchInput: Equatable {
    case recent, commands(String), places(String)

    var match: String {
        switch self {
        case .recent: ""
        case .commands(let text), .places(let text): text
        }
    }

    func summary(_ visible: Int, returned: Int) -> String {
        let noun: String
        switch self {
        case .recent: noun = "recent place"
        case .commands: noun = "command"
        case .places: noun = "result"
        }
        let count = "\(visible) " + noun + (visible == 1 ? "" : "s")
        // The server caps hits before the client filters out stale grants.
        if case .places = self, returned == 100 { return count + " · First 100 matches only" }
        return count
    }

    init(_ input: String) {
        let text = input.trimmingCharacters(in: .whitespacesAndNewlines)
        if text.isEmpty {
            self = .recent
        } else if text.hasPrefix(">") {
            self = .commands(text.dropFirst().trimmingCharacters(in: .whitespacesAndNewlines))
        } else {
            self = .places(text.hasPrefix("\\>") ? String(text.dropFirst()) : text)
        }
    }
}

// A reordered result must retain its identity. If the selected result
// disappears, require a new selection before Return can open anything.
struct SearchSelection<ID: Hashable> {
    private var selected: ID?

    func current(in ids: [ID]) -> ID? {
        guard let selected else { return ids.first }
        return ids.contains(selected) ? selected : nil
    }

    mutating func markInitial(in ids: [ID]) {
        if selected == nil { selected = ids.first }
    }

    mutating func move(_ step: Int, in ids: [ID]) {
        guard !ids.isEmpty else { return }
        guard let selected = current(in: ids), let index = ids.firstIndex(of: selected) else {
            self.selected = ids.first
            return
        }
        self.selected = ids[min(ids.count - 1, max(0, index + step))]
    }
}

struct ProjectSearchID: Hashable {
    let path: String
    let line: Int?

    static func == (lhs: Self, rhs: Self) -> Bool {
        lhs.line == rhs.line && lhs.path.utf8.elementsEqual(rhs.path.utf8)
    }

    func hash(into hasher: inout Hasher) {
        hasher.combine(Data(path.utf8))
        hasher.combine(line)
    }

    var subtitle: String {
        let parent = (path as NSString).deletingLastPathComponent
        if let line { return parent.isEmpty ? "Line \(line)" : "\(parent) · Line \(line)" }
        return parent.isEmpty ? "Project folder" : parent
    }
}
