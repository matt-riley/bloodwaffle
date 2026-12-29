import Foundation

struct ReviewedModel: Decodable, Sendable {
    let model, thinking, catalog, folder: String

    func validate() throws {
        guard !catalog.isEmpty, !model.isEmpty, !folder.isEmpty else {
            throw ClientError.rejected("Review the current model and project before sending.")
        }
    }
}

struct ReviewedRevision: Decodable, Sendable {
    let subject, version: UInt64
}

// The state owner captures the evidence once. These builders never fetch
// newer settings, replace a turn, or generate another ID for a retry.
extension Command {
    private static func checkSend(_ text: String, _ key: String) throws {
        guard !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty,
              text.utf8.count <= 65536 else { throw ClientError.rejected("Enter up to 64 KiB of text.") }
        guard !key.isEmpty, key.utf8.count <= 100 else { throw ClientError.rejected("Invalid request ID.") }
    }

    static func prompt(_ op: String, id: UInt64, text: String, requestId: String, target: ReviewedModel,
                       revision: ReviewedRevision? = nil, model: String? = nil, thinking: String? = nil,
                       files: [PromptFile]? = nil) throws -> Command {
        guard op == "prompt" || op == "plan" else { throw ClientError.malformed }
        try checkSend(text, requestId)
        try target.validate()
        if let revision, revision.subject == 0 || revision.version == 0 { throw ClientError.malformed }
        guard (files?.count ?? 0) <= 8 else { throw ClientError.rejected("Attach up to eight items.") }
        return Command(op: op, id: id, subject: revision?.subject, version: revision?.version, name: target.model,
                       kind: "reviewed-model", text: text, model: model, thinking: thinking, token: target.catalog,
                       cursor: target.thinking, folder: target.folder, requestId: requestId, files: files)
    }

    static func approval(_ target: ApprovalTarget, event: UInt64?) throws -> Command {
        try ReviewedModel(model: target.model, thinking: target.thinking,
                          catalog: target.catalog, folder: target.folder).validate()
        return Command(op: event == nil ? "approve-plan" : "approve", id: target.id,
                       subject: event ?? target.document, version: target.version, name: target.model,
                       kind: "reviewed-model", flag: target.planning, token: target.catalog,
                       cursor: target.thinking, folder: target.folder, serial: target.document)
    }

    static func turn(_ op: String, id: UInt64, turn: String?, name: String? = nil, flag: Bool? = nil,
                     text: String? = nil, requestId: String? = nil) throws -> Command {
        guard let turn, !turn.isEmpty else { throw ClientError.rejected("Review the current turn.") }
        switch op {
        case "steer", "follow_up":
            guard let text, let requestId else { throw ClientError.malformed }
            try checkSend(text, requestId)
            return Command(op: op, id: id, text: text, token: turn, requestId: requestId)
        case "abort":
            return Command(op: op, id: id, token: turn)
        case "dialog":
            guard let name, !name.isEmpty, let flag else { throw ClientError.malformed }
            return Command(op: op, id: id, name: name, kind: flag ? nil : "cancel",
                           text: flag ? text ?? "" : "", flag: flag, token: turn)
        default:
            throw ClientError.malformed
        }
    }

    func reviewedAccess(_ stamp: String?) throws -> Command {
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
