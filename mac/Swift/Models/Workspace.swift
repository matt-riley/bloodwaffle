import Foundation

package struct Place: Decodable, Identifiable {
    package let id, parent, role, updated, pending, version: UInt64
    package let name, kind: String
    package let active, running, pinned, archived: Bool
    package var documentBytes: UInt64?
    package var isolated: Bool?
    package var pendingEvent: UInt64?
    package var awaitingTool: Bool?
    package var awaitingQuestion: Bool?
    package var needsToolReview: Bool { canWrite && running && awaitingTool == true }
    package var canShare: Bool { active && role == 4 }

    package var isSpace: Bool { kind == "project" || kind == "global" }
    package var canWrite: Bool { active && role >= 2 && (isSpace || kind == "session") }
    package var canCreateDocument: Bool { canWrite && role >= 3 }
    package var canEditDocument: Bool { active && kind == "document" && role >= 2 }
    package var canEditSource: Bool { canEditDocument || (active && kind == "widget" && role >= 2) }
    package var icon: String {
        switch kind {
        case "global": "globe"
        case "project": "folder"
        case "document": "doc.text"
        case "widget": "square.grid.2x2"
        default: "bubble.left.and.bubble.right"
        }
    }
    package init(id: UInt64, parent: UInt64, role: UInt64, updated: UInt64, pending: UInt64, version: UInt64, name: String, kind: String, active: Bool, running: Bool, pinned: Bool, archived: Bool, documentBytes: UInt64? = nil, isolated: Bool? = nil, pendingEvent: UInt64? = nil, awaitingTool: Bool? = nil) {
        self.id = id
        self.parent = parent
        self.role = role
        self.updated = updated
        self.pending = pending
        self.version = version
        self.name = name
        self.kind = kind
        self.active = active
        self.running = running
        self.pinned = pinned
        self.archived = archived
        self.documentBytes = documentBytes
        self.isolated = isolated
        self.pendingEvent = pendingEvent
        self.awaitingTool = awaitingTool
    }
}

package struct Entry: Decodable, Identifiable {
    package let id, author, time: UInt64
    package let name, kind, text, detail: String
    package var delivery: String?
    package var purpose: String?
    package var deliveryTitle: String? {
        switch delivery {
        case "queued": "Queued"
        case "sending": "Sending"
        case "sent": "Sent"
        case "unsent": "Unsent"
        case "unconfirmed": "Delivery unconfirmed"
        default: nil
        }
    }
    package var date: Date { Date(timeIntervalSince1970: Double(time) / 1000) }
    package init(id: UInt64, author: UInt64, time: UInt64, name: String, kind: String, text: String, detail: String, delivery: String? = nil, purpose: String? = nil) {
        self.id = id
        self.author = author
        self.time = time
        self.name = name
        self.kind = kind
        self.text = text
        self.detail = detail
        self.delivery = delivery
        self.purpose = purpose
    }
}

package struct Decision: Decodable, Identifiable, Equatable {
    package let id, title, reason, message, method: String
    package let options: [String]
    package let recipient: String?
    package let repeatCheck: String?
}

package struct DocumentDraft: Identifiable, Equatable {
    package enum Kind: String { case document, widget }
    package let id: UInt64 // Parent on creation, item on edit.
    package let kind: Kind
    package var isWidget: Bool { kind == .widget }
    package var untitled: String { isWidget ? "Untitled widget" : "Untitled document" }
    package var version: UInt64
    package var name: String
    package var text: String
    package var isolated = false
    private var original: String

    package init(id: UInt64, kind: Kind = .document, version: UInt64 = 0, name: String = "", text: String = "") {
        self.kind = kind
        self.id = id
        self.version = version
        self.name = name
        self.text = text
        original = version == 0 ? "" : text
    }

    package var isNew: Bool { version == 0 }
    package var dirty: Bool { !original.utf8.elementsEqual(text.utf8) || (isNew && (!name.isEmpty || isolated)) }

    package func canSave(in place: Place) -> Bool {
        guard place.id == id else { return false }
        if isNew { return place.canCreateDocument && (!isolated || place.canShare) }
        return place.kind == kind.rawValue && place.canEditSource
    }

    package mutating func updateBase(_ latest: Snapshot, reload: Bool) {
        guard !isNew, latest.selected == id, let current = latest.current,
              canSave(in: current), current.version >= version else { return }
        version = current.version
        original = latest.text
        if reload { text = latest.text }
    }
}

