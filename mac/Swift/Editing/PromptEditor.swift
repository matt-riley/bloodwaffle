import SwiftUI

extension EnvironmentValues {
    @Entry package var conversationHeight: CGFloat = 520
}

// NSTextView supplies the insertion point, IME handling, Finder file drops
// and ordinary text paste. A selection change never mutates the prompt.
@MainActor @Observable
package final class PromptFocus {
    package var cursor = NSRange(location: 0, length: 0)
    package var focused = false
    package var composing = false
    package var droppingFiles = false
    @ObservationIgnored package var dropTarget: AttachmentTarget?
    @ObservationIgnored package weak var view: NSTextView?

    package init() {}

    package func request(_ offset: Int? = nil, after text: String? = nil) {
        Task { @MainActor [weak self] in
            guard let view = self?.view else { return }
            if let text {
                // AppKit can handle a key before SwiftUI applies the edited string.
                for _ in 0..<4 where !view.string.utf8.elementsEqual(text.utf8) {
                    try? await Task.sleep(for: .milliseconds(16))
                }
                guard view.string.utf8.elementsEqual(text.utf8) else { return }
            }
            guard view === self?.view, let window = view.window, window.attachedSheet == nil else { return }
            window.makeFirstResponder(view)
            let end = view.string.utf16.count
            let range = NSRange(location: min(end, offset ?? end), length: 0)
            view.setSelectedRange(range)
            view.scrollRangeToVisible(range)
        }
    }
}

package final class PromptText: NSTextView {
    package var importFiles: (([URL]) -> Void)?
    package var command: ((UInt16) -> Bool)?
    package var send: (() -> Void)?
    package var highlightDrop: ((Bool) -> Void)?
    package let localUndo = UndoManager()
    package override var undoManager: UndoManager? { localUndo }

    package func receiveFiles(from board: NSPasteboard) -> Bool {
        guard isEditable, board.types?.contains(.fileURL) == true, let importFiles,
              let urls = board.readObjects(forClasses: [NSURL.self],
                                           options: [.urlReadingFileURLsOnly: true]) as? [URL],
              !urls.isEmpty else { return false }
        importFiles(urls)
        return true
    }

    package override var readablePasteboardTypes: [NSPasteboard.PasteboardType] {
        super.readablePasteboardTypes + [.fileURL]
    }

    package override func paste(_ sender: Any?) {
        guard isEditable else { return }
        if !receiveFiles(from: .general) { super.paste(sender) }
    }

    package override func prepareForDragOperation(_ sender: NSDraggingInfo) -> Bool {
        if sender.draggingPasteboard.types?.contains(.fileURL) == true { return isEditable }
        return super.prepareForDragOperation(sender)
    }

    package override func draggingEntered(_ sender: NSDraggingInfo) -> NSDragOperation {
        if sender.draggingPasteboard.types?.contains(.fileURL) == true {
            highlightDrop?(isEditable)
            return isEditable ? .copy : []
        }
        return super.draggingEntered(sender)
    }

    package override func draggingUpdated(_ sender: NSDraggingInfo) -> NSDragOperation {
        if sender.draggingPasteboard.types?.contains(.fileURL) == true { return isEditable ? .copy : [] }
        return super.draggingUpdated(sender)
    }

    package override func draggingExited(_ sender: NSDraggingInfo?) {
        highlightDrop?(false)
        super.draggingExited(sender)
    }

    package override func performDragOperation(_ sender: NSDraggingInfo) -> Bool {
        defer { highlightDrop?(false) }
        guard isEditable else { return false }
        if receiveFiles(from: sender.draggingPasteboard) { return true }
        return super.performDragOperation(sender)
    }

    // Keep ⌘Return in the text responder. A window-wide SwiftUI shortcut
    // can fire before the input method has finished composing a character.
    package override func performKeyEquivalent(with event: NSEvent) -> Bool {
        if window?.firstResponder === self && handleSend(event) { return true }
        return super.performKeyEquivalent(with: event)
    }

    private func handleSend(_ event: NSEvent) -> Bool {
        guard event.keyCode == 36 || event.keyCode == 76,
              event.modifierFlags.intersection([.command, .control, .option, .shift]) == .command else { return false }
        if hasMarkedText() { super.keyDown(with: event) }
        else if isEditable && !event.isARepeat { send?() }
        return true
    }

    package override func keyDown(with event: NSEvent) {
        if handleSend(event) { return }
        if !hasMarkedText(), event.modifierFlags.intersection([.command, .control, .option, .shift]).isEmpty,
           command?(event.keyCode) == true { return }
        super.keyDown(with: event)
    }
}

