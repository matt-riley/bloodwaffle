import Foundation
import WaffleCore

extension NativeIntegration {
    static func verifyProjection(api: WorkspaceAPI) async throws {
        let doc = try await api.perform(Command(op: "create", id: 2, name: "Original", kind: "document", text: "Native body"))
        let link = try await api.perform(Command(op: "invite", id: doc.id, role: 1))
        let reader = try await api.joinInvitation(link.token, name: "Projection reader")
        let (initial, instance) = try await api.read(id: doc.id, frame: "projection", revision: 0, instance: "")!
        precondition(initial.text == "Native body" && initial.rows.count > 1)
        let window = WorkspaceStore(api: api)
        window.offlineBackoffOverride = { _, attempt in
            attempt <= WorkspaceStore.defaultOfflineRetrySeconds ? .milliseconds(200) : .milliseconds(600)
        }
        defer { window.close() }
        window.select(doc.id)
        try await eventually("window with document") { window.detail?.selected == doc.id }
        _ = try await api.read(id: doc.id, frame: "disconnected", revision: 0, instance: "")
        window.refresh()
        try await eventually("offline window") { window.offline != nil }
        precondition(window.offline?.contains("Connection interrupted") == true && window.detail?.text == "Native body")
        precondition(window.connectionDetail == "HTTP 503" && window.error == nil)
        try await Task.sleep(for: .milliseconds(500))
        window.setVisible(false)
        _ = try await api.read(id: doc.id, frame: "reconnected", revision: 0, instance: "")
        window.setVisible(true)
        try await eventually("reconnected window") { window.offline == nil }
        precondition(window.connectionDetail == nil && window.detail?.text == "Native body")
        window.close()
        _ = try await api.perform(Command(op: "rename", id: doc.id, name: "Renamed"))
        let changed = try await api.read(id: doc.id, frame: "projection", revision: initial.revision,
                                         instance: instance, previous: initial)!.0
        precondition(changed.partialRows == true && changed.unchangedContent == true)
        precondition(changed.rows.map(\.id) == initial.rows.map(\.id))
        precondition(changed.text == initial.text && changed.current?.name == "Renamed")
        _ = try await api.perform(Command(op: "rename", id: doc.id, name: "Latest"))
        let recovered = try await api.read(id: doc.id, frame: "projection-mismatch", revision: changed.revision,
                                           instance: instance, previous: changed)!.0
        precondition(recovered.partialRows == false && recovered.text == initial.text && recovered.current?.name == "Latest")
        let shared = try await reader.read(id: doc.id, frame: "guest", revision: recovered.revision,
                                           instance: instance, previous: recovered)!.0
        precondition(shared.who != recovered.who && shared.rows.map(\.id) == [doc.id])
        precondition(shared.partialRows == false && shared.unchangedContent == false)
        _ = try await api.perform(Command(op: "edit", id: doc.id, version: 1, text: ""))
        let empty = try await reader.read(id: doc.id, frame: "guest", revision: shared.revision,
                                          instance: instance, previous: shared)!.0
        precondition(empty.current?.version == 2 && empty.text.isEmpty && empty.unchangedContent == false)
        _ = try await api.perform(Command(op: "grant", id: doc.id, subject: shared.who, role: 0))
        let lost = try await reader.read(id: doc.id, frame: "guest", revision: empty.revision,
                                         instance: instance, previous: empty)!.0
        precondition(lost.selected == 0 && lost.rows.isEmpty && lost.text.isEmpty && lost.partialRows == false)
    }
}
