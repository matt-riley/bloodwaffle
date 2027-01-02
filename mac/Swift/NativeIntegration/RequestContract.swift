import Foundation
import WaffleCore

// Only the isolated integration executable reads fixtures. The two test
// clients run the same inputs and use one set of API and payload assertions.
private struct RequestScenario: Decodable {
    let op: String
    let id, subject, role: UInt64?
    let text, requestId, stamp, model, thinking, name, kind, turn, purpose, review, command: String?
    let flag: Bool?
    let target: ReviewedModel?
    let revision: ReviewedRevision?
    let files: [PromptFile]?
    let approval: ApprovalTarget?

    func build() throws -> Command {
        switch op {
        case "prompt", "plan":
            guard let id, let target, let text, let requestId else { throw ClientError.malformed }
            return try Command.prompt(op, id: id, text: text, requestId: requestId, target: target,
                                      revision: revision, model: model, thinking: thinking, files: files,
                                      purpose: purpose, review: review, command: command)
        case "approve", "approve-plan":
            guard let approval else { throw ClientError.malformed }
            return try Command.approval(approval, event: subject)
        case "abort", "dialog", "steer", "follow_up", "revoke_repeat":
            guard let id else { throw ClientError.malformed }
            return try Command.turn(op, id: id, turn: turn, name: name, flag: flag, text: text, requestId: requestId,
                                    purpose: purpose, command: command, repeatCheck: kind == "repeat")
        default:
            return try Command(op: op, id: id, subject: subject, name: name, kind: kind, flag: flag, role: role)
                .reviewedAccess(stamp)
        }
    }
}

extension NativeIntegration {
    static func encodeRequests() throws {
        let data = FileHandle.standardInput.readDataToEndOfFile()
        let cases = try JSONDecoder().decode([RequestScenario].self, from: data)
        let commands = cases.map { try? $0.build() }
        FileHandle.standardOutput.write(try Command.encoder().encode(commands))
    }
}
