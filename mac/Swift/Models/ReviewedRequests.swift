import Foundation

package struct ReviewedModel: Decodable, Sendable {
    package let model, thinking, catalog, folder: String

    package func validate() throws {
        guard !catalog.isEmpty, !model.isEmpty, !folder.isEmpty else {
            throw ClientError.rejected("Review the current model and project before sending.")
        }
    }
}

package struct ReviewedRevision: Decodable, Sendable {
    package let subject, version: UInt64
}

extension Draft {
    package func submission(text: String, item: Place, state: Snapshot, instance: String, requestId: String) throws -> Command {
        if let problem = deliveryProblem(in: state) { throw ClientError.rejected(problem) }
        switch audience {
        case .request, .requestInspect, .requestPlan:
            let message = audience == .requestPlan ? "/plan " + text : text
            guard message.utf8.count <= 65536, attachments.isEmpty else {
                throw ClientError.rejected("Use up to 64 KiB of text without attachments.")
            }
            return Command(op: "request", id: item.id, text: message, requestId: requestId,
                           purpose: audience == .requestInspect ? "inspect" : nil)
        case .team:
            return Command(op: "message", id: item.id, kind: item.isSpace ? "session" : nil,
                           text: text, requestId: requestId)
        case .steer, .steerInspect, .followUp:
            guard state.canReview else { throw ClientError.rejected("Agent access changed.") }
            return try Command.turn(audience == .followUp ? "follow_up" : "steer", id: item.id,
                                    turn: targetTurn, text: text, requestId: requestId,
                                    purpose: audience == .steerInspect ? "inspect" : nil, command: command(for: text))
        case .agent, .inspect, .review:
            if !attachments.isEmpty && ["/plan","/plan edit","/plan approve","/plan off","/plan exit","/plan cancel"].contains(text) {
                throw ClientError.rejected("Remove attachments before using this plan control.")
            }
            let files = try promptFiles(in: state, instance: instance)
            let op = plan == nil ? "prompt" : "plan"
            let purpose: String? = audience == .inspect || audience == .review ? "inspect" : nil
            guard let catalog = state.modelCatalog else {
                if purpose != nil {
                    throw ClientError.rejected("This server does not support read-only inspection. Update the server or choose another mode.")
                }
                // Older servers omit the catalogue. Keep their attachment root and explicit overrides.
                return Command(op: op, id: item.id, subject: plan?.subject, version: plan?.version,
                               text: text, model: selectedModel, thinking: selectedThinking,
                               folder: files == nil ? nil : state.folder, requestId: requestId, files: files,
                               command: op == "prompt" ? command(for: text) : nil)
            }
            let target = ReviewedModel(model: state.effectiveModel(model) ?? "", thinking: state.effectiveThinking(thinking),
                                       catalog: catalog, folder: state.folder)
            let revision = plan.flatMap { action in
                action.subject == 0 && action.version == 0 ? nil :
                    ReviewedRevision(subject: action.subject, version: action.version)
            }
            var command = try Command.prompt(op, id: item.id, text: text, requestId: requestId, target: target,
                                             revision: revision, model: selectedModel, thinking: selectedThinking, files: files, purpose: purpose,
                                             review: audience == .review ? "changes" : nil,
                                             command: op == "prompt" ? self.command(for: text) : nil)
            if state.supportsDecisions { command.decisions = true }
            if op == "prompt", purpose == nil {
                let slash = text.trimmingCharacters(in: .whitespacesAndNewlines).hasPrefix("/")
                state.jev?.apply(to: &command, optOut: jevOptOut || !attachments.isEmpty || slash)
            }
            if state.supportsRepeatChecks { command.repeatChecks = true }
            return command
        }
    }
}

// The state owner captures the evidence once. These builders never fetch
// newer settings, replace a turn, or generate another ID for a retry.
extension Command {
    private static func checkSend(_ text: String, _ key: String) throws {
        guard !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty,
              text.utf8.count <= 65536 else { throw ClientError.rejected("Enter up to 64 KiB of text.") }
        guard !key.isEmpty, key.utf8.count <= 100 else { throw ClientError.rejected("Invalid request ID.") }
    }

    // Typed commands carry no identity and keep their meaning at delivery.
    private static func checkChoice(_ command: String?, _ text: String) throws {
        guard let command else { return }
        guard !command.isEmpty, command.utf8.count <= 300,
              text.trimmingCharacters(in: .whitespacesAndNewlines).hasPrefix("/") else { throw ClientError.malformed }
    }

