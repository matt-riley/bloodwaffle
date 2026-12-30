import Foundation

struct Place: Decodable, Identifiable {
    let id, parent, role, updated, pending, version: UInt64
    let name, kind: String
    let active, running, pinned, archived: Bool
    var documentBytes: UInt64?
    var isolated: Bool?
    var pendingEvent: UInt64?
    var awaitingTool: Bool?
    var needsToolReview: Bool { canWrite && running && awaitingTool == true }
    var canShare: Bool { active && role == 4 }

    var isSpace: Bool { kind == "project" || kind == "global" }
    var canWrite: Bool { active && role >= 2 && (isSpace || kind == "session") }
    var canCreateDocument: Bool { canWrite && role >= 3 }
    var canEditDocument: Bool { active && kind == "document" && role >= 2 }
    var canEditSource: Bool { canEditDocument || (active && kind == "widget" && role >= 2) }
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
    var delivery: String?
    var deliveryTitle: String? {
        switch delivery {
        case "queued": "Queued"
        case "sending": "Sending"
        case "sent": "Sent"
        case "unsent": "Unsent"
        case "unconfirmed": "Delivery unconfirmed"
        default: nil
        }
    }
    var date: Date { Date(timeIntervalSince1970: Double(time) / 1000) }
}

struct Decision: Decodable, Identifiable, Equatable {
    let id, title, reason, message, method: String
    let options: [String]
}

struct DocumentDraft: Identifiable, Equatable {
    enum Kind: String { case document, widget }
    let id: UInt64 // Parent on creation, item on edit.
    let kind: Kind
    var isWidget: Bool { kind == .widget }
    var untitled: String { isWidget ? "Untitled widget" : "Untitled document" }
    var version: UInt64
    var name: String
    var text: String
    var isolated = false
    private var original: String

    init(id: UInt64, kind: Kind = .document, version: UInt64 = 0, name: String = "", text: String = "") {
        self.kind = kind
        self.id = id
        self.version = version
        self.name = name
        self.text = text
        original = version == 0 ? "" : text
    }

    var isNew: Bool { version == 0 }
    var dirty: Bool { !original.utf8.elementsEqual(text.utf8) || (isNew && (!name.isEmpty || isolated)) }

    func canSave(in place: Place) -> Bool {
        guard place.id == id else { return false }
        if isNew { return place.canCreateDocument && (!isolated || place.canShare) }
        return place.kind == kind.rawValue && place.canEditSource
    }

