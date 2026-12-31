import SwiftUI

package struct EditorTextView: NSViewRepresentable {
    @Binding package var text: String
    package let vim: Bool
    @Binding package var mode: String
    package let focusOnOpen: Bool
    package var path: String?
    package var readOnly = false
    package var markdown = false
    package var label: String?
    package var focusRequest = 0
    package var jump: SourceJump?
    package var focusOnJump = true
    package var reportPosition: ((String) -> Void)?
    @Environment(\.isEnabled) private var enabled

    package func makeCoordinator() -> Coordinator { Coordinator() }

    package final class Coordinator: NSObject, NSTextViewDelegate {
        package var report: ((String) -> Void)?
        var focusRequest = 0
        private var pending: Task<Void, Never>?

        package func undoManager(for view: NSTextView) -> UndoManager? {
            (view as? WorkspaceTextView)?.tabUndo ?? view.window?.undoManager
        }

        package func textViewDidChangeSelection(_ notification: Notification) {
            guard let view = notification.object as? NSTextView else { return }
            (view as? WorkspaceTextView)?.selectionChanged()
            guard let report else { return }
            pending?.cancel()
            pending = Task { @MainActor [weak view] in
                do { try await Task.sleep(for: .milliseconds(40)) } catch { return }
                guard let view else { return }
                let position = (view as? WorkspaceTextView)?.positionLabel
                    ?? SourceJump.label(offset: view.selectedRange().location, in: view.string)
                report(position)
            }
        }
    }

    package func makeNSView(context: Context) -> NSScrollView {
        context.coordinator.report = reportPosition
        let (scroll, view) = Self.makeBuffer(text: text, path: path, editable: !readOnly && enabled,
                                             delegate: context.coordinator)
        if markdown {
            view.syntax = SourceSyntax(language: "markdown")
            let paragraph = NSMutableParagraphStyle()
            paragraph.minimumLineHeight = 19
            view.defaultParagraphStyle = paragraph
            view.textStorage?.addAttribute(.paragraphStyle, value: paragraph,
                                           range: NSRange(location: 0, length: view.string.utf16.count))
            view.typingAttributes[.paragraphStyle] = paragraph
        }
        view.changed = { text = $0 }
        view.status = { mode = $0 }
        view.setVim(vim, focus: focusOnOpen)
        view.navigate(to: jump, focus: focusOnJump)
        return scroll
    }

    package static func makeBuffer(text: String, path: String?, editable: Bool, delegate: Coordinator)
        -> (NSScrollView, WorkspaceTextView) {
        let scroll = NSScrollView()
        scroll.hasVerticalScroller = true
        let view = WorkspaceTextView(frame: scroll.contentView.bounds)
        view.isRichText = false
        view.allowsUndo = true
        view.usesFindBar = true
        view.isAutomaticQuoteSubstitutionEnabled = false
        view.isAutomaticDashSubstitutionEnabled = false
        view.isAutomaticTextReplacementEnabled = false
        view.isAutomaticSpellingCorrectionEnabled = false
        view.isVerticallyResizable = true
        view.autoresizingMask = [.width]
        view.textContainer?.widthTracksTextView = true
        view.textContainerInset = NSSize(width: 8, height: 10)
        view.font = .monospacedSystemFont(ofSize: 13, weight: .regular)
        view.isEditable = editable
        view.labelBuffer(path: path)
        view.delegate = delegate
        view.string = text
        view.setSelectedRange(NSRange(location: 0, length: 0))
        view.syntax = path.flatMap { SourceSyntax(path: $0) }
        view.highlight()
        scroll.documentView = view
        if path != nil { view.installGutter(in: scroll) }
        return (scroll, view)
    }

    package func updateNSView(_ scroll: NSScrollView, context: Context) {
        guard let view = scroll.documentView as? WorkspaceTextView else { return }
        view.isEditable = !readOnly && enabled
        if !enabled && view.window?.firstResponder === view { view.window?.makeFirstResponder(nil) }
        if let label { view.setAccessibilityLabel(label) }
        if focusRequest != context.coordinator.focusRequest {
            context.coordinator.focusRequest = focusRequest
            if enabled { view.window?.makeFirstResponder(view) }
        }
        if view.vim != vim { view.setVim(vim, focus: enabled && !readOnly) }
        if readOnly { view.updatePreview(text, in: scroll) }
        view.navigate(to: jump, focus: focusOnJump)
    }
    package init(text: Binding<String>, vim: Bool, mode: Binding<String>, focusOnOpen: Bool, path: String? = nil,
                 readOnly: Bool = false, markdown: Bool = false, label: String? = nil, focusRequest: Int = 0,
                 jump: SourceJump? = nil, focusOnJump: Bool = true, reportPosition: ((String) -> Void)? = nil) {
        self._text = text
        self.vim = vim
        self._mode = mode
        self.focusOnOpen = focusOnOpen
        self.path = path
        self.readOnly = readOnly
        self.markdown = markdown
        self.label = label
        self.focusRequest = focusRequest
        self.jump = jump
        self.focusOnJump = focusOnJump
        self.reportPosition = reportPosition
    }
}

