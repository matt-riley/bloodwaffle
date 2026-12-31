import Foundation
import WaffleCore

extension NativeIntegration {
    static func verifyCloseReview(api: WorkspaceAPI, session: UInt64, project: String) async throws {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        try FileManager.default.createDirectory(at: root, withIntermediateDirectories: false)
        defer { try? FileManager.default.removeItem(at: root) }
        let archive = DraftArchive(directory: root)
        let messages = ConversationArchive(directory: root)
        let first = WorkspaceStore(api: api, messages: messages)
        let other = WorkspaceStore(api: api, recovery: archive, messages: messages)
        defer { first.close(); other.close() }
        first.select(session)
        other.select(session)
        try await eventually("close review windows") { first.detail != nil && other.detail != nil }
        first.editor = DocumentDraft(id: session)
        precondition(!first.hasUnsavedWork && !other.hasUnsavedWork)
        let clean = CloseReview([first]) { _ in preconditionFailure("Clean document asked to save") }
        precondition(clean != nil && !clean!.needsSave)
        try clean!.finish()
        first.editor = nil
        let made = try await api.perform(Command(op: "create", id: session, name: "Closing", kind: "document", text: "v1"))
        first.select(made.id)
        try await eventually("closing document") { first.detail?.current?.id == made.id }
        first.editor = DocumentDraft(id: made.id, version: 1, name: "Closing", text: "v1")
        first.editor?.text = "v2"
        precondition(first.hasUnsavedWork && !other.hasUnsavedWork)
        let file = try await api.files(id: session, path: "note.txt", folder: project)
        let tabs = EditorTabs(ProjectDraft(id: session, folder: project, path: "note.txt", file: file)!)
        other.fileEditor = tabs
        tabs.active.text = "my local file"
        precondition(other.hasUnsavedWork)
        other.draft?.text = "do not send"
        var prompts = [Int]()
        let cancelled = CloseReview([first, other]) { question in
            prompts.append(question.window)
            if question.kind == .messages {
                precondition(!question.canKeep)
                return .cancel
            }
            return .discard
        }
        precondition(cancelled == nil && prompts == [1,2,2])
        precondition(first.hasUnsavedWork && other.hasUnsavedWork)
        precondition(first.editor?.text == "v2" && tabs.active.dirty && other.hasUnsent)
        let stale = CloseReview([other]) { _ in .discard }!
        other.draft?.text = "newer unsent text"
        do {
            try stale.finish()
            preconditionFailure("An older prompt discarded a newer edit")
        } catch ClientError.rejected {}
        let failed = CloseReview([first, other]) { $0.kind == .document ? .save : .discard }!
        _ = try await api.perform(Command(op: "edit", id: made.id, version: 1, text: "racing edit"))
        do {
            try await failed.save()
            preconditionFailure("Overwrote concurrent document edit")
        } catch ClientError.rejected {}
        try await eventually("failed close refresh") { first.detail?.current?.version == 2 }
        precondition(first.editor?.text == "v2" && tabs.active.dirty && other.hasUnsent)
        first.editor?.updateBase(first.detail!, reload: false)
        other.setConversationRecovery(true)
        let approved = CloseReview([first, other]) { prompt in
            if prompt.kind == .document { return .save }
            precondition(prompt.canKeep)
            return .keep
        }!
        try await approved.save()
        try approved.finish()
        let current = try await api.history(id: made.id, version: 3)
        precondition(current.text == "v2" && first.editor == nil)
        precondition(!first.hasUnsavedWork && other.hasUnsavedWork)
        precondition(archive.restore([]).windows.first?.drafts.first?.text == tabs.active.text)
        precondition(ConversationArchive(directory: root).copies(for: other.windowID)[session]?.text == "newer unsent text")
        let log = try await api.read(id: session, frame: "no-send", revision: 0, instance: "")
        precondition(log?.0.events.contains { $0.text == "newer unsent text" } == false)
        let invalid = CloseReview([other]) { $0.kind == .file ? .save : .discard }!
        tabs.active.text = "blocked\0"
        let blocked = CloseReview([other]) { $0.kind == .file ? .save : .discard }!
        for plan in [invalid, blocked] {
            do {
                try await plan.save()
                preconditionFailure("Invalid or changed file accepted while closing")
            } catch ClientError.rejected {}
            precondition(tabs.active.dirty && other.hasUnsent)
        }
        tabs.active.text = "discard this edit"
        let discard = CloseReview([other]) { _ in .discard }!
        try discard.finish()
        precondition(!other.hasUnsent && archive.restore([]).windows.isEmpty)
        precondition(ConversationArchive(directory: root).copies(for: other.windowID).isEmpty)
    }
}
