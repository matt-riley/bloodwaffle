import Foundation
import WaffleCore

extension NativeIntegration {
    static func verifyDelivery() throws {
        let data = try Data(contentsOf: URL(fileURLWithPath: "tests/delivery.json"))
        let fixtures = try JSONSerialization.jsonObject(with: data) as! [[String: Any]]
        for fixture in fixtures {
            let events = (fixture["events"] as! [[String: Any]]).map {
                ["author": 1, "name": "Owner", "detail": "", "time": 0].merging($0) { _, value in value }
            }
            let entries = try JSONDecoder().decode([Entry].self, from: JSONSerialization.data(withJSONObject: events))
            let deliveries = entries.compactMap(\.deliveryItem)
            precondition(deliveries.map(\.label) == fixture["expected"] as! [String])
            precondition(deliveries.map(\.id) == fixture["ids"] as! [UInt64])
            for item in deliveries {
                precondition(item.warning == (item.id == 12 && item.label.hasSuffix("Delivery unconfirmed")
                                              ? "Check the session before sending again." : nil))
            }
        }
    }

    static func verifyRepeatChecks(api: WorkspaceAPI, project: String) async throws {
        let command = "node --test item.test.mjs"
        _ = try await api.perform(Command(op: "defaults", id: 2, flag: true, folder: project))
        var recipe = CheckRecipe(command: command)
        recipe.repeatable = true
        _ = try await api.perform(Command(op: "checks", id: 2, checks: [recipe]))
        let root = URL(fileURLWithPath: project).deletingLastPathComponent()
        func starts() -> Int {
            let text = try? String(contentsOf: root.appendingPathComponent("starts"), encoding: .utf8)
            return text?.split(separator: "\n").count ?? 0
        }
        func release(_ number: Int) throws {
            try Data().write(to: root.appendingPathComponent("release-\(number)"))
        }

        for revoke in [false, true] {
            let prompt = revoke ? "Revoke repeats" : "Run four checks"
            let session = try await api.perform(Command(op: "create", id: 2, name: prompt, kind: "session"))
            let store = WorkspaceStore(api: api)
            defer { store.close() }
            store.select(session.id)
            try await eventually("repeat session") { store.detail?.selected == session.id }
            precondition(store.detail?.supportsRepeatChecks == true)
            store.draft?.text = prompt
            await store.send()
            try await eventually("repeat decision") { store.detail?.pendingDecision != nil }
            let review = ToolDecisionReview(store.detail!)!
            let preview = review.decision.repeatCheck!
            precondition(review.canSubmit && review.input?.command == command && review.input?.timeout == 30)
            precondition(preview.contains(command) && preview.contains("Changed project and test code"))
            await store.respond(in: session.id, to: review.decision, allow: true, turn: review.turn, repeatCheck: true)

            let first = revoke ? 4 : 1
            let last = revoke ? 4 : 3
            for number in first...last {
                let remaining = 3 - (number - first + 1)
                try await eventually("start \(number) and remaining allowance") {
                    let grant = store.detail?.live.repeatGrant
                    return starts() == number && (remaining == 0 ? grant == nil : grant?.remaining == UInt64(remaining))
                }
                if let grant = store.detail?.live.repeatGrant {
                    precondition(grant.id == review.id && grant.preview == preview && grant.reviewer == "Matt")
                    precondition((1...600).contains(grant.seconds))
                    if revoke {
                        await store.revokeRepeats(in: session.id, turn: review.turn, grant: grant.id)
                        try await eventually("visible revocation") {
                            store.detail?.live.repeatGrant == nil &&
                                store.detail?.events.contains { $0.author == 1 && $0.text == "Revoked repeat checks." } == true
                        }
                    }
                }
                try release(number)
            }
            try await eventually("fresh approval after repeats") {
                store.detail?.pendingDecision != nil && store.detail?.pendingDecision?.id != review.id
            }
            let next = store.detail!.pendingDecision!
            precondition(next.repeatCheck == preview && store.detail?.live.repeatGrant == nil)
            precondition(starts() == last)
            let uses = store.detail!.events.filter { $0.text.hasPrefix("Approved check start") }
            let counts = revoke ? [2] : [2, 1, 0]
            precondition(uses.map(\.author) == Array(repeating: 1, count: counts.count))
            precondition(uses.map(\.text) == counts.map { "Approved check start · \($0) remaining." })
            await store.respond(in: session.id, to: next, allow: false, turn: review.turn)
            try await eventually("settled repeat turn") { store.detail?.current?.running == false }
            precondition(starts() == last && store.error == nil)
        }
    }

