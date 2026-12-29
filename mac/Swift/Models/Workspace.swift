import Foundation

struct Place: Decodable, Identifiable {
    let id, parent, role, updated, pending, version: UInt64
    let name, kind: String
    let active, running, pinned: Bool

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

struct DocumentDraft: Identifiable {
    let id: UInt64 // Parent for a new document, document itself for edits.
    var version: UInt64 = 0
    var name = ""
    var text = ""
    var isNew: Bool { version == 0 }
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
        while let place = node, !place.isSpace {
            node = rows.first { $0.id == place.parent }
        }
        return node
    }
}

enum Audience: String {
    case agent = "Ask agent"
    case team = "Message team"
}

struct Draft: Equatable {
    var text = ""
    var plan: PlanAction?
    var audience: Audience
    var model, thinking: String

    init(_ state: Snapshot) {
        audience = state.work && !state.models.isEmpty ? .agent : .team
        model = state.model
        thinking = state.thinking
    }
}
