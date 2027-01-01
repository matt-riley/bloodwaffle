import Foundation
import WaffleCore

extension NativeIntegration {
    static func verifyTranscriptRows() {
        func read(_ id: UInt64, detail: String = #"{"path":"file.swift"}"#) -> Entry {
            Entry(id: id, author: 0, time: id, name: "read", kind: "tool", text: "Result \(id)", detail: detail)
        }
        func message(_ id: UInt64, _ kind: String) -> Entry {
            Entry(id: id, author: 1, time: id, name: "Taylor", kind: kind, text: "Check this", detail: "")
        }
        let prompt = message(1, "prompt")
        let report = Entry(id: 2, author: 0, time: 2, name: "Verification", kind: "verification",
                           text: "No recorded checks", detail: "")
        let person = Entry(id: 3, author: 2, time: 3, name: "Team message", kind: "message",
                           text: "A human message", detail: "")
        precondition(report.transcriptRole == nil, "A system report should identify itself once")
        precondition(person.transcriptRole == "Team message", "A display name must not hide a person's role")
        precondition(prompt.transcriptRole == "Prompt")
        func comparison(_ text: String, kind: String = "tool") -> Entry {
            Entry(id: 9, author: 0, time: 9, name: "review_changes", kind: kind, text: text, detail: "{}")
        }
        precondition(comparison("Comparison\nIncomplete patch. Only masked.\n").reviewGap == "Incomplete patch. Only masked.")
        precondition(comparison("Comparison\n\n1 + Incomplete patch. Project text").reviewGap == nil)
        let reads = (1...20).map { read(UInt64($0 * 2)) }
        let rows = TranscriptRow.rows([prompt] + reads)
        precondition(rows.count == 2 && rows[1].summary == "20 reads")
        precondition(rows[1].entries.map(\.id) == reads.map(\.id))
        precondition(rows[1].entries.map(\.text) == reads.map(\.text))
        precondition(TranscriptRow.rows([prompt, reads[0]]).last?.id == rows[1].id)
        precondition(TranscriptRow.rows(reads).count == 20, "A trimmed head has no proven turn")
        let approval = Entry(id: 1, author: 3, time: 1, name: "Drew", kind: "notice",
                             text: "Approved the request to run the agent.", detail: "")
        let distinct = [read(2), read(3, detail: #"{"path":"other.swift"}"#)]
        precondition(approval.transcriptRole == "Approval")
        precondition(TranscriptRow.rows([approval] + distinct).compactMap(\.summary) == ["Read 2 files"])
        let stopped = Entry(id: 4, author: 0, time: 4, name: "Bloodwaffle", kind: "notice",
                            text: "Stopped.", detail: "")
        let masked = read(3, detail: #"{"withheld":true,"path":"not-a-preview"}"#)
        let partial = Entry(id: 3, author: 0, time: 3, name: "read", kind: "tool",
                            text: "Result [redacted]", detail: #"{"path":"file.swift"}"#)
        for result in [masked, partial] {
            precondition(TranscriptRow.rows([approval, read(2), result]).count == 3)
        }
        precondition(TranscriptRow.rows([approval] + distinct + [stopped, read(5), read(6)]).count == 5)
        let untrusted = Entry(id: 3, author: 2, time: 3, name: "read", kind: "tool",
                              text: "Result", detail: #"{"path":"other.swift"}"#)
        precondition(TranscriptRow.rows([prompt, read(2), untrusted, read(4)]).count == 4)

        let edit = Entry(id: 44, author: 0, time: 44, name: "edit", kind: "tool", text: "Updated", detail: "{}")
        let failure = Entry(id: 47, author: 0, time: 47, name: "read", kind: "tool-error",
                            text: "Blocked. File unavailable", detail: #"{"path":"file.swift"}"#)
        let log = [prompt] + reads + [message(41, "message"), read(42), read(43), edit, read(45), read(46),
                                      failure, read(48), message(49, "prompt"), read(50), read(51)]
        let mixed = TranscriptRow.rows(log)
        precondition(mixed.map(\.id) == [1, 2, 41, 42, 44, 45, 47, 48, 49, 50])
        precondition(mixed.flatMap(\.entries).map(\.id) == log.map(\.id))
        precondition(mixed.compactMap(\.summary) == ["20 reads", "2 reads", "2 reads", "2 reads"])
        for boundary in [read(0), read(2), read(3, detail: ""), read(3, detail: "{"),
                         read(3, detail: #"{"path":"[redacted]"}"#), message(3, "unknown")] {
            let entries = [prompt, read(2), boundary, read(4)]
            precondition(TranscriptRow.rows(entries).allSatisfy { $0.summary == nil })
        }
    }

    static func verifyConversationRecovery(api: WorkspaceAPI, session: UInt64) async throws {
        verifyTranscriptRows()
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
        precondition(first.hasUnsavedWork && !other.hasUnsavedWork)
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
        precondition(recovered.hasUnsavedWork && alternate.hasUnsavedWork)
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
        precondition(!recovered.hasUnsavedWork && alternate.hasUnsavedWork)
        let after = try String(contentsOf: restart.url, encoding: .utf8)
        precondition(!after.contains("updated team text") && after.contains("private prompt"))
        alternate.discardComposer()
        precondition(!alternate.hasUnsent && restart.flush())
        precondition(!alternate.hasUnsavedWork)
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