package struct DocumentHistory: Decodable {
    package struct Edition: Decodable {
        package let version, time: UInt64
    }
    package let versions: [Edition]
    package let text: String
}

package struct PlanAction: Decodable, Equatable {
    package let op, label: String
    package let id, subject, version: UInt64
}

package struct JevCategory: Decodable {
    package let key, title, disclosure: String
}

package struct JevAccess: Decodable {
    package let project: UInt64
    package let configured, trusted, direct, directGrant, disabled: Bool
    package let model: String
    package let stamp: String?
    package let specialist, specialistGrant: Bool?
    package let available, categories, grants: [String]?
    package let catalog: [JevCategory]?

    package func labels(_ keys: [String]) -> String {
        keys.map { key in catalog?.first { $0.key == key }?.title ?? key }.joined(separator: ", ")
    }

    package func apply(to command: inout Command, optOut: Bool) {
        if direct { command.jevClient = true }
        guard let stamp, !stamp.isEmpty, specialist == true || categories?.isEmpty == false else { return }
        command.jevClient = true
        command.jevStamp = stamp
        command.jevOptOut = optOut
    }
}

package struct JevPolicy: Codable, Sendable {
    package var direct, disabled, specialist: Bool
    package var categories: [String]
    package init(direct: Bool, disabled: Bool, specialist: Bool = false, categories: [String] = []) {
        self.direct = direct
        self.disabled = disabled
        self.specialist = specialist
        self.categories = categories
    }
}

