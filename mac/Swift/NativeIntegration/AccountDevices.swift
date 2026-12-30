import Foundation
import WaffleCore

extension NativeIntegration {
    static func verifyDevices(api: WorkspaceAPI, account: WorkspaceAPI, visitor: WorkspaceStore,
                              who: UInt64, id: UInt64) async throws {
        let directory = AccessEditor(api: api, id: 1)
        try await directory.load()
        let revoked = try await directory.issue(.login, for: who, host: "")
        let links = try await api.devices().filter(\.pending)
        let match = links.first { $0.name == "Partner" }!
        _ = try await api.perform(Command(op: "revoke", id: match.id))
        do {
            _ = try await WorkspaceAPI.connect(revoked, name: "")
            preconditionFailure("Revoked login was accepted")
        } catch ClientError.rejected {}
        let another = try await account.issueLink(.login, id: who, stamp: nil, host: "")
        let other = try await WorkspaceAPI.connect(another, name: "")
        precondition(!other.api.localOwner && other.destination == nil)
        let user = try await other.api.read(id: id, frame: "second", revision: 0, instance: "")!.0.who
        precondition(user == who)
        _ = try await account.perform(Command(op: "profile", name: "Renamed"))
        let second = WorkspaceStore(api: other.api)
        let sibling = WorkspaceStore(api: account)
        defer { second.close(); sibling.close() }
        second.select(id)
        sibling.select(id)
        try await eventually("second device") { second.detail?.name == "Renamed" && sibling.detail?.selected == id }
        let targets = [visitor, sibling, second]
        visitor.accountWindows = { targets }
        sibling.accountWindows = { targets }
        defer { visitor.accountWindows = nil; sibling.accountWindows = nil; second.accountWindows = nil }
        let rejected = visitor.accountAction(.profile("Reject profile"))!
        precondition(visitor.busy && visitor.closeBlocked && visitor.accountAction(.reload) == nil)
        let duplicate = sibling.accountAction(.profile("Duplicate profile"))!
        do {
            _ = try await duplicate.value
            preconditionFailure("An account mutation raced the first window.")
        } catch ClientError.rejected(let message) { precondition(message.contains("other window")) }
        _ = try await api.perform(Command(op: "release-profile"))
        do {
            _ = try await rejected.value
            preconditionFailure("An account failure was hidden.")
        } catch ClientError.rejected(let message) { precondition(message == "Profile rejected") }
        precondition(!visitor.busy && !visitor.closed && !sibling.expired)
        let saved = visitor.accountAction(.profile("Renamed again"))!
        precondition(visitor.busy && visitor.accountAction(.reload) == nil)
        _ = try await api.perform(Command(op: "release-profile"))
        let update = try await saved.value
        precondition(!visitor.busy && update.devices != nil)
        sibling.draft?.text = "Pending in another window"
        do {
            _ = try await visitor.accountAction(.signOut(everywhere: false))!.value
            preconditionFailure("Lost another window’s unsaved draft")
        } catch ClientError.rejected {}
        precondition(sibling.draft?.text == "Pending in another window" && !visitor.expired)
        sibling.discardComposer()
        _ = try await visitor.accountAction(.signOut(everywhere: false))!.value
        precondition(visitor.expired && sibling.expired && visitor.snapshot == nil && !second.expired)
        let devices = try await other.api.devices()
        precondition(devices.count == 1 && devices.first?.current == true)
        let thirdLink = try await other.api.issueLink(.login, id: who, stamp: nil, host: "")
        let third = try await WorkspaceAPI.connect(thirdLink, name: "")
        do {
            _ = try await WorkspaceAPI.connect(thirdLink, name: "")
            preconditionFailure("A device link was accepted twice")
        } catch ClientError.rejected {}
        let thirdStore = WorkspaceStore(api: third.api)
        defer { thirdStore.close() }
        thirdStore.select(id)
        try await eventually("third device") { thirdStore.detail?.selected == id }
        second.accountWindows = { [weak thirdStore] in [thirdStore].compactMap { $0 } }
        let active = try await other.api.devices()
        let reviewed = active.first { !$0.current }!
        thirdStore.draft?.text = "Unsaved work on another device"
        do {
            _ = try await second.accountAction(.revoke(reviewed))!.value
            preconditionFailure("Revocation discarded a device’s draft")
        } catch ClientError.rejected {}
        precondition(thirdStore.hasUnsent && !thirdStore.expired)
        thirdStore.discardComposer()
        _ = try await api.perform(Command(op: "hold-revoke", id: reviewed.id))
        let revoking = second.accountAction(.revoke(reviewed))!
        precondition(second.busy && second.accountAction(.reload) == nil)
        _ = try await api.perform(Command(op: "release-revoke"))
        _ = try await revoking.value
        precondition(!second.busy && thirdStore.expired && thirdStore.snapshot == nil && !second.expired)
        do {
            _ = try await second.accountAction(.revoke(reviewed))!.value
            preconditionFailure("A stale device list was accepted.")
        } catch ClientError.rejected(let message) { precondition(message.contains("list of devices changed")) }
        let fourthLink = try await other.api.issueLink(.login, id: who, stamp: nil, host: "")
        let fourth = try await WorkspaceAPI.connect(fourthLink, name: "")
        let fourthStore = WorkspaceStore(api: fourth.api)
        defer { fourthStore.close() }
        fourthStore.select(id)
        try await eventually("new sign-in") { fourthStore.detail?.selected == id }
        do {
            _ = try await third.api.devices()
            preconditionFailure("Revoked device retained access")
        } catch ClientError.expired {}
        let unused = try await other.api.issueLink(.login, id: who, stamp: nil, host: "")
        precondition(fourthStore.detail?.who == who && !fourthStore.expired)
        second.accountWindows = { targets + [fourthStore] }
        fourthStore.draft?.text = "Retain on failed sign-out"
        do {
            _ = try await second.accountAction(.signOut(everywhere: true))!.value
            preconditionFailure("Sign out everywhere ignored another active device")
        } catch ClientError.rejected {}
        fourthStore.discardComposer()
        _ = try await second.accountAction(.signOut(everywhere: true))!.value
        precondition(fourthStore.expired && fourthStore.snapshot == nil)
        for device in [other.api, fourth.api] {
            do {
                _ = try await device.devices()
                preconditionFailure("A device survived sign out everywhere")
            } catch ClientError.expired {}
        }
        do {
            _ = try await WorkspaceAPI.connect(unused, name: "")
            preconditionFailure("Sign out everywhere left a link active")
        } catch ClientError.rejected {}
        precondition(second.expired && second.snapshot == nil && second.draft == nil)
    }
}
