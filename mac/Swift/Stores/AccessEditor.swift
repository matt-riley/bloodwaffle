import Foundation
import Observation

@MainActor @Observable
package final class AccessEditor {
    private let api: WorkspaceAPI
    package let id: UInt64
    package private(set) var panel: AccessPanel?
    package private(set) var busy = false

    package init(api: WorkspaceAPI, id: UInt64) {
        self.api = api
        self.id = id
    }

    private func updated() async throws -> AccessPanel {
        let fresh = try await api.sharing(id)
        try Task.checkCancellation()
        guard !fresh.stamp.isEmpty else { throw ClientError.malformed }
        return fresh
    }

    package func load() async throws {
        guard !busy else { return }
        busy = true
        defer { busy = false }
        do { panel = try await updated() }
        catch { panel = nil; throw error }
    }

    private func apply<T: Sendable>(_ operation: (String) async throws -> T) async throws -> T {
        guard !busy, let current = panel else { throw ClientError.rejected("Reload the access list.") }
        busy = true
        defer { busy = false }
        do {
            let result = try await operation(current.stamp)
            panel = try await updated()
            return result
        } catch {
            panel = try? await updated()
            throw error
        }
    }

    @discardableResult
    package func change(_ command: Command) async throws -> Answer {
        try await apply { stamp in
            try await api.perform(command.reviewedAccess(stamp))
        }
    }

    package func issue(_ kind: WorkspaceLink.Kind, for target: UInt64, role: UInt64 = 0, host: String) async throws -> WorkspaceLink {
        try await apply { stamp in
            try await api.issueLink(kind, id: target, role: role, stamp: stamp, host: host)
        }
    }
}