    package static func prompt(_ op: String, id: UInt64, text: String, requestId: String, target: ReviewedModel,
                       revision: ReviewedRevision? = nil, model: String? = nil, thinking: String? = nil,
                       files: [PromptFile]? = nil, purpose: String? = nil, review: String? = nil,
                       command: String? = nil) throws -> Command {
        guard op == "prompt" || op == "plan", command == nil || op == "prompt" else { throw ClientError.malformed }
        try checkChoice(command, text)
        if let purpose {
            let allowed = op == "plan" ? ["plan"] : ["code", "inspect"]
            guard allowed.contains(purpose) else { throw ClientError.malformed }
        }
        // Keep this activation separate from the text, which a person can edit.
        if let review, review != "changes" || op != "prompt" || purpose != "inspect" { throw ClientError.malformed }
        try checkSend(text, requestId)
        try target.validate()
        if let revision, revision.subject == 0 || revision.version == 0 { throw ClientError.malformed }
        guard (files?.count ?? 0) <= 8 else { throw ClientError.rejected("Attach up to eight items.") }
        return Command(op: op, id: id, subject: revision?.subject, version: revision?.version, name: target.model,
                       kind: "reviewed-model", text: text, model: model, thinking: thinking, token: target.catalog,
                       cursor: target.thinking, folder: target.folder, requestId: requestId, files: files, purpose: purpose, review: review,
                       command: command)
    }

    package static func approval(_ target: ApprovalTarget, event: UInt64?, purpose: String? = nil) throws -> Command {
        if let purpose, event == nil || !["code", "inspect"].contains(purpose) { throw ClientError.malformed }
        try ReviewedModel(model: target.model, thinking: target.thinking,
                          catalog: target.catalog, folder: target.folder).validate()
        return Command(op: event == nil ? "approve-plan" : "approve", id: target.id,
                       subject: event ?? target.document, version: target.version, name: target.model,
                       kind: "reviewed-model", flag: target.planning, token: target.catalog,
                       cursor: target.thinking, folder: target.folder, serial: target.document, purpose: purpose)
    }

    package static func turn(_ op: String, id: UInt64, turn: String?, name: String? = nil, flag: Bool? = nil,
                     text: String? = nil, requestId: String? = nil, purpose: String? = nil,
                     command: String? = nil, repeatCheck: Bool = false) throws -> Command {
        guard let turn, !turn.isEmpty else { throw ClientError.rejected("Review the current turn.") }
        switch op {
        case "steer", "follow_up":
            if let purpose, !["code", "inspect"].contains(purpose) { throw ClientError.malformed }
            guard let text, let requestId else { throw ClientError.malformed }
            try checkSend(text, requestId)
            try checkChoice(command, text)
            return Command(op: op, id: id, text: text, token: turn, requestId: requestId, purpose: purpose, command: command)
        case "abort":
            return Command(op: op, id: id, token: turn)
        case "revoke_repeat":
            guard let name, !name.isEmpty else { throw ClientError.malformed }
            return Command(op: op, id: id, name: name, token: turn)
        case "dialog":
            guard let name, !name.isEmpty, let flag else { throw ClientError.malformed }
            return Command(op: op, id: id, name: name, kind: flag ? (repeatCheck ? "repeat" : nil) : "cancel",
                           text: flag ? text ?? "" : "", flag: flag, token: turn)
        default:
            throw ClientError.malformed
        }
    }

    package func reviewedAccess(_ stamp: String?) throws -> Command {
        guard let stamp, !stamp.isEmpty else { throw ClientError.rejected("Reload the access list.") }
        switch op {
        case "grant", "invite":
            guard let id, id > 0, op == "invite" || (subject ?? 0) > 0 else { throw ClientError.malformed }
            guard let role, role <= 4, role > 0 || op == "grant" else { throw ClientError.malformed }
            return Command(op: op, id: id, subject: op == "grant" ? subject : nil, token: stamp, role: role)
        case "inherit", "withdraw":
            guard let id, id > 0, let subject, subject > 0 else { throw ClientError.malformed }
            return Command(op: op, id: id, subject: subject, token: stamp)
        case "privacy":
            guard let id, id > 0, let flag else { throw ClientError.malformed }
            return Command(op: op, id: id, flag: flag, token: stamp)
        case "work", "block":
            guard let subject, subject > 0, let flag else { throw ClientError.malformed }
            return Command(op: op, subject: subject, flag: flag, token: stamp)
        case "pair":
            guard let subject, subject > 0 else { throw ClientError.malformed }
            return Command(op: op, subject: subject, token: stamp)
        case "group":
            guard let name, !name.isEmpty else { throw ClientError.malformed }
            return Command(op: op, name: name, token: stamp)
        case "member":
            guard let id, id > 0, let subject, subject > 0, let flag else { throw ClientError.malformed }
            return Command(op: op, id: id, subject: subject, flag: flag, token: stamp)
        case "retire":
            guard let subject, subject > 0, let name, !name.isEmpty, kind == "group" || kind == "person" else {
                throw ClientError.malformed
            }
            return Command(op: op, subject: subject, name: name, kind: kind, token: stamp)
        default:
            throw ClientError.malformed
        }
    }
}
