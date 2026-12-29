import Foundation
import Synchronization

extension NativeIntegration {
    static func verifyConnections(_ link: String) async throws {
        let releases = Mutex(0)
        let policy = ConnectionPolicy(responseBytes: 1024, patchBytes: 4, reviewTime: .milliseconds(1500),
                                      onInvalidation: { releases.withLock { $0 += 1 } })
        try await exerciseConnection(link, policy: policy)
        try await eventually("all independent sessions invalidated") { releases.withLock { $0 == 9 } }
    }

    private static func exerciseConnection(_ link: String, policy: ConnectionPolicy) async throws {
        guard let api = WorkspaceAPI(link: link, policy: policy) else { exit(1) }
        let first = WorkspaceStore(api: api)
        let sibling = WorkspaceStore(api: api)
        first.close()
        defer { sibling.close() }
        for _ in 0..<4 {
            do {
                _ = try await api.joinInvitation("invalid", name: "Retry")
                preconditionFailure("An expired invitation was accepted.")
            } catch ClientError.rejected {}
            let joined = try await api.joinInvitation("fresh", name: "Guest")
            let window = WorkspaceStore(api: joined)
            window.close()
        }
        let devices = try await sibling.api.devices()
        precondition(devices.isEmpty)

        for id: UInt64 in [1, 2] {
            do {
                _ = try await api.changes(id: id)
                preconditionFailure("A changed cursor or a stationary page was accepted.")
            } catch ClientError.malformed {}
        }
        do {
            _ = try await api.changes(id: 3)
            preconditionFailure("A pending review outlived its budget.")
        } catch ClientError.timeout {}
        let loading = Task { try await api.changes(id: 4) }
        // The proxy acknowledges only after the client has a ticket and
        // has started waiting for a poll response.
        _ = try await api.perform(Command(op: "barrier"))
        loading.cancel()
        do {
            _ = try await loading.value
            preconditionFailure("Cancellation returned a partial page.")
        } catch is CancellationError {}
        do {
            _ = try await api.changes(id: 5)
            preconditionFailure("A stalled response never timed out.")
        } catch ClientError.timeout {}
        for id: UInt64 in [6, 7] {
            do {
                _ = try await api.changes(id: id)
                preconditionFailure("An oversized reply was accepted.")
            } catch ClientError.responseTooLarge {}
        }
        do {
            _ = try await api.changes(id: 8)
            preconditionFailure("Pages exceeded the assembled patch limit.")
        } catch ClientError.patchTooLarge {}
        let complete = try await api.changes(id: 9)
        precondition(complete.patch == "xxx")
    }
}