// All positions use AppKit's UTF-16 offsets. Step over whole graphemes, including
// combining marks, emoji and CRLF. A line's end excludes the line break.
private struct Buffer {
    let text: NSString
    var length: Int { text.length }
    // NSString can split CRLF into two composed-character ranges. Moving
    // either way across a Windows line break must consume the entire pair.
    private func cluster(_ i: Int) -> NSRange {
        if i + 1 < length && text.character(at: i) == 13 && text.character(at: i + 1) == 10 {
            return NSRange(location: i, length: 2)
        }
        if i > 0 && text.character(at: i) == 10 && text.character(at: i - 1) == 13 {
            return NSRange(location: i - 1, length: 2)
        }
        return text.rangeOfComposedCharacterSequence(at: i)
    }
    func next(_ i: Int) -> Int { i < length ? NSMaxRange(cluster(i)) : length }
    func previous(_ i: Int) -> Int { i > 0 ? cluster(i - 1).location : 0 }
    func character(_ i: Int) -> String {
        i < length ? text.substring(with: cluster(i)) : ""
    }
    func line(_ i: Int) -> (start: Int, end: Int, after: Int) {
        var start = 0, end = 0, after = 0
        text.getLineStart(&start, end: &after, contentsEnd: &end, for: NSRange(location: i, length: 0))
        return (start, end, after)
    }
    var lineEnding: String {
        let first = text.rangeOfCharacter(from: .newlines)
        return first.location == NSNotFound ? "\n" : character(first.location)
    }

    func down(_ i: Int, _ count: Int) -> Int {
        var j = i
        for _ in 0..<count {
            let after = line(j).after
            guard after < length else { break }
            j = after
        }
        return j
    }

    func paragraph(_ i: Int, forward: Bool) -> Int {
        var row = line(i)
        var sawText = row.start != row.end
        while forward ? row.after < length : row.start > 0 {
            row = line(forward ? row.after : previous(row.start))
            if row.start == row.end {
                if sawText { return row.start }
            } else { sawText = true }
        }
        return forward ? length : 0
    }

    func matchingBracket(_ i: Int) -> Int? {
        let pairs = ["(": ")", "[": "]", "{": "}", ")": "(", "]": "[", "}": "{"]
        let limit = line(i).end
        var j = i
        while j < limit && pairs[character(j)] == nil { j = next(j) }
        let start = character(j)
        guard let match = pairs[start] else { return nil }
        let forward = "([{".contains(start)
        var depth = 1
        while forward ? j < length : j > 0 {
            j = forward ? next(j) : previous(j)
            let c = character(j)
            if c == start { depth += 1 }
            if c == match { depth -= 1 }
            if depth == 0 { return j }
        }
        return nil
    }

    func normal(_ i: Int) -> Int {
        let row = line(i)
        return i == row.end && i > row.start ? previous(i) : i
    }
    func first(_ i: Int) -> Int {
        let row = line(i)
        var j = row.start
        while j < row.end && category(j) == 0 { j = next(j) }
        return j
    }
    func category(_ i: Int, big: Bool = false) -> Int {
        guard let c = character(i).first, !c.isWhitespace else { return 0 }
        return big || c.isLetter || c.isNumber || c == "_" ? 1 : 2
    }

    // Inner objects count runs of punctuation, words and spaces separately.
    // Around objects pair a word with adjacent space, keeping indentation.
    func wordObject(at start: Int, big: Bool, around: Bool, count: Int) -> NSRange? {
        let origin = line(start)
        guard start < origin.end else { return nil }
        func kind(_ i: Int) -> Int { category(i, big: big) }
        var first = start
        while first > origin.start && kind(previous(first)) == kind(start) { first = previous(first) }
        var end = first
        func advance(_ category: Int, to limit: Int) {
            while end < limit && kind(end) == category { end = next(end) }
        }
        var row = origin
        for step in 1...count {
            if end == row.end {
                guard row.after < length else { return nil }
                end = row.after
                row = line(end)
                if end == row.end { continue }
            }
            let initial = kind(end)
            advance(initial, to: row.end)
            guard around else { continue }
            if initial == 0 {
                // Starting on whitespace includes the following word.
                while end == row.end {
                    guard row.after < length else { return nil }
                    end = row.after
                    row = line(end)
                    advance(0, to: row.end)
                }
                advance(kind(end), to: row.end)
            } else {
                let wordEnd = end
                advance(0, to: row.end)
                if step == count && end == wordEnd && kind(first) != 0 {
                    var leading = first
                    while leading > origin.start && kind(previous(leading)) == 0 { leading = previous(leading) }
                    if leading > origin.start { first = leading }
                }
            }
        }
        return NSRange(location: first, length: end - first)
    }