package struct Snapshot: Decodable {
    package let jev: JevAccess?
    package struct RunFiles: Decodable {
        package let folder: String
        package let paths: [String]
        package let partial: Bool
    }
    package let lastRun: RunFiles?
    package struct Live: Decodable {
        package let partial, tool, progress: String
        package let advisory: String?
        package var turn: String?
        package let model: String?
        package let purpose: String?
        package let waitingForModel: Bool?
        package let dialogs: [Decision]
        package let approvalMs: UInt64?
        package struct RepeatGrant: Decodable {
            package let id, preview, reviewer: String
            package let remaining, expiresMs: UInt64
            private let received = ContinuousClock.now
            private enum CodingKeys: String, CodingKey { case id, preview, reviewer, remaining, expiresMs }

            package var seconds: Int {
                let left = Duration.milliseconds(expiresMs) - received.duration(to: .now)
                return max(0, Int((left + .milliseconds(999)).components.seconds))
            }
        }
        package let repeatGrant: RepeatGrant?
        private let received = ContinuousClock.now
        private enum CodingKeys: String, CodingKey { case partial, tool, progress, advisory, turn, dialogs, approvalMs, model, purpose, waitingForModel, repeatGrant }

        package func waitLabel(seconds: Int) -> String? {
            guard seconds >= 3, turn?.isEmpty == false, dialogs.isEmpty, tool.isEmpty, partial.isEmpty, progress.isEmpty else { return nil }
            if seconds >= 10, waitingForModel == true, let model, !model.isEmpty { return "Waiting for " + model }
            return "No reply yet"
        }

        package var approvalSeconds: Int? {
            guard let approvalMs, !dialogs.isEmpty else { return nil }
            let elapsed = received.duration(to: .now)
            let left = Duration.milliseconds(approvalMs) - elapsed
            return max(0, Int((left + .milliseconds(999)).components.seconds))
        }
    }
    package struct Peer: Decodable, Identifiable {
        package let id: UInt64
        package let name: String
    }
    package let revision, selected, who: UInt64
    package let publicHost: String?
    package let accessSource: String?
    package var data: String?
    package var dataVersion: UInt64?
    package var isChecklist: Bool {
        current?.kind == "widget" && Checklist.recognizes(text)
    }
    package let name, model, thinking, folder, status: String
    package private(set) var modelError: String
    package var providerProblem: String? {
        guard work else { return nil }
        if !modelError.isEmpty && !modelError.hasPrefix("Add a provider") { return modelError }
        guard let last = events.last(where: { ["error", "assistant", "prompt"].contains($0.kind) }),
              last.kind == "error", last.text == Self.providerMessage else { return nil }
        return last.text
    }

    private static let providerMessage = "The model provider couldn’t complete the reply."

    // Keep untrusted provider text out of views, the clipboard and spoken
    // announcements. Only a three-digit response status is useful here.
    package mutating func prepareRecovery() {
        if !modelError.isEmpty && !modelError.hasPrefix("Add a provider") {
            if who != 1 { modelError = "A model provider is unavailable. Ask the host for help." }
            else if modelError.contains("environment variable") { modelError = "Provider unavailable. Check the key environment variable." }
            else { modelError = "Provider unavailable. Check the configured models and connection settings." }
        }
        for i in events.indices where events[i].kind == "error" {
            let event = events[i]
            let prefix = "Model provider returned HTTP "
            guard event.text.hasPrefix(prefix) || event.text.hasPrefix("Model provider error.") ||
                  event.text.hasPrefix("Model connection failed") || event.text.hasPrefix("The model connection timed out") else { continue }
            var detail = ""
            if who == 1, event.text.hasPrefix(prefix), let code = Int(event.text.dropFirst(prefix.count).prefix(3)),
               (100...599).contains(code) { detail = "HTTP \(code)" }
            events[i] = Entry(id: event.id, author: event.author, time: event.time, name: event.name, kind: event.kind,
                              text: who == 1 ? Self.providerMessage : "The agent encountered an error. Ask the host for details.",
                              detail: detail, delivery: event.delivery)
        }
    }
    package private(set) var text: String
    package let work, failed, loading: Bool
    package let syncPending: Bool?
    package var storageWarning: String? {
        if syncPending == true { return "Waiting for disk sync. Changes are visible. Do not repeat them." }
        return failed ? "Changes could not be saved to disk." : nil
    }
    package private(set) var rows: [Place]
    package let partialRows, unchangedContent: Bool?
    package let actions: [PlanAction]
    package let approval: ApprovalTarget?
    package var events: [Entry]
    package let cursor: String?
    package let append: Bool?
    package let capabilities: [String]?
    package var supportsProjectSearch: Bool { capabilities?.contains("project-search") == true }
    package var supportsInspect: Bool { capabilities?.contains("inspect") == true }
    package var supportsReview: Bool { supportsInspect && capabilities?.contains("review-changes") == true }
    package var supportsDecisions: Bool { capabilities?.contains("decisions") == true }
    package var supportsRepeatChecks: Bool { capabilities?.contains("repeatChecks") == true }

    // Merge only the projection held by this window. A full response replaces
    // the tree, including items removed by a grant or server change.
    package mutating func applyProjection(previous: Snapshot?, instanceMatches: Bool) throws {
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
    package let models: [String]
    package let modelOptions: [ModelOptions]?
    package let modelCatalog, inheritedModel, inheritedThinking: String?
    package let missingDefault: Bool?
    package let usage: ModelUsage?
    package let limits: RunLimits?
    package let live: Live
    package let online: [Peer]
    package var current: Place? { rows.first { $0.id == selected } }

    package struct ConversationStart {
        package let title, identity, guidance: String
        package let recent: [Place]
    }

    // Use only the selected account's projection. A direct invitation may
    // expose just one session, without its space or any model information.
    package var conversationStart: ConversationStart? {
        guard let place = current, place.isSpace || place.kind == "session",
              events.isEmpty, !place.running else { return nil }
        let guidance: String
        if !place.active {
            guidance = "This item is archived."
        } else if !place.canWrite {
            guidance = place.isSpace ? "Open a shared session or document in the sidebar." :
                "Ask an Admin for permission to reply."
        } else if !work {
            guidance = place.isSpace ? "Message your team to start a session. You can then request an agent run for review." :
                "Message the team or request an agent run for review."
        } else if models.isEmpty && who == 1 && !loading && modelError.isEmpty {
            guidance = "Message your team or connect a local or hosted model to run the agent."
        } else if folder.isEmpty {
            guidance = who == 1 ? "Choose a project folder in space settings to work with files." :
                "Ask the owner to choose a project folder to work with files."
        } else {
            guidance = "Everyone in this session can read the conversation."
        }
        let recent = place.isSpace && place.active ? rows.filter { $0.active && $0.kind == "session" && $0.parent == place.id }
            .sorted { $0.updated == $1.updated ? $0.id > $1.id : $0.updated > $1.updated }.prefix(3) : []
        return ConversationStart(title: place.isSpace && place.canWrite ? "New session in " + place.name : place.name,
            identity: name + " · " + (who == 1 ? "Owner" : WorkspaceRole.label(place.role)),
            guidance: guidance, recent: Array(recent))
    }

    package var canRequest: Bool { !work && current?.kind == "session" && current?.canWrite == true }
    package var awaitingReview: [Place] {
        work ? rows.filter { $0.canWrite && $0.kind == "session" && ($0.pending > 0 || $0.needsToolReview) }
            .sorted { $0.needsToolReview == $1.needsToolReview ? $0.updated > $1.updated : $0.needsToolReview } : []
    }
    package var canReview: Bool { work && current?.canWrite == true }
    package var pendingDecision: Decision? {
        guard canReview, current?.running == true else { return nil }
        return live.dialogs.first
    }

    package var people: [Peer] {
        var seen = Set<UInt64>()
        return online.filter { seen.insert($0.id).inserted }
    }

    // A session and its children share the same destination for New Session.
    package var space: Place? {
        var node = current
        var seen = Set<UInt64>()
        while let place = node, !place.isSpace {
            guard seen.insert(place.id).inserted else { return nil }
            node = rows.first { $0.id == place.parent }
        }
        return node
    }
}

package enum Audience: String, Codable {
    case request = "Request a run"
    case requestInspect = "Request inspection"
    case requestPlan = "Request a plan"
    case agent = "Ask agent"
    case inspect = "Inspect"
    case review = "Review · Inspect"
    case team = "Message team"
    case steer = "Steer agent"
    case steerInspect = "Steer · Inspect"
    case followUp = "Queue follow-up"
    package var isRequest: Bool { self == .request || self == .requestInspect || self == .requestPlan }
    package var isAgent: Bool { self == .agent || self == .inspect || self == .review }
    package var isInspect: Bool { self == .inspect || self == .review || self == .requestInspect || self == .steerInspect }
    package var duringTurn: Bool { self == .steer || self == .steerInspect || self == .followUp }

    package static func reviewNotice(_ model: String?) -> String {
        "Review · HEAD to working tree · Selected changes may reach \(model ?? "the chosen model") · Read-only tools"
    }

    package var hint: String {
        switch self {
        case .agent: "Everyone in the session can read your prompt. Session history may reach the provider."
        case .inspect, .steerInspect: "Read-only inspection. Writes, edits and Bash are disabled. No plan document is created."
        case .review: Self.reviewNotice(nil) + ". Staged, unstaged and untracked changes are compared together. Everyone in the session can read your prompt. Writes, edits and Bash are disabled."
        case .team: "Everyone in the session can read this message. It isn’t sent as a prompt. Session history may reach the provider later."
        case .request: "Everyone in the session can read this request. Someone with machine access must approve it."
        case .requestInspect: "Everyone in the session can read this request. Someone with machine access must approve read-only inspection (writes, edits and Bash disabled)."
        case .requestPlan: "Everyone in the session can read this request. Someone with machine access must approve read-only planning."
        case .steer: "Guide the next step and skip pending tool calls."
        case .followUp: "Send after the current turn finishes."
        }
    }
}

package struct Draft: Equatable {
    package let id = UUID()
    package var attachments: [PromptAttachment] = []
    package var jevOptOut = false
    package var attachmentTarget: AttachmentTarget?
    package var text = ""
    package var plan: PlanAction?
    package var needsPlanReview = false
    package var needsAttachmentReview = false
    package var audience: Audience
    package var targetTurn: String?
    package private(set) var selectedModel: String?
    package private(set) var selectedThinking: String?
    private var savedModel, savedThinking: String
    package var model: String {
        get { selectedModel ?? savedModel }
        set { selectedModel = newValue }
    }
    package var thinking: String {
        get { selectedThinking ?? savedThinking }
        set { selectedThinking = newValue }
    }

    package mutating func refreshSettings(model: String, thinking: String) {
        savedModel = model
        savedThinking = thinking
    }

    // Machine access can change while the author still has permission to
    // write here. Retain the text and audience, discard machine-only data.
    package func withoutMachineAccess(_ state: Snapshot) -> Draft {
        var retained = Draft(state)
        retained.audience = audience
        retained.text = text
        retained.needsPlanReview = needsPlanReview || plan != nil
        retained.needsAttachmentReview = needsAttachmentReview || !attachments.isEmpty
        return retained
    }

    package func deliveryProblem(in state: Snapshot) -> String? {
        let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
        let inspectCommand = trimmed == "/inspect" || trimmed.hasPrefix("/inspect ") || trimmed.hasPrefix("/inspect\n") || trimmed.hasPrefix("/inspect\t")
        let canInspectText = audience.isAgent || audience == .request || audience.duringTurn
        if (audience.isInspect || (canInspectText && inspectCommand)) && !state.supportsInspect {
            return "This server does not support read-only inspection. Update the server or choose another mode."
        }
        if audience == .review {
            if !state.supportsReview { return "This server cannot compare current changes. Update the server or choose another mode." }
            if trimmed == "/plan" || trimmed.hasPrefix("/plan ") || trimmed.hasPrefix("/plan\n") {
                return "Remove /plan to review changes, or choose Ask agent."
            }
        }
        if audience.isRequest && !state.canRequest { return "Your access changed. Review the destination before sending." }
        if audience.isRequest && !attachments.isEmpty { return "Remove attachments before requesting a run." }
        if (audience.isAgent || audience.duringTurn) && !state.canReview {
            return "Agent access changed. Choose a destination for this draft."
        }
        if audience.duringTurn && (state.current?.running != true || targetTurn != state.live.turn || targetTurn == nil) {
            return "That turn ended. Choose where to send this text."
        }
        if audience.isAgent {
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

    package func problem(in state: Snapshot) -> String? {
        guard state.work, let effective = state.effectiveModel(model), state.models.contains(effective) else {
            return "Choose an available model before sending."
        }
        let level = state.effectiveThinking(thinking)
        if state.modelOptions != nil && !state.levels(model: model).contains(level) {
            return "This model doesn’t support the selected thinking level. Choose Provider default or another level."
        }
        return nil
    }

    package init(_ state: Snapshot) {
        audience = state.work && !state.models.isEmpty ? .agent : .team
        savedModel = state.model
        savedThinking = state.thinking
    }
}

extension Entry {
    package var outcome: Activity? {
        guard author == 0 else { return nil }
        switch kind {
        case "error", "recovery": return .failed
        case "notice" where text == "Stopped.": return .stopped
        case "assistant": return text.hasPrefix("[Interrupted response]") ? .failed : .finished
        default: return nil
        }
    }
}

extension Snapshot {
    package func activity(for place: Place) -> [Activity] {
        guard place.kind == "session" else { return [] }
        let selected = place.id == self.selected
        let reviewer = work && place.canWrite
        let waiting = reviewer && place.needsToolReview &&
            (!selected || live.approvalSeconds.map { $0 > 0 } == true)
        let request = reviewer && place.pending > 0 && (place.pendingEvent ?? 0) > 0
        let result = selected && !place.running ? events.reversed().lazy.compactMap(\.outcome).first : nil
        return Activity.labels(running: place.running, planning: selected && status == "Planning · Read-only tools",
                               waiting: waiting, request: request, result: result)
    }
}