    static func verifyTurns(api: WorkspaceAPI, project: String) async throws {
        let payload = #"""
        {"partial":"","tool":"bash","progress":"","dialogs":[],
         "repeatGrant":{"id":"check-1","reviewer":"Matt","remaining":2,"expiresMs":600000,"preview":"node --test item.test.mjs"}}
        """#
        let grant = try JSONDecoder().decode(Snapshot.Live.self, from: Data(payload.utf8)).repeatGrant!
        precondition(grant.reviewer == "Matt" && grant.remaining == 2 && grant.seconds == 600)
        precondition(grant.preview == "node --test item.test.mjs")
        let session = try await api.perform(Command(op: "create", id: 2, name: "Delivery", kind: "session"))
        let store = WorkspaceStore(api: api)
        defer { store.close() }
        store.select(session.id)
        try await eventually("new delivery session") { store.detail?.selected == session.id }
        store.draft?.text = "Review steering"
        await store.send()
        try await eventually("review steering approval") { store.detail?.pendingDecision != nil }
        let review = store.detail!, turn = review.live.turn!
        let approval = review.pendingDecision!
        precondition(!turn.isEmpty)
        let inspection = ToolDecisionReview(review)!
        precondition(inspection.matches(store.detail))
        await store.respond(in: session.id, to: approval, allow: true, turn: "another")
        precondition(inspection.matches(store.detail) && store.error == nil)
        store.draft?.text = "Deliver later"
        await store.send(displayed: review)
        precondition(store.error != nil && store.draft?.text == "Deliver later")
        store.error = nil
        store.chooseMode(.followUp)
        await store.send(displayed: review)
        try await eventually("queued delivery") { store.detail?.events.last?.delivery == "queued" }
        store.chooseMode(.steer)
        store.draft?.text = "Change course"
        await store.send()
        try await eventually("steering before follow-up") {
            store.detail?.current?.running == false && store.detail?.events.last?.text == "Later delivered"
        }
        let log = store.detail!.events
        let sent = log.filter { $0.delivery == "sent" }
        precondition(sent.map(\.kind) == ["follow_up", "steer"])
        precondition(log.filter(\.isPrompt).map(\.kind) == ["prompt", "follow_up", "steer"])
        precondition(log.allSatisfy { !$0.canFold })
        precondition(log.contains { $0.kind == "tool-error" && $0.text.lowercased().contains("skipped") })
        precondition(!FileManager.default.fileExists(atPath: project + "/steer-pending.txt"))
        await store.respond(in: session.id, to: approval, allow: true)
        precondition(!store.canResend(sent[0]))
        store.chooseMode(.agent)
        store.draft?.text = "wait here before stop"
        await store.send()
        try await eventually("interruptible turn") { store.detail?.live.partial == "Hello " }
        let active = store.detail!
        precondition(active.live.turn != turn)
        precondition(active.events.last?.isPrompt == true)
        precondition(!inspection.matches(active))
        await store.stop(displayed: review)
        precondition(store.detail?.current?.running == true)
        store.chooseMode(.followUp)
        store.draft?.text = "Unsent after abort"
        await store.send()
        try await eventually("unsent queued") { store.detail?.events.last?.delivery == "queued" }
        store.chooseMode(.steer)
        store.draft?.text = "Wrong turn"
        await store.stop(displayed: active)
        try await eventually("interrupted queue") { store.detail?.current?.running == false }
        let unsent = store.detail!.events.first { $0.delivery == "unsent" }!
        precondition(store.detail!.events.contains {
            $0.kind == "assistant" && $0.text.hasPrefix("[Interrupted response]") && $0.text.contains(active.live.partial)
        })
        precondition(unsent.deliveryTitle == "Unsent" && !store.canResend(unsent))
        await store.send(displayed: active)
        precondition(store.draft?.text == "Wrong turn" && store.error != nil)
        store.error = nil
        store.discardComposer()
        precondition(store.canResend(unsent))
        var changed = unsent
        changed.delivery = "unconfirmed"
        precondition(changed.deliveryTitle == "Delivery unconfirmed" && !store.canResend(changed))
        precondition(!store.canResend(Entry(id: unsent.id, author: 999, time: unsent.time, name: "Other",
                                            kind: unsent.kind, text: unsent.text, detail: "", delivery: "unsent")))
        store.editForResend(unsent)
        precondition(store.draft?.text == "Unsent after abort" && store.draft?.audience == .agent)
        precondition(!store.canResend(unsent) && !store.busy && store.detail?.current?.running == false)
        let history = try await api.read(id: session.id, frame: "delivery", revision: 0, instance: "")
        precondition(history?.0.events.filter { $0.text == "Unsent after abort" }.count == 1)
        store.draft?.text = "Choose format"
        await store.send()
        try await eventually("clarification") { store.detail?.pendingDecision?.method == "select" }
        let question = store.detail!.pendingDecision!
        precondition(ToolDecisionReview(store.detail!)?.question == "Which format?")
        await store.respond(in: session.id, to: question, allow: true, text: "JSON")
        try await eventually("answer submitted") { store.detail?.events.last?.text == "Format selected" }
        store.draft?.text = "Choose format"
        await store.send()
        try await eventually("second clarification") { store.detail?.pendingDecision?.method == "select" }
        let next = store.detail!.pendingDecision!
        await store.respond(in: session.id, to: next, allow: false, text: "unsent draft", custom: true)
        try await eventually("skip discards the draft and returns to chat") {
            store.detail?.pendingDecision == nil && store.detail?.events.last?.text == "Which format?"
        }
        // A review covers one prompt, and the next one stays read-only.
        store.discardComposer()
        store.chooseMode(.review)
        precondition(store.draft?.audience == .review)
        store.draft?.text = "Review once"
        await store.send()
        try await eventually("reviewed once") {
            store.detail?.current?.running == false && store.detail?.events.contains { $0.text == "Review once" } == true
        }
        precondition(store.detail!.events.contains { $0.detail.contains("Reviewing HEAD to working tree") })
        precondition(store.draft?.audience == .inspect && store.draft?.text == "")
    }
}
