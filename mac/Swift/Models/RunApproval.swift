import Foundation

struct ApprovalTarget: Decodable, Equatable {
    let id, document, version: UInt64
    let model, thinking, folder, catalog, draft: String
    let planning: Bool
}

// Keep the evidence captured when the sheet opened. Polls may invalidate
// the sheet, but must never update the command beneath the person reviewing it.
struct RunApproval: Identifiable {
    let target: ApprovalTarget
    let session: String
    let request: Entry?
    let plan: PlanAction?
    let draft: String
    var id: UInt64 { request?.id ?? target.document }

    var command: Command {
        Command(op: request == nil ? "approve-plan" : "approve", id: target.id, subject: id,
                version: target.version, name: target.model, kind: "reviewed-model",
                flag: target.planning, token: target.catalog, cursor: target.thinking,
                folder: target.folder, serial: target.document)
    }

    func matches(_ state: Snapshot?) -> Bool {
        guard let state, state.approval == target, state.models.contains(target.model) else { return false }
        if let request {
            return state.canReview && state.selected == target.id && state.events.contains {
                $0.id == request.id && $0.kind == "request" && $0.text.utf8.elementsEqual(request.text.utf8)
            }
        }
        guard let plan else { return false }
        return state.actions.contains(plan) && state.selected == target.document &&
            state.current?.version == target.version && state.text.utf8.elementsEqual(draft.utf8)
    }
}

extension Snapshot {
    func approving(_ event: UInt64) -> RunApproval? {
        guard let approval, approval.id == selected, let current, canReview, !current.running,
              let request = events.first(where: { $0.id == event && $0.kind == "request" }) else { return nil }
        return RunApproval(target: approval, session: current.name, request: request, plan: nil, draft: approval.draft)
    }

    func approving(_ action: PlanAction) -> RunApproval? {
        guard let approval, action.op == "approve-plan", actions.contains(action),
              approval.id == action.id, approval.document == action.subject, approval.version == action.version,
              let session = rows.first(where: { $0.id == approval.id }) else { return nil }
        return RunApproval(target: approval, session: session.name, request: nil, plan: action, draft: text)
    }
}