package struct PromptEditor: NSViewRepresentable {
    @Binding package var text: String
    package let focus: PromptFocus
    package let files: ([URL]) -> Void
    package let command: (UInt16) -> Bool
    package let send: () -> Void
    package let label: String
    package let drop: (Bool) -> Void
    @Environment(\.conversationHeight) private var height
    @Environment(\.isEnabled) private var enabled
    @Environment(\.conversationTextSize) private var textSize
    @ScaledMetric(relativeTo: .body) private var bodySize: CGFloat = 14
    private var size: CGFloat { bodySize * textSize.scale }

    package init(text: Binding<String>, focus: PromptFocus, files: @escaping ([URL]) -> Void,
                 command: @escaping (UInt16) -> Bool, send: @escaping () -> Void, label: String,
                 drop: @escaping (Bool) -> Void) {
        self._text = text
        self.focus = focus
        self.files = files
        self.command = command
        self.send = send
        self.label = label
        self.drop = drop
    }

    package func makeCoordinator() -> Coordinator { Coordinator(self) }

    package func sizeThatFits(_ proposal: ProposedViewSize, nsView: NSScrollView, context: Context) -> CGSize? {
        guard let width = proposal.width, width > 0 else { return nil }
        let font = NSFont.systemFont(ofSize: size)
        let content = ((text + " ") as NSString).boundingRect(
            with: NSSize(width: width, height: .greatestFiniteMagnitude),
            options: [.usesLineFragmentOrigin, .usesFontLeading], attributes: [.font: font])
        let viewport = min(max(32, ceil(content.height) + 10), max(32, floor(height / 3)))
        return CGSize(width: width, height: viewport)
    }

    package final class Coordinator: NSObject, NSTextViewDelegate {
        package var parent: PromptEditor
        package var updating = false
        package init(_ parent: PromptEditor) { self.parent = parent }

        package func textDidBeginEditing(_ notification: Notification) { parent.focus.focused = true }
        package func textDidEndEditing(_ notification: Notification) { parent.focus.focused = false }

        package func textDidChange(_ notification: Notification) {
            guard !updating, let view = notification.object as? PromptText else { return }
            parent.text = view.string
            parent.focus.composing = view.hasMarkedText()
            parent.focus.cursor = view.selectedRange()
        }

        package func textViewDidChangeSelection(_ notification: Notification) {
            guard !updating, let view = notification.object as? PromptText else { return }
            parent.focus.cursor = view.selectedRange()
            parent.focus.composing = view.hasMarkedText()
        }
    }

    package func makeNSView(context: Context) -> NSScrollView {
        let scroll = NSScrollView()
        scroll.hasVerticalScroller = true
        scroll.autohidesScrollers = true
        scroll.drawsBackground = false
        let view = PromptText(frame: scroll.contentView.bounds)
        view.isRichText = false
        view.drawsBackground = false
        view.allowsUndo = true
        view.isAutomaticQuoteSubstitutionEnabled = false
        view.isAutomaticDashSubstitutionEnabled = false
        view.isAutomaticTextReplacementEnabled = false
        view.isVerticallyResizable = true
        view.autoresizingMask = [.width]
        view.textContainer?.widthTracksTextView = true
        view.textContainer?.lineFragmentPadding = 0
        view.font = .systemFont(ofSize: size)
        view.textColor = NSColor(Reading.text)
        view.setAccessibilityLabel(label)
        view.string = text
        view.delegate = context.coordinator
        view.registerForDraggedTypes([.fileURL])
        focus.view = view
        scroll.documentView = view
        return scroll
    }

    package func updateNSView(_ scroll: NSScrollView, context: Context) {
        guard let view = scroll.documentView as? PromptText else { return }
        context.coordinator.updating = true
        defer { context.coordinator.updating = false }
        context.coordinator.parent = self
        view.importFiles = files
        view.command = command
        view.send = send
        view.highlightDrop = drop
        view.setAccessibilityLabel(label)
        view.isEditable = enabled
        if view.font?.pointSize != size { view.font = .systemFont(ofSize: size) }
        if !view.hasMarkedText(), !view.string.utf8.elementsEqual(text.utf8) {
            view.string = text
            view.localUndo.removeAllActions()
        }
    }

    package static func dismantleNSView(_ scroll: NSScrollView, coordinator: Coordinator) {
        guard let view = scroll.documentView as? PromptText else { return }
        if coordinator.parent.focus.view === view { coordinator.parent.focus.view = nil }
        view.delegate = nil
        view.importFiles = nil
        view.command = nil
        view.send = nil
        view.highlightDrop = nil
    }
}
