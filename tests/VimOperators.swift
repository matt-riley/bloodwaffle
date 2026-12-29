import AppKit

extension NativeIntegration {
    static func verifyVimOperators() {
        func buffer(_ source: String, at caret: Int = 0) -> WorkspaceTextView {
            let view = WorkspaceTextView(frame: NSRect(x: 0, y: 0, width: 540, height: 260))
            view.isRichText = false
            view.allowsUndo = true
            view.tabUndo = UndoManager()
            view.string = source
            view.setSelectedRange(NSRange(location: caret, length: 0))
            view.setVim(true, focus: false)
            return view
        }
        func play(_ view: WorkspaceTextView, _ keys: String) {
            for key in keys { view.handle(String(key)) }
        }

        for eol in ["\n", "\r\n"] {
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
