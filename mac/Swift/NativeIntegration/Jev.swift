import Foundation
import WaffleCore

extension NativeIntegration {
    static func verifyJev(api: WorkspaceAPI, project: String, batch: String) async throws {
        let permissions = try JSONDecoder().decode(JevAccess.self, from: Data("""
        {"project":2,"configured":true,"trusted":true,"direct":false,"directGrant":false,"disabled":false,
         "model":"jev-1.14.0","specialist":true,"specialistGrant":true,"categories":["skills"],
         "available":["skills","specialist"],"grants":["skills"],"stamp":"reviewed-grant"}
        """.utf8))
        for skip in [true, false] {
            var command = Command(op: "prompt", id: 2)
            permissions.apply(to: &command, optOut: skip)
            let json = try JSONSerialization.jsonObject(with: Command.encoder().encode(command)) as! [String: Any]
            precondition(json["jevClient"] as? Bool == true && json["jevStamp"] as? String == "reviewed-grant")
            precondition(json["jevOptOut"] as? Bool == skip)
        }
        let store = WorkspaceStore(api: api)
        defer { store.close() }
        _ = try await api.perform(Command(op: "defaults", id: 2, flag: true, folder: project))
        store.refresh()
        try await eventually("trusted Jev project") { store.detail?.jev?.trusted == true }
        let state = store.detail!
        precondition(state.jev?.direct == false && state.jev?.configured == true)
        let catalog = state.jev!.catalog!
        precondition(catalog.map(\.key) == ["skills", "failure", "claims", "context"])
        precondition(catalog.allSatisfy { !$0.title.isEmpty && !$0.disclosure.isEmpty })
        precondition(state.jev?.labels(["skills", "claims"]) == [catalog[0].title, catalog[2].title].joined(separator: ", "))
        var policy = Command(op: "jev-settings", id: 2, name: state.jev?.model, folder: state.folder)
        policy.token = state.jev?.stamp
        policy.jev = JevPolicy(direct: true, disabled: false)
        try await store.configure(policy)
        try await eventually("enabled Jev") { store.detail?.jev?.direct == true }
        let session = try await api.perform(Command(op: "create", id: 2, name: "Jev", kind: "session"))
        store.select(session.id)
        try await eventually("Jev session") { store.detail?.selected == session.id }
        let current = store.detail!
        let template = try store.draft!.submission(text: "/summarize changes", item: current.current!,
            state: current, instance: store.instance, requestId: "jev-template")
        precondition(template.jevClient == true && template.jevStamp == nil)
        store.draft?.text = "Untouched coding draft"
        for allow in [false, true] {
            await store.askJev(session.id, batch: batch)
            try await eventually("Jev disclosure") { store.detail?.pendingDecision?.method == "disclosure" }
            let review = ToolDecisionReview(store.detail!)!
            precondition(review.canSubmit && review.matches(store.detail))
            precondition(review.decision.reason.contains("https://api.typesafe.ai/v1/systemone"))
            let payload = try JSONSerialization.jsonObject(with: Data(review.decision.message.utf8)) as! [String: Any]
            precondition((payload["questions"] as? [String: Any])?.count == 3)
            await store.respond(in: session.id, to: review.decision, allow: allow, turn: review.turn)
            try await eventually("settled Jev") { store.detail?.current?.running == false }
            precondition(store.draft?.text == "Untouched coding draft")
            precondition(store.detail?.events.last?.kind == "jev")
            if allow {
                precondition(store.detail?.events.last?.text.contains("Score") == true)
                precondition(store.detail?.events.last?.text.contains("uncertain") == true)
                precondition(store.detail?.events.last?.text.contains("input 70") == true)
            } else {
                precondition(store.detail?.events.last?.text.contains("Not sent") == true)
            }
        }
    }
}
