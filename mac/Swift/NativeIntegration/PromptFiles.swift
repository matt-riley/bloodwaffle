import AppKit
import WaffleCore

extension NativeIntegration {
    static func verifyAttachments(api: WorkspaceAPI, project: String) async throws {
        for (size, label) in [
            (0, "0 bytes"), (1, "1 byte"), (1024, "1 KiB · 1.024 bytes"),
            (262143, "255,9 KiB · 262.143 bytes"), (4194303, "3,9 MiB · 4.194.303 bytes"),
            (4194304, "4 MiB · 4.194.304 bytes")
        ] {
            let item = PromptAttachment(name: "report.png", size: size, source: .local(Data()))
            precondition(item.sizeLabel(locale: Locale(identifier: "de_DE")) == label)
        }
        let fm = FileManager.default
        let dir = fm.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        try fm.createDirectory(at: dir, withIntermediateDirectories: false)
        defer { try? fm.removeItem(at: dir) }
        let space = try await api.perform(Command(op: "create", id: 2, name: "Attachment project", kind: "project", folder: project))
        let made = try await api.perform(Command(op: "create", id: space.id, name: "Attach here", kind: "session"))
        let page = try await api.perform(Command(op: "create", id: space.id, name: "Attach memo", kind: "document",
                                                 text: "Shared document contents"))
        let messages = ConversationArchive(directory: dir)
        let store = WorkspaceStore(api: api, messages: messages)
        store.select(made.id)
        defer { store.close() }
        try await eventually("attachment window") { store.detail?.selected == made.id }
        store.setConversationRecovery(true)
        store.draft?.audience = .agent
        store.draft?.text = "Review attachments"
        _ = NSApplication.shared
        let window = NSWindow(contentRect: .zero, styleMask: [.titled], backing: .buffered, defer: false)
        let otherWindow = NSWindow(contentRect: .zero, styleMask: [.titled], backing: .buffered, defer: false)
        store.window = window
        let draft = store.draft
        let cancelled = try await store.chooseFiles(NSOpenPanel(), present: { _, owner in
            precondition(owner === window)
            await Task.yield()
            return []
        })
        precondition(cancelled.isEmpty && store.draft == draft)
        let lost = try await store.chooseFiles(NSOpenPanel(), present: { _, owner in
            precondition(owner === window)
            store.window = otherWindow
            return [dir.appendingPathComponent("wrong.txt")]
        })
        precondition(lost.isEmpty && store.draft == draft)
        store.window = window
        let target = try store.attachmentTarget()
        let files = try await api.files(id: made.id, path: "Samples", folder: project)
        let folder = ProjectSelection(store, directory: "Samples", root: files.root)!
        try await store.attachProject(folder.child("résumé.txt")!)
        try store.attachDocument(page.id)
        try store.attachDocument(page.id)
        precondition(store.draft?.attachments.count == 2)
        let memo = dir.appendingPathComponent("only-local.txt")
        try Data("Local private contents".utf8).write(to: memo)
        let other = WorkspaceStore(api: api)
        defer { other.close() }
        other.window = otherWindow
        other.select(made.id)
        try await eventually("second attachment window") { other.detail?.selected == made.id }
        other.draft?.text = "Other window"
        let filesChosen = try await store.chooseFiles(NSOpenPanel(), present: { _, owner in
            precondition(owner === window)
            WorkspaceCommand.sidebar.perform(in: other)
            await Task.yield()
            return [memo]
        })
        precondition(filesChosen == [memo] && !other.sidebarVisible)
        try await store.attachLocal(filesChosen[0], to: target)
        precondition(other.draft?.attachments.isEmpty == true && other.draft?.text == "Other window")
        let image = dir.appendingPathComponent("pixel.png")
        let bytes = Data([137,80,78,71,13,10,26,10,0,0,0,13])
        try bytes.write(to: image)
        try await store.attachLocal(image, to: target)
        for data in [Data([0,1]), Data([255,254,255]), Data(repeating: 65, count: 262145)] {
            try data.write(to: memo)
            do {
                try await store.attachLocal(memo, to: target)
                preconditionFailure("Accepted an invalid attachment")
            } catch ClientError.rejected {}
        }
        try (bytes + Data(repeating: 0, count: 2500000)).write(to: image)
        let pair = (0..<2).map { _ in Task { try await store.attachLocal(image, to: target) } }
        var successes = 0
        for task in pair { do { try await task.value; successes += 1 } catch ClientError.rejected {} }
        precondition(successes == 1 && store.draft?.attachments.count == 5)
        store.removeAttachment(store.draft!.attachments.last!.id)
        precondition(messages.flush() && store.unprotectedMessages)
        let restored = WorkspaceStore(api: api, restoring: store.windowLayout, messages: ConversationArchive(directory: dir))
        restored.refresh()
        try await eventually("attachment recovery") { restored.detail?.selected == made.id }
        precondition(restored.draft?.attachments.isEmpty == true && restored.draft?.needsAttachmentReview == true)
        await restored.send()
        precondition(restored.error != nil && restored.draft?.text == "Review attachments")
        restored.close()
        let saved = try String(contentsOf: messages.url, encoding: .utf8)
        precondition(!saved.contains("pixel.png") && !saved.contains("only-local") && !saved.contains("Local private"))
        precondition(!fm.fileExists(atPath: project + "/only-local.txt"))
        store.draft?.audience = .team
        store.select(space.id)
        try await eventually("attachment navigation") { store.detail?.selected == space.id }
        precondition(store.draft?.attachments.isEmpty == true)
        store.select(made.id)
        try await eventually("attachment return") { store.detail?.selected == made.id }
        precondition(store.draft?.attachments.count == 4 && store.draft?.audience == .team)
        store.draft?.audience = .agent
        _ = try await api.perform(Command(op: "defaults", id: space.id, folder: project + "/Samples"))
        store.refresh()
        try await eventually("changed attachment root") { store.detail?.folder == project + "/Samples" }
        await store.send()
        precondition(store.error != nil && store.draft?.attachments.count == 4)
        store.error = nil
        _ = try await api.perform(Command(op: "defaults", id: space.id, folder: project))
        store.refresh()
        try await eventually("restored attachment root") { store.detail?.folder == project }
        _ = try await api.perform(Command(op: "prompt", id: made.id, text: "wait here with attachments"))
        store.refresh()
        try await eventually("conflicting turn") { store.detail?.live.partial == "Hello " }
        await store.send()
        precondition(store.error != nil && store.draft?.attachments.count == 4)
        store.error = nil
        await store.control(Command(op: "abort", id: made.id))
        try await eventually("attachments after stop") { store.detail?.current?.running == false }
        await store.send()
        precondition(store.retryingSend && store.draft?.attachments.count == 4)
        precondition(store.error == nil && store.pendingSend?.files.count == 4)
        await store.send(retryID: store.pendingSend!.id)
        try await eventually("accepted mixed prompt") { store.detail?.events.last?.text == "Mixed attachments received" }
        precondition(!store.hasUnsent && store.draft?.attachments.isEmpty == true && messages.flush())
        precondition(store.detail?.events.filter { $0.text == "Review attachments" }.count == 1)
        precondition(!fm.fileExists(atPath: project + "/only-local.txt"))
        let more = try store.attachmentTarget()
        try bytes.write(to: image)
        for _ in 1...8 { try await store.attachLocal(image, to: more) }
        do {
            try store.attachDocument(page.id)
            preconditionFailure("Accepted a ninth attachment")
        } catch ClientError.rejected {}
        store.discardComposer()
        precondition(!store.hasUnsent)

        // Access to a single document can be revoked while the session is
        // still writable. A private sibling must never appear in suggestions.
        let invitation = try await api.perform(Command(op: "invite", id: made.id, role: 3))
        let account = try await api.joinInvitation(invitation.token, name: "Attachment editor")
        let who = try await account.read(id: made.id, frame: "files", revision: 0, instance: "")!.0.who
        _ = try await api.perform(Command(op: "work", subject: who, flag: true))
        _ = try await api.perform(Command(op: "grant", id: page.id, subject: who, role: 1))
        let guest = WorkspaceStore(api: account)
        defer { guest.close() }
        guest.select(made.id)
        try await eventually("document permission") { guest.detail?.place(page.id) != nil }
        guest.draft?.text = "@"
        let hints = PromptSuggestions()
        await hints.update(PromptQuery(guest, cursor: NSRange(location: 1, length: 0)), store: guest)
        precondition(hints.items.compactMap(\.document) == [page.id])
        try guest.attachDocument(page.id)
        _ = try await api.perform(Command(op: "grant", id: page.id, subject: who, role: 0))
        guest.refresh()
        try await eventually("document revoked") { guest.detail?.place(page.id) == nil }
        precondition(guest.draft?.attachments.first?.source == .inaccessible)
        do {
            try await hints.choose(0, store: guest)
            preconditionFailure("A revoked document remained available")
        } catch ClientError.rejected {}
        guest.draft?.text = "Do not disclose this document"
        await guest.send()
        precondition(guest.error != nil && guest.draft?.text == "Do not disclose this document")
        precondition(guest.detail?.events.contains { $0.text == "Do not disclose this document" } == false)
    }
}
