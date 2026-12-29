import Foundation

struct Place: Decodable, Identifiable {
    let id, parent, role, updated, pending, version: UInt64
    let name, kind: String
    let active, running, pinned, archived: Bool

    var isSpace: Bool { kind == "project" || kind == "global" }
    var canWrite: Bool { active && role >= 2 && (isSpace || kind == "session") }
    var canCreateDocument: Bool { canWrite && role >= 3 }
    var canEditDocument: Bool { active && kind == "document" && role >= 2 }
    var icon: String {
        switch kind {
        case "global": "globe"
        case "project": "folder"
        case "document": "doc.text"
        case "widget": "square.grid.2x2"
        default: "bubble.left.and.bubble.right"
        }
    }
}

struct Entry: Decodable, Identifiable {
    let id, author, time: UInt64
    let name, kind, text, detail: String
    var date: Date { Date(timeIntervalSince1970: Double(time) / 1000) }
}

struct Decision: Decodable, Identifiable, Equatable {
    let id, title, reason, message, method: String
    let options: [String]
}

struct DocumentDraft: Identifiable, Equatable {
    let id: UInt64 // Parent for a new document, document itself for edits.
    var version: UInt64
    var name: String
    var text: String
    private var original: String

    init(id: UInt64, version: UInt64 = 0, name: String = "", text: String = "") {
        self.id = id
        self.version = version
        self.name = name
        self.text = text
        original = version == 0 ? "" : text
    }

    var isNew: Bool { version == 0 }
    var dirty: Bool { !original.utf8.elementsEqual(text.utf8) || (isNew && !name.isEmpty) }

    mutating func updateBase(_ latest: Snapshot, reload: Bool) {
        guard !isNew, latest.selected == id, let current = latest.current,
              current.canEditDocument, current.version >= version else { return }
        version = current.version
        original = latest.text
        if reload { text = latest.text }
    }
}

struct DocumentHistory: Decodable {
    struct Edition: Decodable {
        let version, time: UInt64
    }
    let versions: [Edition]
    let text: String
}

struct PlanAction: Decodable, Equatable {
    let op, label: String
    let id, subject, version: UInt64
}

struct Snapshot: Decodable {
    struct Live: Decodable {
        let partial, tool, progress: String
        let dialogs: [Decision]
    }
    struct Peer: Decodable, Identifiable {
        let id: UInt64
        let name: String
    }
    let revision, selected, who: UInt64
    let name, model, thinking, folder, text, status, modelError: String
    let work, failed, loading: Bool
    let rows: [Place]
    let actions: [PlanAction]
    var events: [Entry]
    let cursor: String?
    let append: Bool?
    let capabilities: [String]?
    var supportsProjectSearch: Bool { capabilities?.contains("project-search") == true }

    mutating func applyTranscript(previous: Snapshot?, instanceMatches: Bool) throws {
        guard append == true else { return }
        guard let previous, instanceMatches, selected != 0, selected == previous.selected,
              who == previous.who, work == previous.work, current?.role == previous.current?.role,
              previous.cursor?.isEmpty == false else { throw ClientError.malformed }
        var last = previous.events.last?.id ?? 0
        for event in events {
            guard event.id > last else { throw ClientError.malformed }
            last = event.id
        }
        events = events.isEmpty ? previous.events : previous.events + events
    }
    let models: [String]
    let live: Live
    let online: [Peer]
    var current: Place? { rows.first { $0.id == selected } }

    var canReview: Bool { work && current?.canWrite == true }
    var pendingDecision: Decision? {
        guard canReview, current?.running == true else { return nil }
        return live.dialogs.first
    }

    var people: [Peer] {
        var seen = Set<UInt64>()
        return online.filter { seen.insert($0.id).inserted }
    }

    // A session and its children share the same destination for New Session.
    var space: Place? {
        var node = current
        var seen = Set<UInt64>()
        while let place = node, !place.isSpace {
            guard seen.insert(place.id).inserted else { return nil }
            node = rows.first { $0.id == place.parent }
        }
        return node
    }
}

enum Audience: String, Codable {
    case agent = "Ask agent"
    case team = "Message team"
}

struct Draft: Equatable {
    var text = ""
    var plan: PlanAction?
    var needsPlanReview = false
    var audience: Audience
    var model, thinking: String

    init(_ state: Snapshot) {
        audience = state.work && !state.models.isEmpty ? .agent : .team
        model = state.model
        thinking = state.thinking
    }
}
