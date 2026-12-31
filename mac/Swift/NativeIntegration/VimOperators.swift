import AppKit
import WaffleCore

extension NativeIntegration {
    static func verifyVimOperators() async {
        func buffer(_ source: String, at caret: Int = 0) -> WorkspaceTextView {
            let view = WorkspaceTextView(frame: NSRect(x: 0, y: 0, width: 540, height: 260))
            view.isRichText = false
            view.allowsUndo = true
            view.string = source
            view.setSelectedRange(NSRange(location: caret, length: 0))
            view.setVim(true, focus: false)
            return view
        }
        func play(_ view: WorkspaceTextView, _ keys: String) {
            for key in keys { view.handle(String(key)) }
        }

        let window = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 800, height: 360),
                              styleMask: [.titled], backing: .buffered, defer: false)
        let title = NSTextField(frame: NSRect(x: 0, y: 320, width: 800, height: 28))
        window.contentView?.addSubview(title)
        let first = EditorTextView.Coordinator(), second = EditorTextView.Coordinator()
        let (left, draft) = EditorTextView.makeBuffer(text: "draft", path: nil, editable: true, delegate: first)
        let (right, file) = EditorTextView.makeBuffer(text: "file", path: "Notes", editable: true, delegate: second)
        for (x, scroll) in [(0.0, left), (400.0, right)] {
            scroll.frame = NSRect(x: x, y: 0, width: 400, height: 320)
            window.contentView?.addSubview(scroll)
        }
        precondition(window.makeFirstResponder(title))
        guard let field = window.firstResponder as? NSTextView else { preconditionFailure("Missing title editor") }
        precondition(draft.undoManager !== file.undoManager && field.undoManager !== draft.undoManager,
                     "Document body, title and split panes must have independent undo managers")
        for view in [draft, file] {
            precondition(window.makeFirstResponder(view))
            view.setVim(true, focus: false)
            view.handle("x")
        }
        precondition(draft.string == "raft" && file.string == "ile")
        precondition(window.makeFirstResponder(title))
        field.allowsUndo = true
        field.insertText("Title", replacementRange: NSRange(location: 0, length: 0))
        field.breakUndoCoalescing()
        precondition(field.string == "Title")
        field.undoManager?.undo()
        precondition(field.string.isEmpty && draft.string == "raft" && file.string == "ile")
        precondition(window.makeFirstResponder(draft))
        precondition(window.firstResponder?.tryToPerform(#selector(WorkspaceTextView.undo(_:)), with: nil) == true)
        precondition(draft.string == "draft" && file.string == "ile")
        precondition(window.makeFirstResponder(file))
        file.handle("u")
        precondition(file.string == "file" && draft.string == "draft" && !window.isVisible)
        play(file, "0ciw")
        file.insertText("changed", replacementRange: file.selectedRange())
        precondition(window.makeFirstResponder(draft))
        precondition(file.tabUndo.groupingLevel == 0 && file.tabUndo.groupsByEvent)
        draft.handle("u")
        precondition(file.string == "changed" && draft.string == "draft")
        precondition(window.makeFirstResponder(file))
        file.handle("esc")
        file.handle("u")
        precondition(file.string == "file")

        for eol in ["\n", "\r\n"] {
            func edit(_ text: String, _ keys: String, _ expected: String, at caret: Int = 0, line: UInt = #line) {
                let view = buffer(text, at: caret)
                play(view, keys)
                precondition(view.string.utf16.elementsEqual(expected.utf16),
                             "Vim fixture \(line) \(keys) returned \(view.string.debugDescription)")
                if text == expected { precondition(view.undoManager?.canUndo == false); return }
                view.handle("u")
                precondition(view.string.utf16.elementsEqual(text.utf16), "Vim fixture \(line) undo")
            }
            edit("one two  three", "d2iw", "two  three")
            edit("one two  three", "daw", "one two", at: 12)
            edit("one two  three", "daw", "one  three", at: 3)
            edit("one two  three", "d2aw", "one", at: 5)
            edit("one two  three", "d4aw", "one two  three")
            edit("one two three four five", "2d2aw", "five")
            edit("one.two three", "d2iw", "two three")
            edit("one.two three", "d2iW", "three")
            edit("one.two three four", "2daW", "four")
            edit("  one", "daw", "  ", at: 3)
            edit("one two" + eol + "three four", "2d2iw", " four")
            edit("foo   bar", "v2iwd", "bar")
            edit("one two" + eol + "final", "daw", "one" + eol + "final", at: 5)
            edit("first" + eol + "second" + eol + "third", "2dG", "third")
            edit("abc" + eol + "def" + eol + "ghi", "2D", "a" + eol + "ghi", at: 1)
            edit("abc" + eol + "def" + eol + "ghi", "2Yp", ["abc", "abc", "def", "def", "ghi"].joined(separator: eol))
            edit("abc", "yl2p", "aaabc")
            edit("one two three", "v2lrX", "oXXXtwo three", at: 1)
            edit("one two three", "v2hrX", "onXXXwo three", at: 4)
            edit("one two three", "vwiwd", " three")
            edit("a🧇e\u{301}z", "vlrλ", "aλλz", at: 1)
            edit("a🧇e\u{301}z", "v2lr🧇", "🧇🧇🧇z")
            edit("abc" + eol + "def", "vjrx", "axx" + eol + "xxf", at: 1)
            edit("abc" + eol + "def" + eol + "keep", "VjrX", "XXX" + eol + "XXX" + eol + "keep")
            let visual = buffer("one two three", at: 4)
            play(visual, "v2hrX")
            precondition(visual.selectedRange() == NSRange(location: 2, length: 0))
            let repeatUndo = buffer("abc")
            play(repeatUndo, "xx")
            precondition(repeatUndo.string == "c")
            repeatUndo.handle("u")
            precondition(repeatUndo.string == "bc", "Separate Vim edits shared an undo group")
            repeatUndo.handle("u")
            precondition(repeatUndo.string == "abc")
            repeatUndo.handle("redo")
            precondition(repeatUndo.string == "bc")
            repeatUndo.handle("i")
            repeatUndo.handle("esc")
            repeatUndo.handle("u")
            precondition(repeatUndo.string == "abc", "Empty insertion should not add an undo step")
            play(repeatUndo, "xx2u")
            precondition(repeatUndo.string == "abc", "Counted undo should replay both edits")
            let insertion = buffer("end")
            insertion.handle("i")
            insertion.insertText("one", replacementRange: insertion.selectedRange())
            await Task.yield()
            insertion.insertText(" two ", replacementRange: insertion.selectedRange())
            insertion.handle("esc")
            precondition(insertion.string == "one two end")
            insertion.handle("u")
            precondition(insertion.string == "end")
            let changeWord = buffer("one two")
            play(changeWord, "ciw")
            await Task.yield()
            precondition(changeWord.tabUndo.groupingLevel == 1 && !changeWord.tabUndo.groupsByEvent)
            changeWord.insertText("🧇", replacementRange: changeWord.selectedRange())
            changeWord.handle("esc")
            precondition(changeWord.string == "🧇 two")
            changeWord.handle("u")
            precondition(changeWord.string == "one two", "Change and replacement must undo together")
            changeWord.handle("redo")
            precondition(changeWord.string == "🧇 two")

            let source = "Café  " + eol + "  🧇"
            let deletion = buffer(source)
            play(deletion, "dw")
            precondition(deletion.string == eol + "  🧇", "dw swallowed the line break")
            deletion.handle("u")
            precondition(deletion.string == source)
            let yank = buffer(source)
            play(yank, "ywP")
            precondition(yank.string == "Café  " + source)
            let blank = buffer(eol + "  🧇")
            play(blank, "dw")
            precondition(blank.string == "  🧇" && blank.selectedRange().location == 2)
            let spaces = buffer("  " + eol + "  last")
            play(spaces, "dw")
            precondition(spaces.string == eol + "  last")

            for (motion, offset) in [("dk", 0), ("dj", 6 + eol.utf16.count)] {
                let view = buffer(source)
                play(view, "yw")
                view.setSelectedRange(NSRange(location: offset, length: 0))
                play(view, motion)
                precondition(view.string == source && view.selectedRange().location == offset)
                precondition(view.undoManager?.canUndo == false)
                play(view, "P")
                precondition(view.string == (source as NSString).replacingCharacters(
                    in: NSRange(location: offset, length: 0), with: "Café  "))
            }
            for key in ["esc", "\u{1B}", "\u{7F}", "\u{0}", "\u{F700}", "redo"] {
                let view = buffer(source)
                view.handle("r")
                view.handle(key)
                precondition(view.string == source && view.selectedRange().location == 0)
                precondition(view.undoManager?.canUndo == false)
            }
            let replace = buffer(source)
            play(replace, "2r\r")
            precondition(replace.string == eol + "fé  " + eol + "  🧇", "got \(replace.string.debugDescription), expected \(eol.debugDescription)")
            precondition(replace.selectedRange().location == eol.utf16.count)
            replace.handle("u")
            precondition(replace.string == source)
            let tab = buffer(source)
            play(tab, "r\t")
            precondition(tab.string == "\tafé  " + eol + "  🧇")
            let paste = buffer(source)
            play(paste, "yyp")
            precondition(paste.string == "Café  " + eol + source)
            paste.handle("u")
            precondition(paste.string == source)
            let end = buffer(source)
            play(end, "G0yyp")
            precondition(end.string == source + eol + "  🧇")
            let change = buffer(source)
            play(change, "cc")
            precondition(change.string == eol + "  🧇")
            let open = buffer(source)
            play(open, "o")
            precondition(open.string == "Café  " + eol + eol + "  🧇")
            open.handle("esc")
            open.handle("u")
            precondition(open.string == source)
        }
    }
}
