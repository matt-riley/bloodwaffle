import Foundation

extension NativeIntegration {
    static func verifyRequests(api: WorkspaceAPI) async throws {
        let project = try await api.perform(Command(op: "create", id: 2, name: "Team work", kind: "project"))
        let a = try await api.perform(Command(op: "create", id: project.id, name: "Suggestion", kind: "session"))
        let b = try await api.perform(Command(op: "create", id: project.id, name: "Plan", kind: "session"))
        let invitation = try await api.issueLink(.invite, id: project.id, role: 2, stamp: nil, host: "")
        let guest = try await WorkspaceAPI.connect(invitation, name: "Requester")
        let writer = WorkspaceStore(api: guest.api)
        let first = WorkspaceStore(api: api)
        let other = WorkspaceStore(api: api)
        defer { writer.close(); first.close(); other.close() }
        writer.select(a.id)
        try await eventually("request audience") { writer.detail?.canRequest == true }
        let who = writer.detail!.who
        writer.chooseMode(.request)
        writer.draft?.text = "Team suggestion"
        await writer.send()
        precondition(writer.retryingSend && writer.draft?.text == "Team suggestion")
        writer.error = nil
        await writer.send()
        try await eventually("request retry") { writer.detail?.current?.pending == 1 && !writer.hasUnsent }
        precondition(writer.detail?.events.map(\.kind) == ["request"])
        precondition(writer.detail?.awaitingReview.isEmpty == true)
        writer.select(b.id)
        try await eventually("plan request audience") { writer.detail?.selected == b.id }
        writer.chooseMode(.requestPlan)
        writer.draft?.text = "Plan the guest change"
        await writer.send()
        try await eventually("guest plan suggestion") { writer.detail?.events.last?.text == "/plan Plan the guest change" }
        precondition(writer.detail?.current?.running == false)
        first.select(project.id)
        other.select(b.id)
        try await eventually("approval list") { first.detail?.awaitingReview.count == 2 && other.detail?.current?.pending == 1 }
        let requests = first.detail!.awaitingReview
        first.openRequest(requests.first { $0.id == a.id }!)
        try await eventually("reveal first request") { first.detail?.selected == a.id && first.revealedEvent != nil }
        await first.reviewRequest(in: a.id, event: first.revealedEvent!, run: false)
        try await eventually("decline from list") { first.detail?.awaitingReview.count == 1 }
        first.openRequest(first.detail!.awaitingReview.first!)
        try await eventually("second request") { first.detail?.selected == b.id && first.revealedEvent != nil }
        let event = first.revealedEvent!
        let race = [first, other].map { store in Task { await store.reviewRequest(in: b.id, event: event, run: true) } }
        for task in race { await task.value }
        try await eventually("one approval") {
            first.detail?.current?.running == false && first.detail?.awaitingReview.isEmpty == true &&
                first.detail?.events.contains { $0.kind == "assistant" } == true
        }
        precondition(first.detail?.events.filter { $0.kind == "approved" }.count == 1)
        precondition(first.detail?.status.contains("Read-only") == true)
        writer.draft?.text = "Keep my typed request"
        _ = try await api.perform(Command(op: "grant", id: b.id, subject: who, role: 1))
        writer.refresh()
        try await eventually("lost request permission") { writer.detail?.current?.role == 1 }
        await writer.send()
        precondition(writer.unsentRequests[b.id] == "Keep my typed request")
        _ = try await api.perform(Command(op: "inherit", id: b.id, subject: who))
        writer.refresh()
        try await eventually("request restored") { writer.detail?.canRequest == true }
        precondition(writer.draft?.text == "Keep my typed request" && writer.draft?.audience == .requestPlan)
        writer.discardComposer()
        precondition(!writer.hasUnsent)
    }
}
