import AppKit
import WaffleCore

extension NativeIntegration {
    static func verifyPromptInput(store: WorkspaceStore, menu: PromptSuggestions, sample: URL) async throws {
        let input = PromptText(frame: NSRect(x: 0, y: 0, width: 400, height: 100))
        let board = NSPasteboard.withUniqueName()
        defer { board.releaseGlobally() }
        var files: [URL] = []
        input.importFiles = { files += $0 }
        precondition(board.writeObjects([sample as NSURL]))
        precondition(input.receiveFiles(from: board) && files == [sample])
        input.isEditable = false
        precondition(!input.receiveFiles(from: board) && files.count == 1)
        input.isEditable = true
        board.clearContents()
        board.setString(sample.absoluteString, forType: .string)
        precondition(!input.receiveFiles(from: board) && files.count == 1)

        func show(_ text: String) async {
            store.draft?.text = text
            await menu.update(PromptQuery(store, cursor: NSRange(location: text.utf16.count, length: 0)), store: store)
        }
        var choice: Task<Int, Error>?
        input.command = { code in
            menu.key(code) { position in
                choice = Task { try await menu.choose(position, store: store) }
            }
        }
        func press(_ code: UInt16) {
            input.keyDown(with: NSEvent.keyEvent(with: .keyDown, location: .zero, modifierFlags: [],
                timestamp: 0, windowNumber: 0, context: nil, characters: "", charactersIgnoringModifiers: "",
                isARepeat: false, keyCode: code)!)
        }
        await show("@")
        precondition(menu.items.count > 1)
        press(125)
        precondition(menu.index == 1)
        press(126)
        precondition(menu.index == 0)
        press(53)
        precondition(menu.items.isEmpty && choice == nil && store.draft?.text == "@")
        await show("/rev")
        press(48)
        let templateCursor = try await choice?.value
        precondition(menu.items.isEmpty && store.draft?.text == "/review " && templateCursor == 8)
        choice = nil
        await show("@Des")
        press(36)
        let documentCursor = try await choice?.value
        precondition(store.draft?.attachments.count == 1 && documentCursor == 8)
        store.discardComposer()
        store.draft?.text = "@Des"
        let query = PromptQuery(store, cursor: NSRange(location: 4, length: 0))
        let delayed = Task { await menu.update(query, store: store) }
        try await Task.sleep(for: .milliseconds(20))
        store.chooseMode(.team)
        await delayed.value
        precondition(menu.items.isEmpty)
        store.discardComposer()
    }
}