    func word(_ i: Int, _ key: String) -> Int {
        let big = key == key.uppercased()
        func kind(_ j: Int) -> Int { category(j, big: big) }
        var j = i
        switch key.lowercased() {
        case "b":
            while j > 0 && kind(previous(j)) == 0 { j = previous(j) }
            if j > 0 { j = previous(j) }
            while j > 0 && kind(previous(j)) == kind(j) { j = previous(j) }
        case "e":
            j = next(j)
            while j < length && kind(j) == 0 { j = next(j) }
            while next(j) < length && kind(next(j)) == kind(j) { j = next(j) }
        default:
            if kind(i) != 0 {
                while j < length && kind(j) == kind(i) { j = next(j) }
            }
            while j < length && kind(j) == 0 {
                // In Vim an empty line is itself a word.
                if j != i, character(j).first?.isNewline == true, line(j).start == j { break }
                j = next(j)
            }
        }
        return j
    }
}

// The ruler follows TextKit's visible fragments. The line index is rebuilt
// on character edits, never on a scroll, a selection change or syntax colouring.
package final class EditorGutter: NSRulerView {
    private weak var view: WorkspaceTextView?
    private var starts = [0]
    private var digits = NSFont.monospacedDigitSystemFont(ofSize: 12, weight: .regular)

    package init(scroll: NSScrollView, view: WorkspaceTextView) {
        self.view = view
        super.init(scrollView: scroll, orientation: .verticalRuler)
        clientView = view
        if let storage = view.textStorage {
            NotificationCenter.default.addObserver(self, selector: #selector(edited(_:)),
                                                   name: NSTextStorage.didProcessEditingNotification, object: storage)
        }
        if let source = view.textStorage?.string { indexLines(source as NSString) }
        measure()
    }

    required init(coder: NSCoder) { fatalError("Editor gutters are created with their buffer") }
    package override var isFlipped: Bool { true }
    package var lineCount: Int { starts.count }

    @objc private func edited(_ note: Notification) {
        guard let storage = note.object as? NSTextStorage, storage.editedMask.contains(.editedCharacters) else { return }
        indexLines(storage.string as NSString, change: storage.editedRange, delta: storage.changeInLength)
        // Resizing the ruler here would tile the scroll view while AppKit's
        // old selection can still point past the end of a replaced file.
        if String(starts.count).count != measuredDigits {
            DispatchQueue.main.async { [weak self] in self?.measure() }
        }
        needsDisplay = true
    }

    private var measuredDigits = 0
    private func indexLines(_ source: NSString, change: NSRange? = nil, delta: Int = 0) {
        // Scan one line on either side of the edit, including either half of
        // a CRLF. Unchanged rows after that point only need their offsets moved.
        let first = change.map { max(0, line(at: $0.location) - 2) } ?? 0
        let last = change.map { min(starts.count, line(at: NSMaxRange($0) - delta) + 1) } ?? starts.count
        let limit = last < starts.count ? starts[last] + delta : source.length
        var offset = starts[first]
        var replacement = [offset]
        while offset < limit {
            var end = 0, after = 0
            source.getLineStart(nil, end: &after, contentsEnd: &end, for: NSRange(location: offset, length: 0))
            guard after > end else { break }
            if after == limit && last < starts.count { break }
            replacement.append(after)
            offset = after
        }
        starts.replaceSubrange(first..<last, with: replacement)
        if delta != 0 {
            for index in (first + replacement.count)..<starts.count { starts[index] += delta }
        }
    }

    package func measure() {
        guard let view else { return }
        digits = .monospacedDigitSystemFont(ofSize: view.sourceSize - 1, weight: .regular)
        let sample = String(starts.count) as NSString
        measuredDigits = sample.length
        let width = ceil(sample.size(withAttributes: [.font: digits]).width) + 16
        if ruleThickness != width { ruleThickness = width }
        needsDisplay = true
    }

    package func line(at offset: Int) -> Int {
        var low = 0, high = starts.count
        while high - low > 1 {
            let middle = (low + high) / 2
            if starts[middle] <= offset { low = middle } else { high = middle }
        }
        return low + 1
    }

    package func visibleLines() -> [(number: Int, rect: NSRect)] {
        guard let view, let layout = view.layoutManager, let container = view.textContainer else { return [] }
        let origin = view.textContainerOrigin
        let visible = view.visibleRect.offsetBy(dx: -origin.x, dy: -origin.y)
        let glyphs = layout.glyphRange(forBoundingRect: visible, in: container)
        var rows: [(Int, NSRect)] = []
        func append(_ number: Int, _ rect: NSRect) {
            guard rect.intersects(visible) else { return }
            rows.append((number, convert(rect.offsetBy(dx: origin.x, dy: origin.y), from: view)))
        }
        layout.enumerateLineFragments(forGlyphRange: glyphs) { rect, _, _, range, _ in
            let offset = layout.characterIndexForGlyph(at: range.location)
            let number = self.line(at: offset)
            if self.starts[number - 1] == offset { append(number, rect) }
        }
        if starts.last == view.textStorage?.length { append(starts.count, layout.extraLineFragmentRect) }
        return rows
    }

    package override func drawHashMarksAndLabels(in rect: NSRect) {
        guard let view else { return }
        NSColor(Reading.subtle).setFill()
        bounds.intersection(rect).fill()
        let current = line(at: view.selectedRange().location)
        for row in visibleLines() {
            let active = row.number == current
            let label = String(row.number) as NSString
            let attributes: [NSAttributedString.Key: Any] = [
                .font: digits, .foregroundColor: NSColor(active ? Reading.text : Reading.muted)
            ]
            let size = label.size(withAttributes: attributes)
            if active {
                NSColor(Reading.control).setFill()
                NSRect(x: 0, y: row.rect.minY, width: 2, height: row.rect.height).fill()
            }
            label.draw(at: NSPoint(x: ruleThickness - 8 - size.width, y: row.rect.midY - size.height / 2),
                       withAttributes: attributes)
        }
    }
}

