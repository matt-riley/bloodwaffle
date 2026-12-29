import Foundation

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
        sibling.draft?.text = "Pending in another window"
        do {
            try await visitor.signOut(everywhere: false, windows: targets)
            preconditionFailure("Lost another window’s unsaved draft")
        } catch ClientError.rejected {}
        precondition(sibling.draft?.text == "Pending in another window" && !visitor.expired)
        sibling.discardComposer()
        try await visitor.signOut(everywhere: false, windows: targets)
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
        let revokedID = active.first { !$0.current }!.id
        thirdStore.draft?.text = "Unsaved work on another device"
        do {
            try await second.revokeDevice(revokedID)
            preconditionFailure("Revocation discarded a device’s draft")
        } catch ClientError.rejected {}
        precondition(thirdStore.hasUnsent && !thirdStore.expired)
        thirdStore.discardComposer()
        try await second.revokeDevice(revokedID)
        precondition(thirdStore.expired && thirdStore.snapshot == nil && !second.expired)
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
        fourthStore.draft?.text = "Retain on failed sign-out"
        do {
            try await second.signOut(everywhere: true, windows: targets + [fourthStore])
            preconditionFailure("Sign out everywhere ignored another active device")
        } catch ClientError.rejected {}
        fourthStore.discardComposer()
        try await second.signOut(everywhere: true, windows: targets + [fourthStore])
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
