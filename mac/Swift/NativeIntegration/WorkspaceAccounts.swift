import Foundation
import WaffleCore

extension NativeIntegration {
    static func verifyAccounts(api: WorkspaceAPI, project: String) async throws {
        let key = String(repeating: "a", count: 64)
        let remote = try WorkspaceLink("https://team.example.org/#invite=" + key)
        precondition(remote.origin == "https://team.example.org" && remote.kind == .invite && !remote.local)
        precondition(!String(describing: remote).contains(key) && !String(reflecting: remote).contains(key))
        for value in ["http://team.example.org/#login=", "https://example.org:443@evil.invalid/#invite=",
                      "file:///tmp/#login=", "http://127.0.0.1:8000/#owner=", "https://example.org/other#login=",
                      "https://example.org/?query#login=", "https://example.org/#invite=x",
                      "http://127.0.0.1:9999.evil.invalid/#login=", "https://evil.invalid\\@good.example/#login="] {
            precondition((try? WorkspaceLink(value + key)) == nil)
        }
        let root = try await api.perform(Command(op: "create", id: 2, name: "Team", kind: "project", flag: true, folder: project))
        let child = try await api.perform(Command(op: "create", id: root.id, name: "One session", kind: "session"))
        let extra = try await api.perform(Command(op: "create", id: root.id, name: "More notes", kind: "document", text: "Shared"))
        let local = try await api.read(id: root.id, frame: "test", revision: 0, instance: "")!.0
        precondition(local.current?.isolated == true)
        let publicLink = try await api.issueLink(.invite, id: child.id, role: 1, stamp: nil, host: "team.example.org:8888")
        precondition(publicLink.origin == "https://team.example.org:8888" && !publicLink.local)
        let pending = try await api.sharing(child.id).invites
        do {
            _ = try await api.issueLink(.invite, id: child.id, role: 1, stamp: nil, host: "user@invalid.example.org")
            preconditionFailure("Invalid public host accepted")
        } catch ClientError.rejected {}
        let panel = try await api.sharing(child.id)
        precondition(panel.invites.count == pending.count, "An invalid public host must not leave an unused credential")
        _ = try await api.perform(Command(op: "withdraw", id: child.id, subject: pending[0].id))
        let fresh = try await api.sharing(child.id)
        let link = try await api.issueLink(.invite, id: child.id, role: 1, stamp: fresh.stamp, host: "")
        precondition(link.local && link.origin == api.origin && link.kind == .invite)
        let guest = try await WorkspaceAPI.connect(link, name: "Partner")
        precondition(guest.destination == child.id && !guest.api.localOwner)
        let owner = WorkspaceStore(api: api)
        let localDraft = ConversationArchive(directory: URL(fileURLWithPath: project))
        let visitor = WorkspaceStore(api: guest.api, restoring: owner.windowLayout, messages: localDraft)
        defer { visitor.close(); owner.close() }
        owner.select(root.id)
        visitor.select(child.id)
        try await eventually("joined isolated item") { visitor.detail?.selected == child.id && owner.detail?.selected == root.id }
        let who = visitor.detail!.who
        precondition(visitor.messages == nil && visitor.detail?.rows.map(\.id) == [child.id])
        precondition(visitor.detail?.current?.parent == 0 && !visitor.detail!.work && visitor.detail!.current?.role == 1)
        precondition(visitor.detail?.conversationStart?.title == "One session")
        precondition(visitor.detail?.conversationStart?.identity == "Partner · Viewer")
        precondition(visitor.detail?.conversationStart?.recent.isEmpty == true)
        precondition(visitor.detail?.conversationStart?.guidance == "Ask an Admin for permission to reply.")
        precondition(owner.detail?.conversationStart?.recent.map(\.id) == [child.id])
        precondition(!visitor.canUseLocalFiles && !visitor.canConfigure && visitor.detail!.current?.canWrite == false)
        do {
            _ = try await visitor.gitBranches(project: child.id, folder: project)
            preconditionFailure("Guest touched local Git")
        } catch ClientError.rejected {}
        do {
            _ = try await WorkspaceAPI.connect(link, name: "Second")
            preconditionFailure("Invitation reused")
        } catch ClientError.rejected {}
        do {
            _ = try await guest.api.sharing(1)
            preconditionFailure("Guest accessed directory")
        } catch ClientError.rejected {}
        do {
            _ = try await guest.api.accept(remote)
            preconditionFailure("An invitation from another origin was submitted")
        } catch ClientError.rejected {}
        let earlier = try await guest.api.devices()
        precondition(earlier.count == 1 && earlier[0].current && earlier[0].created > 0)
        let invitation = try await api.issueLink(.invite, id: extra.id, role: 2, stamp: nil, host: "")
        let joined = try await guest.api.accept(invitation)
        precondition(joined == extra.id)
        let after = try await guest.api.devices()
        precondition(earlier == after)
        try await verifyDirectory(api: api, account: guest.api, visitor: visitor, who: who, parent: root.id, child: child.id)
        try await verifyDevices(api: api, account: guest.api, visitor: visitor, who: who, id: child.id)
    }
}