package final class WorkspaceTextView: NSTextView {
    private weak var gutter: EditorGutter?
    package private(set) var sourceSize: CGFloat = 13
    package var lineCount: Int? { gutter?.lineCount }
    package var positionLabel: String {
        let offset = selectedRange().location
        guard let gutter else { return SourceJump.label(offset: offset, in: string) }
        let source = string as NSString
        let start = source.lineRange(for: NSRange(location: offset, length: 0)).location
        let column = source.substring(with: NSRange(location: start, length: offset - start)).count + 1
        return "Ln \(gutter.line(at: offset)), Col \(column)"
    }

    func installGutter(in scroll: NSScrollView) {
        let ruler = EditorGutter(scroll: scroll, view: self)
        gutter = ruler
        scroll.verticalRulerView = ruler
        scroll.hasVerticalRuler = true
        scroll.rulersVisible = true
        backgroundColor = NSColor(Reading.subtle)
        textColor = NSColor(Reading.text)
        applySourceStyle()
    }

    @objc package func zoomSource(_ sender: NSMenuItem) {
        resizeSource(by: CGFloat(sender.tag))
    }

    package override func validateMenuItem(_ item: NSMenuItem) -> Bool {
        if item.action == #selector(findInBuffer(_:)) && hasMarkedText() { return false }
        guard item.action == #selector(zoomSource(_:)) else { return super.validateMenuItem(item) }
        guard gutter != nil, !hasMarkedText() else { return false }
        if item.tag == 0 { return sourceSize != 13 }
        return item.tag > 0 ? sourceSize < 26 : sourceSize > 10
    }

    package func resizeSource(by delta: CGFloat) {
        guard gutter != nil, !hasMarkedText() else { return }
        let size = delta == 0 ? 13 : min(26, max(10, sourceSize + delta))
        guard size != sourceSize else { return }
        sourceSize = size
        applySourceStyle()
    }

    private func applySourceStyle() {
        let paragraph = NSMutableParagraphStyle()
        paragraph.minimumLineHeight = ceil(sourceSize * 19 / 13)
        let font = NSFont.monospacedSystemFont(ofSize: sourceSize, weight: .regular)
        let range = NSRange(location: 0, length: textStorage?.length ?? 0)
        tabUndo.disableUndoRegistration()
        defer { tabUndo.enableUndoRegistration() }
        defaultParagraphStyle = paragraph
        textStorage?.addAttributes([.font: font, .paragraphStyle: paragraph], range: range)
        typingAttributes[.font] = font
        typingAttributes[.paragraphStyle] = paragraph
        gutter?.measure()
        needsDisplay = true
    }

    package override func drawBackground(in rect: NSRect) {
        super.drawBackground(in: rect)
        guard gutter != nil, !hasMarkedText(), let layout = layoutManager else { return }
        let offset = selectedRange().location
        let fragment: NSRect
        if offset == textStorage?.length && !layout.extraLineFragmentRect.isEmpty {
            fragment = layout.extraLineFragmentRect
        } else if offset < (textStorage?.length ?? 0) {
            fragment = layout.lineFragmentRect(forGlyphAt: layout.glyphIndexForCharacter(at: offset), effectiveRange: nil)
        } else { return }
        NSColor(Reading.control).withAlphaComponent(0.08).setFill()
        NSRect(x: 0, y: fragment.minY + textContainerOrigin.y, width: bounds.width, height: fragment.height)
            .intersection(rect).fill()
    }

    func selectionChanged() {
        guard let gutter else { return }
        gutter.needsDisplay = true
        needsDisplay = true
    }

    private var lastJump: UUID?

    // Let AppKit route ⌘F to the focused editor. Search fields, the
    // composer and other responders do not implement this action.
    package static func findMenuItem() -> NSMenuItem {
        let item = NSMenuItem(title: "Find…", action: #selector(findInBuffer(_:)), keyEquivalent: "f")
        item.tag = Int(NSTextFinder.Action.showFindInterface.rawValue)
        return item
    }

    @objc private func findInBuffer(_ sender: NSMenuItem) {
        guard !hasMarkedText() else { return }
        performTextFinderAction(sender)
    }

    package func labelBuffer(path: String?, pane: String? = nil) {
        let contents = path.map { "File contents, " + $0 } ?? "Document text"
        setAccessibilityLabel([pane, contents].compactMap { $0 }.joined(separator: ", "))
    }

    // Keep the user's viewport while changing a resolution. Navigating to
    // a different hunk still selects and centres it via its own jump ID.
    package func updatePreview(_ text: String, in scroll: NSScrollView) {
        guard !string.utf8.elementsEqual(text.utf8) else { return }
        let clip = scroll.contentView
        let origin = clip.bounds.origin
        string = text
        highlight()
        if let textContainer { layoutManager?.ensureLayout(for: textContainer) }
        clip.scroll(to: clip.constrainBoundsRect(NSRect(origin: origin, size: clip.bounds.size)).origin)
        scroll.reflectScrolledClipView(clip)
    }

    package func navigate(to jump: SourceJump?, focus: Bool = true) {
        guard let jump, lastJump != jump.id else { return }
        lastJump = jump.id
        DispatchQueue.main.async { [weak self] in
            guard let self, lastJump == jump.id, NSMaxRange(jump.range) <= (string as NSString).length else { return }
            applyJump(jump, focus: focus)
            if !focus { centerSelectionInVisibleArea(nil) }
        }
    }

    package func applyJump(_ jump: SourceJump, focus: Bool = true) {
        guard NSMaxRange(jump.range) <= (string as NSString).length else { return }
        finishVimEdit()
        reset()
        column = nil
        mode = .normal
        status?(mode.rawValue)
        if focus { window?.makeFirstResponder(self) }
        select(jump.range)
        if focus && jump.range.length > 0 { showFindIndicator(for: jump.range) }
    }

    // Every buffer owns its history, including a new document sharing a
    // window with an editable title. Never consume a window-level undo.
    package let tabUndo = UndoManager()
    package override var undoManager: UndoManager? { tabUndo }

    // A command can span several key events (ciw, typing, Escape), while
    // two commands in the same event still need independent undo steps.
    private var groupingEdit = false

    private func beginVimEdit() {
        guard !groupingEdit, !tabUndo.isUndoing, !tabUndo.isRedoing, tabUndo.groupsByEvent else { return }
        breakUndoCoalescing()
        if tabUndo.groupingLevel == 1 { tabUndo.endUndoGrouping() }
        guard tabUndo.groupingLevel == 0 else { return }
        tabUndo.groupsByEvent = false
        tabUndo.beginUndoGrouping()
        groupingEdit = true
    }

    package func finishVimEdit() {
        guard groupingEdit else { return }
        breakUndoCoalescing()
        groupingEdit = false
        if tabUndo.groupingLevel > 0 { tabUndo.endUndoGrouping() }
        tabUndo.groupsByEvent = true
    }

    package override func resignFirstResponder() -> Bool {
        guard super.resignFirstResponder() else { return false }
        finishVimEdit()
        return true
    }

    package override func insertText(_ value: Any, replacementRange: NSRange) {
        if vim && mode == .insert && isEditable { beginVimEdit() }
        super.insertText(value, replacementRange: replacementRange)
    }

    @objc package func undo(_ sender: Any?) { replay(redoing: false) }
    @objc package func redo(_ sender: Any?) { replay(redoing: true) }

    private func replay(redoing: Bool, count: Int = 1) {
        guard isEditable, let undoManager else { return }
        finishVimEdit()
        breakUndoCoalescing()
        for _ in 0..<count {
            guard redoing ? undoManager.canRedo : undoManager.canUndo else { break }
            if redoing { undoManager.redo() } else { undoManager.undo() }
        }
        // NSTextView can replay a storage edit without calling didChangeText,
        // particularly when switching first responders between two panes.
        changed?(string)
        highlight(debounce: true)
    }

    package var focused: (() -> Void)?
    package override func becomeFirstResponder() -> Bool {
        let success = super.becomeFirstResponder()
        if success { focused?() }
        return success
    }

    package var syntax: SourceSyntax? { didSet { invalidateHighlight() } }
    private var coloring: Task<Void, Never>?
    private var generation: UInt64 = 0
    private weak var observedStorage: NSTextStorage?

    private func invalidateHighlight() {
        generation &+= 1
        coloring?.cancel()
        coloring = nil
    }

    // TextKit also receives direct replacements and undo edits that bypass
    // didChangeText. Even replacing A with B and back to A invalidates A.
    @objc private func storageEdited(_ note: Notification) {
        if let storage = note.object as? NSTextStorage, storage.editedMask.contains(.editedCharacters) {
            invalidateHighlight()
        }
    }

    package override func viewDidMoveToWindow() {
        super.viewDidMoveToWindow()
        if window == nil { invalidateHighlight() }
        else { highlight() }
    }

    // Temporary attributes never touch the draft, selection or undo stack.
    @discardableResult
    package func highlight(debounce: Bool = false) -> Task<Void, Never>? {
        invalidateHighlight()
        guard let syntax, let storage = textStorage else { return nil }
        if observedStorage !== storage {
            let name = NSTextStorage.didProcessEditingNotification
            NotificationCenter.default.removeObserver(self, name: name, object: observedStorage)
            observedStorage = storage
            NotificationCenter.default.addObserver(self, selector: #selector(storageEdited(_:)), name: name, object: storage)
        }
        let revision = generation
        let source = string
        coloring = Task { [weak self, weak storage] in
            if debounce {
                do { try await Task.sleep(for: .milliseconds(100)) } catch { return }
            }
            guard !Task.isCancelled else { return }
            let spans = await Task.detached(priority: .userInitiated) { syntax.spans(source) }.value
            guard !Task.isCancelled, let self, revision == generation, let storage,
                  let layout = layoutManager, layout.textStorage === storage, textStorage === storage,
                  source.utf16.count == storage.length, source.utf16.elementsEqual(storage.string.utf16) else { return }
            layout.removeTemporaryAttribute(.foregroundColor, forCharacterRange: NSRange(location: 0, length: storage.length))
            for span in spans {
                guard NSMaxRange(span.range) <= storage.length else { continue }
                let color: NSColor = switch span.style {
                case .comment: NSColor(Reading.muted)
                case .keyword: NSColor(Reading.running)
                case .number: NSColor(Reading.attention)
                case .string: NSColor(Reading.pass)
                case .type, .function, .key: NSColor(Reading.syntaxName)
                }
                layout.addTemporaryAttribute(.foregroundColor, value: color, forCharacterRange: span.range)
            }
        }
        return coloring
    }

    package var changed: ((String) -> Void)?
    package var status: ((String) -> Void)?
    package private(set) var vim = false
    private enum Mode: String { case normal = "NORMAL", insert = "INSERT", visual = "VISUAL", lines = "V-LINE" }
    private var mode = Mode.normal {
        didSet {
            guard mode != oldValue, vim, gutter != nil, window?.firstResponder === self else { return }
            AccessibilityNotification.Announcement(mode.rawValue).post()
        }
    }

    package override func drawInsertionPoint(in rect: NSRect, color: NSColor, turnedOn flag: Bool) {
        var caret = rect
        if vim && mode == .normal && !hasMarkedText() { caret.size.width = max(3, rect.width) }
        super.drawInsertionPoint(in: caret, color: color, turnedOn: flag)
    }
    private var visual: Bool { mode == .visual || mode == .lines }
    private var anchor = 0, head = 0
    private var count = 0, multiplier = 0
    private var op = "", prefix = ""
    private var register = ""
    private var linewise = false
    private var column: Int?

    package func setVim(_ enabled: Bool, focus: Bool) {
        finishVimEdit()
        vim = enabled
        mode = .normal
        reset()
        DispatchQueue.main.async { [weak self] in
            guard let self else { return }
            if focus { window?.makeFirstResponder(self) }
            status?(mode.rawValue)
        }
    }

    package override func didChangeText() {
        super.didChangeText()
        highlight(debounce: true)
        changed?(string)
        if visual { mode = .normal; reset(); status?(mode.rawValue) }
    }

    package override func mouseDown(with event: NSEvent) {
        if vim {
            finishVimEdit()
            column = nil
            if visual { mode = .normal }
            reset()
            status?(mode.rawValue)
        }
        super.mouseDown(with: event)
    }

    package override func keyDown(with event: NSEvent) {
        guard vim, isEditable, !event.modifierFlags.contains(.command), !hasMarkedText() else {
            super.keyDown(with: event)
            return
        }
        if event.keyCode == 53 || (event.modifierFlags.contains(.control) && event.charactersIgnoringModifiers == "[") {
            handle("esc")
        } else if mode == .insert {
            super.keyDown(with: event)
        } else if prefix == "r" {
            // An arrow or control chord must never become its motion letter.
            if event.modifierFlags.contains(.control) { handle("esc") }
            else if event.keyCode == 36 || event.keyCode == 76 { handle("\r") }
            else if event.keyCode == 48 { handle("\t") }
            else { handle(event.characters ?? "") }
        } else if event.modifierFlags.contains(.control) && event.charactersIgnoringModifiers == "r" {
            handle("redo")
        } else if let arrow = [123: "h", 124: "l", 125: "j", 126: "k"][Int(event.keyCode)] {
            handle(arrow)
        } else if let key = event.characters, !key.isEmpty {
            handle(key)
        }
    }

    private func reset() {
        count = 0
        multiplier = 0
        prefix = ""
        op = ""
    }

    private func select(_ range: NSRange) {
        setSelectedRange(range)
        scrollRangeToVisible(range)
    }

    private func move(_ i: Int) { select(NSRange(location: i, length: 0)) }

    private func replace(_ range: NSRange, with text: String, cursor: Int) {
        beginVimEdit()
        defer { if mode != .insert { finishVimEdit() } }
        breakUndoCoalescing()
        insertText(text, replacementRange: range)
        breakUndoCoalescing()
        let buffer = Buffer(text: string as NSString)
        let i = min(cursor, buffer.length)
        move(mode == .insert ? i : buffer.normal(i))
    }

    private func operate(_ action: String, _ range: NSRange, lines: Bool, in b: Buffer) {
        mode = action == "c" ? .insert : .normal
        guard range.length > 0 else { move(range.location); return }
        register = b.text.substring(with: range)
        linewise = lines
        if action == "y" { move(range.location); return }
        var cut = range
        let terminated = register.last?.isNewline == true
        if lines && NSMaxRange(range) == b.length && range.location > 0 &&
            !terminated && action == "d" {
            let start = b.previous(range.location)
            cut = NSRange(location: start, length: b.length - start)
        }
        let replacement = lines && action == "c" && terminated ? b.lineEnding : ""
        replace(cut, with: replacement, cursor: cut.location)
        if lines && action == "d" {
            let buffer = Buffer(text: string as NSString)
            move(buffer.normal(buffer.first(min(cut.location, buffer.previous(buffer.length)))))
        }
    }

    // The same motion supplies a cursor, a visual selection or an operator range.
    package func handle(_ key: String) {
        let b = Buffer(text: string as NSString)
        let start = visual ? min(head, b.length) : b.normal(selectedRange().location)
        let row = b.line(start)
        var pending = false
        defer {
            if !pending { reset() }
            let suffix = op + (count == 0 ? "" : String(count)) + prefix
            status?(mode.rawValue + (suffix.isEmpty ? "" : " " + suffix))
        }
        if key == "esc" {
            finishVimEdit()
            breakUndoCoalescing()
            let i = selectedRange().location
            move(mode == .insert && i > b.line(i).start ? b.previous(i) : start)
            mode = .normal
            column = nil
            return
        }
        if prefix.isEmpty, let digit = Int(key), digit != 0 || count > 0 {
            count = min(9999, count * 10 + digit)
            pending = true
            return
        }
        let n = min(9999, max(1, count) * max(1, multiplier))
        var end = start, inclusive = false, lines = false
        if key != "j" && key != "k" { column = nil }
        if !prefix.isEmpty && prefix != "g" {
            if prefix == "r" {
                let newline = key == "\r" || key == "\n"
                guard newline || key == "\t" || (key.count == 1 && key.unicodeScalars.allSatisfy({
                    switch $0.properties.generalCategory {
                    case .control, .privateUse, .lineSeparator, .paragraphSeparator, .unassigned: false
                    case .format: key.unicodeScalars.count > 1
                    default: true
                    }
                })) else { return }
                if visual {
                    let range = selectedRange()
                    guard range.length > 0 else { return }
                    let replacement = newline ? b.lineEnding : key
                    var value = ""
                    for character in b.text.substring(with: range) {
                        if character.isNewline { value.append(character) }
                        else { value += replacement }
                    }
                    mode = .normal
                    replace(range, with: value, cursor: range.location)
                    return
                }
                for _ in 0..<n {
                    guard end < row.end else { return }
                    end = b.next(end)
                }
                let value: String
                let cursor: Int
                if newline {
                    value = b.lineEnding
                    cursor = start + value.utf16.count
                } else {
                    value = String(repeating: key, count: n)
                    cursor = start + (n - 1) * key.utf16.count
                }
                replace(NSRange(location: start, length: end - start), with: value, cursor: cursor)
                return
            }
            if prefix == "i" || prefix == "a" {
                guard key == "w" || key == "W" else { return }
                guard let range = b.wordObject(at: start, big: key == "W", around: prefix == "a", count: n) else { return }
                if visual {
                    let backwards = head < anchor
                    let selection = NSUnionRange(selectedRange(), range)
                    let last = b.previous(NSMaxRange(selection))
                    anchor = backwards ? last : selection.location
                    head = backwards ? selection.location : last
                    mode = .visual
                    select(selection)
                } else { operate(op, range, lines: false, in: b) }
                return
            }
            let forward = prefix == "f" || prefix == "t"
            for _ in 0..<n {
                repeat {
                    if !forward && end == row.start { return }
                    end = forward ? b.next(end) : b.previous(end)
                    guard end < row.end else { return }
                } while b.character(end) != key
            }
            if prefix == "t" { end = b.previous(end) }
            if prefix == "T" { end = b.next(end) }
            inclusive = forward
        } else if !op.isEmpty && op == key {
            lines = true
            end = b.down(end, n - 1)
        } else if prefix == "g" && key != "g" {
            return
        } else {
            switch key {
            case "d", "c", "y":
                if visual { operate(key, selectedRange(), lines: mode == .lines, in: b); return }
                guard op.isEmpty else { return }
                op = key
                multiplier = count
                count = 0
                pending = true
                return
            case "v", "V":
                guard op.isEmpty else { return }
                let next: Mode = key == "v" ? .visual : .lines
                if mode == next { mode = .normal; move(start); return }
                if !visual { anchor = start }
                mode = next
            case "i" where !op.isEmpty || visual, "a" where !op.isEmpty || visual:
                prefix = key; pending = true; return
            case "i", "I", "a", "A", "o", "O":
                guard op.isEmpty, !visual else { return }
                mode = .insert
                switch key {
                case "A": move(row.end)
                case "a": move(min(row.end, b.next(start)))
                case "I": move(b.first(start))
                case "o", "O":
                    let i = key == "o" ? row.end : row.start
                    let ending = b.lineEnding
                    replace(NSRange(location: i, length: 0), with: ending, cursor: key == "o" ? i + ending.utf16.count : i)
                default: move(start)
                }
                return
            case "x", "s", "D", "C", "Y":
                guard op.isEmpty else { return }
                let action = key == "s" || key == "C" ? "c" : key == "Y" ? "y" : "d"
                if visual { operate(action, selectedRange(), lines: mode == .lines, in: b); return }
                op = action
                if key == "Y" { lines = true; end = b.down(start, n - 1) }
                else if key == "D" || key == "C" { end = b.line(b.down(start, n - 1)).end }
                else { for _ in 0..<n where end < row.end { end = b.next(end) } }
            case "p", "P":
                guard !register.isEmpty, op.isEmpty else { return }
                var value = register
                if linewise && value.last?.isNewline != true { value += b.lineEnding }
                // Bound counted expansion by the largest editable file.
                guard n == 1 || value.utf8.count <= 512 * 1024 / n else { return }
                value = String(repeating: value, count: n)
                var i = key == "p" ? min(row.end, b.next(start)) : start
                var offset = 0
                if linewise {
                    i = key == "p" ? row.after : row.start
                    let ending = b.lineEnding
                    if key == "p", row.end == row.after {
                        value = ending + value.dropLast()
                        offset = ending.utf16.count
                    }
                }
                let range = visual ? selectedRange() : NSRange(location: i, length: 0)
                mode = .normal
                if !linewise { offset = Buffer(text: value as NSString).previous(value.utf16.count) }
                replace(range, with: value, cursor: range.location + offset)
                return
            case "u", "redo":
                guard op.isEmpty else { return }
                mode = .normal
                replay(redoing: key != "u", count: n)
                return
            case "f", "F", "t", "T", "r":
                guard key != "r" || op.isEmpty else { return }
                prefix = key; pending = true; return
            case "g", "G":
                if key == "g" && prefix.isEmpty { prefix = "g"; pending = true; return }
                end = key == "G" && count == 0 && multiplier == 0 ? b.previous(b.length) : b.down(0, n - 1)
                end = b.first(end)
                lines = true
            case "h":
                for _ in 0..<n where end > row.start { end = b.previous(end) }
            case "l":
                for _ in 0..<n where end < row.end { end = b.next(end) }
            case "j", "k":
                let target = column ?? b.text.substring(with: NSRange(location: row.start, length: start - row.start)).count
                for _ in 0..<n {
                    let current = b.line(end)
                    if key == "j" {
                        guard current.after < b.length else { break }
                        end = current.after
                    } else {
                        guard current.start > 0 else { break }
                        end = b.line(b.previous(current.start)).start
                    }
                }
                guard b.line(end).start != row.start else { return }
                column = target
                lines = true
                let limit = b.line(end).end
                end = b.line(end).start
                for _ in 0..<target {
                    if end == limit { break }
                    end = b.next(end)
                }
            case "0": end = row.start
            case "^": end = b.first(start)
            case "$": end = b.line(b.down(start, n - 1)).end
            case "{", "}":
                for _ in 0..<n {
                    let target = b.paragraph(end, forward: key == "}")
                    if target == end { break }
                    end = target
                }
            case "%":
                guard let match = b.matchingBracket(start) else { return }
                end = match
                inclusive = true
            case "w", "W", "e", "E", "b", "B":
                for step in 1...n {
                    let before = b.line(end)
                    let next = b.word(end, key)
                    // The last w of an operator stops at the end of its
                    // line, leaving the following line's indentation alone.
                    if !op.isEmpty, step == n, key.lowercased() == "w", next >= before.end {
                        if before.start == before.end && row.start == start {
                            lines = true
                            end = before.start
                        } else { end = before.end }
                    } else { end = next }
                }
                inclusive = key == "e" || key == "E"
                if op == "c" && (key == "w" || key == "W") && b.category(start) != 0 {
                    while end > start && b.category(b.previous(end)) == 0 { end = b.previous(end) }
                }
            default: return
            }
        }

        if !op.isEmpty {
            let lo = min(start, end), hi = max(start, end)
            let first = lines ? b.line(lo).start : lo
            let after = lines ? b.line(hi).after : inclusive ? b.next(hi) : hi
            operate(op, NSRange(location: first, length: after - first), lines: lines, in: b)
        } else if visual {
            head = b.normal(end)
            let lo = min(anchor, head), hi = max(anchor, head)
            let first = mode == .lines ? b.line(lo).start : lo
            let after = mode == .lines ? b.line(hi).after : b.next(hi)
            select(NSRange(location: first, length: after - first))
        } else { move(b.normal(end)) }
    }
}
