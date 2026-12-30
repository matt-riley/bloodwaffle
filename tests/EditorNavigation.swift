import AppKit

extension NativeIntegration {
    static func verifyEditorNavigation() async throws {
        func tokens(_ text: String, _ path: String, _ style: SourceSyntax.Style) -> [String] {
            SourceSyntax(path: path)!.spans(text).filter { $0.style == style }.map {
                (text as NSString).substring(with: $0.range)
            }
        }
        let rust = "fn choose<'a>(s: &'a str) { let c = '🧇'; let d = 'x'; let q = '\\''; } // café"
        precondition(tokens(rust, "lib.rs", .string) == ["'🧇'", "'x'", "'\\''"], "Rust lifetimes consumed code")
        precondition(tokens(rust, "lib.rs", .keyword) == ["fn", "let", "let", "let"])
        precondition(tokens(rust, "lib.rs", .comment) == ["// café"])
        let css = ".icon { background: url(https://example.invalid/🧇.png); width: 42px; } /* café */"
        precondition(tokens(css, "app.css", .comment) == ["/* café */"], "CSS URL consumed following declarations")
        precondition(tokens(css, "app.css", .number) == ["42px"])

        let coordinator = EditorTextView.Coordinator()
        let (scroll, view) = EditorTextView.makeBuffer(text: "let a = 1", path: "A.swift", editable: true, delegate: coordinator)
        view.tabUndo = UndoManager()
        let pending = view.highlight()
        view.textStorage?.replaceCharacters(in: NSRange(location: 0, length: 9), with: "plainword")
        await pending?.value
        let color = { @MainActor in
            view.layoutManager?.temporaryAttribute(.foregroundColor, atCharacterIndex: 0, effectiveRange: nil)
        }
        precondition(color() == nil, "Outdated same-length source was highlighted")
        let code = "let café = \"🧇e\u{301}\"\r\n"
        view.string = code
        let sameAgain = view.highlight()
        view.string = "X"
        view.string = code
        await sameAgain?.value
        precondition(sameAgain?.isCancelled == true && color() == nil)
        let stale = view.highlight(debounce: true)
        view.string = "a"
        await stale?.value
        precondition(stale?.isCancelled == true && color() == nil)
        view.string = code
        let selection = (code as NSString).range(of: "🧇")
        view.setSelectedRange(selection)
        view.tabUndo?.removeAllActions()
        await view.highlight()?.value
        precondition(color() != nil && view.string.utf16.elementsEqual(code.utf16))
        precondition(view.selectedRange() == selection && view.undoManager?.canUndo == false)
        view.insertText("changed", replacementRange: selection)
        view.breakUndoCoalescing()
        let beforeUndo = view.highlight()
        view.undo(nil)
        await beforeUndo?.value
        precondition(beforeUndo?.isCancelled == true && view.string.utf16.elementsEqual(code.utf16))
        precondition(view.undoManager?.canRedo == true)

        // A hidden window exercises the real AppKit responder chain without
        // sending system events or affecting any open workspace.
        let window = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 800, height: 360),
                              styleMask: [.titled], backing: .buffered, defer: false)
        let otherCoordinator = EditorTextView.Coordinator()
        let (other, document) = EditorTextView.makeBuffer(text: "Notes", path: nil, editable: true, delegate: otherCoordinator)
        scroll.frame = NSRect(x: 0, y: 0, width: 400, height: 360)
        other.frame = NSRect(x: 400, y: 0, width: 400, height: 360)
        window.contentView?.addSubview(scroll)
        window.contentView?.addSubview(other)
        precondition(document.accessibilityLabel() == "Document text")
        view.labelBuffer(path: "A.swift", pane: "Left pane")
        precondition(view.accessibilityLabel() == "Left pane, File contents, A.swift")
        view.labelBuffer(path: "A.swift", pane: "Right pane")
        precondition(view.accessibilityLabel() == "Right pane, File contents, A.swift")
        let find = WorkspaceTextView.findMenuItem()
        precondition(find.target == nil && find.keyEquivalent == "f" && find.keyEquivalentModifierMask == .command)
        for (target, active, inactive) in [(view, scroll, other), (document, other, scroll)] {
            precondition(window.makeFirstResponder(target))
            precondition(target.validateMenuItem(find), "Disabled Find menu")
            precondition(window.firstResponder?.tryToPerform(find.action!, with: find) == true, "No focused Find command")
            precondition(active.isFindBarVisible && !inactive.isFindBarVisible)
            active.isFindBarVisible = false
        }
        let oldPane = view.highlight()
        scroll.removeFromSuperview()
        await oldPane?.value
        precondition(oldPane?.isCancelled == true)
        precondition(!window.isVisible && document.string == "Notes" && view.string == code)
    }
}