    mutating func updateBase(_ latest: Snapshot, reload: Bool) {
        guard !isNew, latest.selected == id, let current = latest.current,
              canSave(in: current), current.version >= version else { return }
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
    struct RunFiles: Decodable {
        let folder: String
        let paths: [String]
        let partial: Bool
    }
    let lastRun: RunFiles?
    struct Live: Decodable {
        let partial, tool, progress: String
        var turn: String?
        let dialogs: [Decision]
        let approvalMs: UInt64?
        private let received = ContinuousClock.now
        private enum CodingKeys: String, CodingKey { case partial, tool, progress, turn, dialogs, approvalMs }

        var approvalSeconds: Int? {
            guard let approvalMs, !dialogs.isEmpty else { return nil }
            let elapsed = received.duration(to: .now)
            let left = Duration.milliseconds(approvalMs) - elapsed
            return max(0, Int((left + .milliseconds(999)).components.seconds))
        }
    }
    struct Peer: Decodable, Identifiable {
        let id: UInt64
        let name: String
    }
    let revision, selected, who: UInt64
    let publicHost: String?
    var data: String?
    var dataVersion: UInt64?
    var isChecklist: Bool {
        current?.kind == "widget" && text.utf8.elementsEqual(Checklist.html.utf8)
    }
    let name, model, thinking, folder, status, modelError: String
    private(set) var text: String
    let work, failed, loading: Bool
    let syncPending: Bool?
    var storageWarning: String? {
        if syncPending == true { return "Waiting for disk sync. Changes are visible. Do not repeat them." }
        return failed ? "Changes could not be saved to disk." : nil
    }
    private(set) var rows: [Place]
    let partialRows, unchangedContent: Bool?
    let actions: [PlanAction]
    let approval: ApprovalTarget?
    var events: [Entry]
    let cursor: String?
    let append: Bool?
    let capabilities: [String]?
    var supportsProjectSearch: Bool { capabilities?.contains("project-search") == true }

    // Merge only the projection held by this window. A full response replaces
    // the tree, including items removed by a grant or server change.
    mutating func applyProjection(previous: Snapshot?, instanceMatches: Bool) throws {
        if partialRows == true {
            guard let previous, instanceMatches, revision > previous.revision,
                  who == previous.who, work == previous.work, selected == previous.selected
            else { throw ClientError.malformed }
            if rows.isEmpty {
                rows = previous.rows
            } else {
                var updates: [UInt64: Place] = [:]
                for row in rows {
                    guard row.role > 0, updates.updateValue(row, forKey: row.id) == nil
                    else { throw ClientError.malformed }
                }
                rows = try previous.rows.map { old in
                    guard let next = updates.removeValue(forKey: old.id) else { return old }
                    guard next.parent == old.parent, next.kind == old.kind, next.role == old.role
                    else { throw ClientError.malformed }
                    return next
                }
                // New sessions have monotonically increasing IDs.
                rows.append(contentsOf: updates.values.sorted { $0.id < $1.id })
            }
        }
        if unchangedContent == true {
            guard let previous, partialRows == true, append == true, cursor == previous.cursor,
                  let item = current, item.kind == "document", item.version == previous.current?.version,
                  text.isEmpty else { throw ClientError.malformed }
            text = previous.text
        }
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
    let modelOptions: [ModelOptions]?
    let modelCatalog, inheritedModel, inheritedThinking: String?
    let missingDefault: Bool?
    let usage: ModelUsage?
    let live: Live
    let online: [Peer]
    var current: Place? { rows.first { $0.id == selected } }

    var canRequest: Bool { !work && current?.kind == "session" && current?.canWrite == true }
    var awaitingReview: [Place] {
        work ? rows.filter { $0.canWrite && $0.kind == "session" && ($0.pending > 0 || $0.needsToolReview) }
            .sorted { $0.needsToolReview == $1.needsToolReview ? $0.updated > $1.updated : $0.needsToolReview } : []
    }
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
    case request = "Request a run"
    case requestPlan = "Request a plan"
    case agent = "Ask agent"
    case team = "Message team"
    case steer = "Steer agent"
    case followUp = "Queue follow-up"
    var isRequest: Bool { self == .request || self == .requestPlan }
    var duringTurn: Bool { self == .steer || self == .followUp }
}

struct Draft: Equatable {
    let id = UUID()
    var attachments: [PromptAttachment] = []
    var attachmentTarget: AttachmentTarget?
    var text = ""
    var plan: PlanAction?
    var needsPlanReview = false
    var needsAttachmentReview = false
    var audience: Audience
    var targetTurn: String?
    private(set) var selectedModel: String?
    private(set) var selectedThinking: String?
    private var savedModel, savedThinking: String
    var model: String {
        get { selectedModel ?? savedModel }
        set { selectedModel = newValue }
    }
    var thinking: String {
        get { selectedThinking ?? savedThinking }
        set { selectedThinking = newValue }
    }

    mutating func refreshSettings(model: String, thinking: String) {
        savedModel = model
        savedThinking = thinking
    }

    // Machine access can change while the author still has permission to
    // write here. Retain the text and audience, discard machine-only data.
    func withoutMachineAccess(_ state: Snapshot) -> Draft {
        var retained = Draft(state)
        retained.audience = audience
        retained.text = text
        retained.needsPlanReview = needsPlanReview || plan != nil
        retained.needsAttachmentReview = needsAttachmentReview || !attachments.isEmpty
        return retained
    }

    func deliveryProblem(in state: Snapshot) -> String? {
        if audience.isRequest && !state.canRequest { return "Your access changed. Review the destination before sending." }
        if audience.isRequest && !attachments.isEmpty { return "Remove attachments before requesting a run." }
        if (audience == .agent || audience.duringTurn) && !state.canReview {
            return "Agent access changed. Choose a destination for this draft."
        }
        if audience.duringTurn && (state.current?.running != true || targetTurn != state.live.turn || targetTurn == nil) {
            return "That turn ended. Choose where to send this text."
        }
        if audience == .agent {
            if state.current?.running == true {
                return "Wait for the turn to finish, or choose Steer agent or Queue follow-up for text only."
            }
            if needsAttachmentReview { return "Review the recovered text. Attachments were kept in memory only." }
            if needsPlanReview { return "Choose a planning action or explicitly switch message mode first." }
            if let plan, !state.actions.contains(plan) {
                return "This planning action is no longer available. Review the session first."
            }
            if attachments.contains(where: \.pending) { return "Wait for the attachments to finish loading." }
            return problem(in: state)
        }
        return nil
    }

    func problem(in state: Snapshot) -> String? {
        guard state.work, let effective = state.effectiveModel(model), state.models.contains(effective) else {
            return "Choose an available model before sending."
        }
        let level = state.effectiveThinking(thinking)
        if state.modelOptions != nil && !state.levels(model: model).contains(level) {
            return "This model doesn’t support the selected thinking level. Choose Provider default or another level."
        }
        return nil
    }

    init(_ state: Snapshot) {
        audience = state.work && !state.models.isEmpty ? .agent : .team
        savedModel = state.model
        savedThinking = state.thinking
    }
}

extension Snapshot {
    func activity(for place: Place) -> [Activity] {
        guard place.kind == "session" else { return [] }
        let selected = place.id == self.selected
        let reviewer = work && place.canWrite
        let waiting = reviewer && place.needsToolReview &&
            (!selected || live.approvalSeconds.map { $0 > 0 } == true)
        let request = reviewer && place.pending > 0 && (place.pendingEvent ?? 0) > 0
        let result = selected && !place.running ? events.reversed().lazy.compactMap { entry -> Activity? in
            guard entry.author == 0 else { return nil }
            switch entry.kind {
            case "error", "recovery": return .failed
            case "notice" where entry.text == "Stopped.": return .stopped
            case "assistant": return entry.text.hasPrefix("[Interrupted response]") ? .failed : .finished
            default: return nil
            }
        }.first : nil
        return Activity.labels(running: place.running, planning: selected && status == "Planning · Read-only tools",
                               waiting: waiting, request: request, result: result)
    }
}
