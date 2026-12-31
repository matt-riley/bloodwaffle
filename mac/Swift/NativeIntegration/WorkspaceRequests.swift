import Foundation
import WaffleCore

extension NativeIntegration {
    // The browser participant pairs a second device. This path has no owner
    // link and must never be able to run the request or review it itself.
    static func requestFromSecondDevice(_ link: WorkspaceLink, id: UInt64) async throws {
        guard link.local, link.kind == .login else { throw ClientError.malformed }
        let device = try await WorkspaceAPI.connect(link, name: "")
        let guest = WorkspaceStore(api: device.api)
        defer { guest.close() }
        guest.select(id)
        try await eventually("paired participant session") { guest.detail?.selected == id }
        guard let state = guest.detail, state.current?.name == "Run the example",
              !state.work, state.current?.role == 2, state.canRequest, !state.canReview,
              state.events.isEmpty else { throw ClientError.rejected("Unexpected participant access") }
        guest.chooseMode(.request)
        guest.draft?.text = "Run one harmless check"
        await guest.send()
        try await eventually("one shared request") {
            guard let next = guest.detail, let entry = next.events.first else { return false }
            return next.events.count == 1 && entry.kind == "request" && entry.author == state.who &&
                next.current?.pending == 1 && next.current?.running == false && next.pendingRequest == nil &&
                guest.needsYouCount == 0 && !guest.hasUnsent
        }
        _ = try await device.api.perform(Command(op: "logout"))
    }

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
        writer.chooseMode(.agent)
        precondition(writer.draft?.audience == .team)
        var revoked = Draft(writer.detail!)
        revoked.audience = .steer
        revoked.text = "Retain the destination"
        revoked.targetTurn = "lost-turn"
        precondition(revoked.deliveryProblem(in: writer.detail!) != nil)
        precondition(revoked.audience == .steer && revoked.text == "Retain the destination")
        revoked.attachments = [PromptAttachment(name: "private.txt", size: 2, source: .local(Data([65, 66])))]
        revoked.model = "private/model"
        let retained = revoked.withoutMachineAccess(writer.detail!)
        precondition(retained.text == revoked.text && retained.audience == .steer && retained.targetTurn == nil)
        precondition(retained.attachments.isEmpty && retained.selectedModel == nil && retained.needsAttachmentReview)
        precondition(retained.deliveryProblem(in: writer.detail!) != nil)
        let who = writer.detail!.who
        writer.chooseMode(.request)
        writer.draft?.text = "Team suggestion"
        await writer.send()
        precondition(writer.retryingSend && writer.draft?.text == "Team suggestion")
        precondition(writer.error == nil)
        await writer.send(retryID: writer.pendingSend!.id)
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
        precondition(first.needsYouCount == 2 && writer.needsYouCount == 0)
        let route = first.detail!.reviewRoutes.first { $0.place.id == a.id }!
        first.openReview(route)
        try await eventually("reveal first request") { first.detail?.selected == a.id && first.revealedEvent != nil }
        await first.declineRequest(in: a.id, event: first.revealedEvent!)
        try await eventually("decline from list") { first.detail?.awaitingReview.count == 1 }
        first.openReview(route)
        precondition(!first.navigating && first.needsYouCount == 1)
        first.openRequest(first.detail!.awaitingReview.first!)
        try await eventually("second request") { first.detail?.selected == b.id && first.revealedEvent != nil }
        let event = first.revealedEvent!
        let previous = first.detail!.approving(event)!
        let request = first.detail!.events.first { $0.id == event }!
        precondition(request.name == "Requester" && previous.session == "Plan")
        precondition(previous.matches(first.detail))
        precondition(first.detail?.pendingRequest?.id == event && writer.detail?.pendingRequest == nil)
        precondition(!first.detail!.showsRequestInTranscript(request), "The pinned request has its own action")
        precondition(!writer.detail!.showsRequestInTranscript(request), "The requester cannot approve")
        var paired = first.detail!
        let next = Entry(id: event + 1, author: request.author, time: request.time, name: request.name,
                         kind: "request", text: "Check another change", detail: "")
        paired.events.append(next)
        precondition(paired.showsRequestInTranscript(next), "Other requests keep their review action")
        precondition(first.detail!.matchesRequest(request, in: b.id))
        precondition(!writer.detail!.matchesRequest(request, in: b.id))
        let changedName = Entry(id: request.id, author: request.author, time: request.time, name: "Other",
                                kind: "request", text: request.text, detail: request.detail)
        precondition(!first.detail!.matchesRequest(changedName, in: b.id))
        _ = try await api.perform(Command(op: "defaults", id: project.id, model: "localtest/test-model"))
        first.refresh()
        other.refresh()
        try await eventually("new approval destination") {
            [first, other].allSatisfy { $0.detail?.approval?.model == "localtest/test-model" }
        }
        precondition(!previous.matches(first.detail))
        precondition(first.detail?.pendingRequest?.id == event)
        await first.approve(previous)
        precondition(first.error != nil && first.detail?.current?.pending == 1)
        first.error = nil
        let race = [first, other].map { store in
            let review = store.detail!.approving(event)!
            return Task { await store.approve(review) }
        }
        for task in race { await task.value }
        try await eventually("one approval") {
            first.detail?.current?.running == false && first.detail?.awaitingReview.isEmpty == true &&
                first.detail?.events.contains { $0.kind == "assistant" } == true
        }
        precondition(first.needsYouCount == 0)
        precondition(first.detail?.pendingRequest == nil)
        precondition(first.detail?.events.filter { $0.kind == "approved" }.count == 1)
        precondition(!previous.matches(first.detail))
        precondition(first.detail?.status.contains("Read-only") == true)
        try await eventually("guest can read plan") { writer.detail?.planDocument != nil }
        let open = writer.detail!.actions.first { $0.op == "open" }!
        writer.openPlan(open)
        try await writer.readPlan()
        precondition(writer.currentPlan?.approval == nil && writer.currentPlan?.actions.contains { $0.op == "approve-plan" } == false)
        let document = writer.currentPlan!.selected
        let firstVersion = try await guest.api.history(id: document, version: 1)
        precondition(firstVersion.earlierVersions(than: 1).isEmpty)
        _ = try await api.perform(Command(op: "privacy", id: document, flag: true))
        writer.refresh()
        try await eventually("restricted plan") { writer.detail?.planDocument == nil }
        precondition(writer.planPane == nil && writer.currentPlan == nil)
        do {
            _ = try await guest.api.history(id: document, version: 1)
            preconditionFailure("Restricted history still visible")
        } catch ClientError.rejected {}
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
