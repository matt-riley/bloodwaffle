import Foundation
import WaffleCore

extension NativeIntegration {
    static func verifyAccessLabels() throws {
        let sample = """
        {"id":22,"name":"Guest","role":4,"assigned":0,"direct":true,"work":false,
        "blocked":false,"isGroup":false,"members":[],"accessSource":"ancestor-group"}
        """
        let decoder = JSONDecoder()
        let labels = ["direct": "Direct grant here", "owner": "Workspace owner", "group": "Group grant here",
                      "ancestor": "Grant on a parent", "ancestor-group": "Group grant on a parent"]
        for (source, label) in labels {
            precondition(WorkspaceRole.sourceLabel(source) == label)
        }
        precondition(WorkspaceRole.sourceLabel("") == "Source unavailable")
        let row = try decoder.decode(AccessPanel.Principal.self, from: Data(sample.utf8))
        precondition(row.assignedRole == "None" && row.effectiveRole == "Admin")
        precondition(row.sourceLabel == "Group grant on a parent")
        let old = sample.replacingOccurrences(of: ",\"accessSource\":\"ancestor-group\"", with: "")
        let legacy = try decoder.decode(AccessPanel.Principal.self, from: Data(old.utf8))
        precondition(legacy.sourceLabel == "Source unavailable")
        let unfamiliar = sample.replacingOccurrences(of: "ancestor-group", with: "future")
        let unknown = try decoder.decode(AccessPanel.Principal.self, from: Data(unfamiliar.utf8))
        precondition(unknown.sourceLabel == "Source unavailable")
        let now = Date(timeIntervalSince1970: 1_000)
        let active = try decoder.decode(AccessPanel.Invitation.self,
            from: Data(#"{"id":7,"role":1,"expires":1000001}"#.utf8))
        let expired = try decoder.decode(AccessPanel.Invitation.self,
            from: Data(#"{"id":8,"role":1,"expires":1000000}"#.utf8))
        precondition(active.status(at: now) == "Pending" && expired.status(at: now) == "Expired")
    }

    static func verifyDirectory(api: WorkspaceAPI, account: WorkspaceAPI, visitor: WorkspaceStore, who: UInt64,
                                parent: UInt64, child: UInt64) async throws {
        try verifyAccessLabels()
        let directory = AccessEditor(api: api, id: 1)
        let share = AccessEditor(api: api, id: child)
        try await directory.load()
        try await share.load()
        precondition(share.panel?.entry(1)?.canEdit(by: who) == false)
        precondition(share.panel?.entry(1)?.accessSource == "owner")
        precondition(share.panel?.entry(who)?.accessSource == "direct")
        precondition(visitor.detail?.accessSource == "direct")
        let team = try await directory.change(Command(op: "group", name: "Writers")).id
        try await share.load()
        try await share.change(Command(op: "grant", id: child, subject: team, role: 3))
        try await directory.load()
        try await directory.change(Command(op: "member", id: team, subject: who, flag: true))
        precondition(directory.panel?.entry(team)?.members == [who])
        try await share.load()
        try await share.change(Command(op: "inherit", id: child, subject: who))
        precondition(share.panel?.entry(who)?.role == 3 && share.panel?.entry(who)?.direct == false)
        precondition(share.panel?.entry(who)?.accessSource == "group")
        try await directory.load()
        try await directory.change(Command(op: "work", subject: who, flag: true))
        visitor.refresh()
        try await eventually("machine permission") { visitor.detail?.canReview == true }
        precondition(visitor.detail?.accessSource == "group")
        precondition(!visitor.canUseLocalFiles)
        do {
            _ = try await visitor.gitBranches(project: child, folder: visitor.detail!.folder)
            preconditionFailure("Remote machine access enabled local Git")
        } catch ClientError.rejected {}
        let path = "Samples/résumé.txt"
        let file = try await account.files(id: child, path: path, folder: visitor.detail!.folder)
        let preview = ProjectDraft(id: child, folder: visitor.detail!.folder, path: path, file: file, allowReadOnly: true)
        precondition(preview?.readOnly == true && preview?.text == file.text, "Remote Quick Open must be read only")
        visitor.openTerminal()
        let terminal = visitor.terminal!
        terminal.start()
        try await eventually("guest terminal") { terminal.connected }
        try await directory.change(Command(op: "work", subject: who, flag: false))
        visitor.refresh()
        try await eventually("revoked terminal") { terminal.ended && visitor.terminal == nil && visitor.detail?.work == false }
        precondition(visitor.detail?.current?.canWrite == true)
        precondition(visitor.detail?.conversationStart?.guidance.contains("request an agent run") == true)
        do {
            _ = try await account.perform(Command(op: "group", name: "Forbidden"))
            preconditionFailure("Non-owner made a group")
        } catch ClientError.rejected {}
        let adminLink = try await api.issueLink(.invite, id: parent, role: 4, stamp: nil, host: "")
        let admin = try await WorkspaceAPI.connect(adminLink, name: "Item Admin")
        let identity = try await admin.api.read(id: parent, frame: "second", revision: 0, instance: "")!.0.who
        let other = AccessEditor(api: admin.api, id: child)
        try await other.load()
        precondition(other.panel?.entry(team)?.members.isEmpty == true)
        precondition(other.panel?.entry(who)?.accessSource == "")
        precondition(other.panel?.entry(identity)?.accessSource == "ancestor")
        _ = try await other.issue(.invite, for: child, role: 2, host: "")
        precondition(other.panel?.invites.count == 1)
        let hidden = try await api.issueLink(.invite, id: child, role: 1, stamp: nil, host: "")
        try await other.load()
        precondition(other.panel?.invites.count == 1)
        try await share.load()
        precondition(share.panel?.invites.count == 2)
        let revoked = share.panel!.invites.last!
        try await share.change(Command(op: "withdraw", id: child, subject: revoked.id))
        do {
            _ = try await account.accept(hidden)
            preconditionFailure("Withdrew an invitation but it still worked")
        } catch ClientError.rejected {}
        try await share.change(Command(op: "grant", id: child, subject: identity, role: 0))
        precondition(share.panel?.entry(identity)?.assignedRole == "None" && share.panel?.entry(identity)?.role == 4)
        precondition(share.panel?.entry(identity)?.accessSource == "ancestor")
        do {
            try await other.change(Command(op: "privacy", id: child, flag: true))
            preconditionFailure("An outdated share panel overwrote newer changes")
        } catch ClientError.rejected {}
        try await share.change(Command(op: "privacy", id: child, flag: true))
        precondition(share.panel?.isolated == true && share.panel?.entry(identity)?.role == 4)
        precondition(share.panel?.entry(team)?.assignedRole == "Editor")
        try await share.change(Command(op: "privacy", id: child, flag: false))
        precondition(share.panel?.isolated == false && share.panel?.entry(team)?.assigned == 3)
        try await directory.load()
        try await directory.change(Command(op: "work", subject: identity, flag: true))
        try await directory.change(Command(op: "block", subject: identity, flag: true))
        do {
            _ = try await admin.api.devices()
            preconditionFailure("Blocked account retained its device")
        } catch ClientError.expired {}
        try await directory.change(Command(op: "block", subject: identity, flag: false))
        precondition(directory.panel?.entry(identity)?.work == false && directory.panel?.entry(identity)?.blocked == false)
    }
}
