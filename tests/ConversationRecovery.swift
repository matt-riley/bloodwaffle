import Foundation

extension NativeIntegration {
    static func verifyConversationRecovery(api: WorkspaceAPI, session: UInt64) async throws {
        let fm = FileManager.default
        let dir = fm.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        try fm.createDirectory(at: dir, withIntermediateDirectories: false)
        defer { try? fm.removeItem(at: dir) }
        let archive = ConversationArchive(directory: dir)
        let first = WorkspaceStore(api: api, messages: archive)
        let other = WorkspaceStore(api: api, messages: archive)
        defer { first.close(); other.close() }
        first.select(session)
        other.select(session)
        try await eventually("two drafts") { first.detail != nil && other.detail != nil }
        first.draft?.audience = .team
        first.draft?.text = "keep for team"
        precondition(first.hasUnsent && !archive.enabled && !fm.fileExists(atPath: archive.url.path))
        first.setConversationRecovery(true)
        other.draft?.audience = .agent
        other.draft?.text = "private prompt"
        other.draft?.model = "never-persist-this-model"
        precondition(archive.flush() && archive.enabled)
        let firstLayout = first.windowLayout, otherLayout = other.windowLayout
        precondition(firstLayout.windowID != otherLayout.windowID)
        let encoded = try String(contentsOf: archive.url, encoding: .utf8)
        let mode = try fm.attributesOfItem(atPath: archive.url.path)[.posixPermissions] as? Int
        precondition(mode == 0o600 && !encoded.contains("never-persist") && !encoded.contains("requestId"))
        let restart = ConversationArchive(directory: dir)
        let recovered = WorkspaceStore(api: api, restoring: firstLayout, messages: restart)
        let alternate = WorkspaceStore(api: api, restoring: otherLayout, messages: restart)
        defer { recovered.close(); alternate.close() }
        recovered.refresh()
        alternate.refresh()
        try await eventually("restored drafts") { recovered.detail != nil && alternate.detail != nil }
        precondition(recovered.draft?.text == "keep for team" && recovered.draft?.audience == .team)
        precondition(alternate.draft?.text == "private prompt" && alternate.draft?.audience == .agent)
        precondition(!alternate.retryingSend && !recovered.retryingSend)
        recovered.draft?.text = "updated team text"
        recovered.refresh()
        try await Task.sleep(for: .milliseconds(50))
        precondition(recovered.draft?.text == "updated team text")
        await recovered.send()
        try await eventually("team acknowledgement") { recovered.detail?.events.last?.text == "updated team text" }
        precondition(!recovered.hasUnsent && restart.flush())
        let after = try String(contentsOf: restart.url, encoding: .utf8)
        precondition(!after.contains("updated team text") && after.contains("private prompt"))
        alternate.discardComposer()
        precondition(!alternate.hasUnsent && restart.flush())
        alternate.draft?.text = "http://127.0.0.1:8080/#login=" + String(repeating: "a", count: 64)
        precondition(restart.flush())
        let safe = try String(contentsOf: restart.url, encoding: .utf8)
        precondition(!safe.contains("#login=") && !safe.contains("private prompt"))
        try fm.setAttributes([.posixPermissions: 0o755], ofItemAtPath: restart.url.deletingLastPathComponent().path)
        alternate.draft?.text = "storage failed"
        precondition(!restart.flush() && restart.warning != nil && alternate.draft?.text == "storage failed")
        try fm.setAttributes([.posixPermissions: 0o700], ofItemAtPath: restart.url.deletingLastPathComponent().path)
        alternate.draft?.text = "storage restored"
        precondition(restart.flush() && restart.warning == nil)
        recovered.setConversationRecovery(false)
        precondition(!restart.enabled && !fm.fileExists(atPath: restart.url.path))
        precondition(alternate.draft?.text == "storage restored")
    }
}
