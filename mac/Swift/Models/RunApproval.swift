import Foundation

package struct ApprovalTarget: Decodable, Equatable {
    package let id, document, version: UInt64
    package let model, thinking, folder, catalog, draft: String
    package let planning: Bool
}

// Keep the evidence captured when the sheet opened. Polls may invalidate
// the sheet, but must never update the command beneath the person reviewing it.
package struct RunApproval: Identifiable {
    package let target: ApprovalTarget
    package let session: String
    package let request: Entry?
    package let plan: PlanAction?
    package let draft: String
    package var id: UInt64 { request?.id ?? target.document }

    package var isInspect: Bool {
        guard let request else { return false }
        let trimmed = request.text.trimmingCharacters(in: .whitespacesAndNewlines)
        if trimmed == "/plan" || trimmed.hasPrefix("/plan ") || trimmed.hasPrefix("/plan\n") || trimmed.hasPrefix("/plan\t") {
            return false
        }
        return request.purpose == "inspect" || trimmed == "/inspect" || trimmed.hasPrefix("/inspect ") || trimmed.hasPrefix("/inspect\n") || trimmed.hasPrefix("/inspect\t")
    }

    package var command: Command {
        get throws { try Command.approval(target, event: request?.id, purpose: isInspect ? "inspect" : nil) }
    }

    package func matches(_ state: Snapshot?) -> Bool {
        guard let state, state.approval == target, state.models.contains(target.model),
              state.place(target.id)?.name.utf8.elementsEqual(session.utf8) == true,
              state.approval?.model.utf8.elementsEqual(target.model.utf8) == true,
              state.approval?.draft.utf8.elementsEqual(target.draft.utf8) == true,
              state.approval?.folder.utf8.elementsEqual(target.folder.utf8) == true else { return false }
        if let request {
            return state.current?.running == false && state.matchesRequest(request, in: target.id)
        }
        guard let plan else { return false }
        return state.work && target.planning && state.place(target.id)?.canWrite == true &&
            state.place(target.id)?.running == false && state.current?.active == true &&
            state.current?.parent == target.id && state.actions.contains(plan) && state.selected == target.document &&
            state.current?.version == target.version && state.text.utf8.elementsEqual(draft.utf8)
    }
}

extension Snapshot {
    package var planDocument: Place? {
        guard current?.kind == "session", current?.active == true,
              let open = actions.first(where: { $0.op == "open" }),
              let document = place(open.id), document.parent == selected,
              document.kind == "document", document.active, document.role > 0 else { return nil }
        return document
    }

    package func containsPlan(_ source: Snapshot) -> Bool {
        guard let document = planDocument, source.selected == document.id, source.who == who,
              source.work == work, source.current?.version == document.version,
              source.current?.role == document.role, source.current?.active == true,
              source.current?.parent == selected, source.place(selected)?.role == current?.role else { return false }
        return source.actions.contains { $0.op == "open" && $0.id == selected }
    }

    package func matchesRequest(_ request: Entry, in session: UInt64) -> Bool {
        canReview && selected == session && events.contains {
            $0.id == request.id && $0.author == request.author && $0.kind == "request" &&
            $0.purpose == request.purpose &&
            $0.name.utf8.elementsEqual(request.name.utf8) && $0.text.utf8.elementsEqual(request.text.utf8)
        }
    }

    package var pendingRequest: Entry? {
        guard canReview, let current, current.pending > 0 else { return nil }
        return events.first { $0.id == current.pendingEvent && $0.kind == "request" }
    }

    package func showsRequestInTranscript(_ entry: Entry) -> Bool {
        guard canReview, entry.kind == "request" else { return false }
        // A tool decision takes the pinned position. Keep every other
        // request reachable from its original message.
        return pendingDecision != nil || pendingRequest?.id != entry.id
    }

    package func approving(_ event: UInt64) -> RunApproval? {
        guard let approval, approval.id == selected, let current, canReview, !current.running,
              let request = events.first(where: { $0.id == event && $0.kind == "request" }) else { return nil }
        return RunApproval(target: approval, session: current.name, request: request, plan: nil, draft: approval.draft)
    }

    package func approving(_ action: PlanAction) -> RunApproval? {
        guard let approval, action.op == "approve-plan", actions.contains(action),
              approval.id == action.id, approval.document == action.subject, approval.version == action.version,
              let session = rows.first(where: { $0.id == approval.id }) else { return nil }
        return RunApproval(target: approval, session: session.name, request: nil, plan: action, draft: text)
    }
}
