import SwiftUI

// NSTextView stores its scroll, selection and Vim state. Move the same scroll
// view between hosts instead of reconstructing it or copying a draft.
@MainActor
final class ProjectEditorSurface {
    let scroll: NSScrollView
    let view: WorkspaceTextView
    private let coordinator = EditorTextView.Coordinator()

    init(tab: EditorTab) {
        coordinator.report = { [weak tab] in tab?.position = $0 }
        (scroll, view) = EditorTextView.makeBuffer(text: tab.text, path: tab.path,
                                                 editable: !tab.base.readOnly, delegate: coordinator)
        view.changed = { [weak tab] in tab?.text = $0 }
        view.status = { [weak tab] in tab?.mode = $0 }
    }

    func reload(_ text: String, selection: NSRange) {
        let clip = scroll.contentView
        let y = clip.bounds.minY
        view.finishVimEdit()
        view.breakUndoCoalescing()
        view.string = text
        view.tabUndo.removeAllActions()
        view.applyJump(SourceJump(range: selection), focus: false)
        view.highlight()
        let limit = max(0, view.bounds.height - clip.bounds.height)
        clip.scroll(to: NSPoint(x: 0, y: min(y, limit)))
        scroll.reflectScrolledClipView(clip)
    }

    // Register the buffer and its matching merge state as one undo step.
    // Do not let NSTextView also register a whole-file text replacement.
    func merge(_ text: String, selection: NSRange, undo: @escaping @MainActor () -> Void) {
        view.finishVimEdit()
        view.breakUndoCoalescing()
        let manager = view.tabUndo
        manager.disableUndoRegistration()
        view.textStorage?.replaceCharacters(in: NSRange(location: 0, length: (view.string as NSString).length), with: text)
        manager.enableUndoRegistration()
        manager.registerUndo(withTarget: view) { _ in MainActor.assumeIsolated { undo() } }
        manager.setActionName("Apply Merge")
        view.applyJump(SourceJump(range: selection), focus: false)
        view.highlight()
    }
}

struct ProjectEditorHost: NSViewRepresentable {
    let tab: EditorTab
    let editor: EditorTabs
    let vim: Bool
    let isRight: Bool
    @Environment(\.isEnabled) private var enabled

    final class Host: NSView {
        var focusID: UUID?
    }

    func makeNSView(context: Context) -> Host { Host() }

    func updateNSView(_ host: Host, context: Context) {
        // SwiftUI can update the outgoing pane once more during a join.
        // Only the current owner may reparent a tab's scroll view.
        guard (isRight ? editor.right : editor.left) === tab else { return }
        let surface = tab.surface
        let view = surface.view
        let scroll = surface.scroll
        view.labelBuffer(path: tab.path, pane: editor.split ? (isRight ? "Right pane" : "Left pane") : nil)
        if scroll.superview !== host {
            host.subviews.forEach { $0.removeFromSuperview() }
            scroll.removeFromSuperview()
            scroll.frame = host.bounds
            scroll.autoresizingMask = [.width, .height]
            host.addSubview(scroll)
            host.focusID = nil
        }
        view.isEditable = enabled && !tab.base.readOnly
        view.focused = { [weak editor, weak tab] in
            // AppKit initially proposes the first text view in the sheet.
            // This isn't a user navigation and must not clear forward history.
            guard let editor, let tab, editor.active !== tab, editor.active.pendingJump == nil,
                  editor.left === tab || editor.right === tab else { return }
            editor.select(tab)
        }
        if view.vim != vim { view.setVim(vim, focus: false) }
        let request = editor.focusID
        guard host.focusID != request, editor.active === tab || tab.pendingJump != nil else { return }
        host.focusID = request
        DispatchQueue.main.async { [weak host, weak tab, weak editor] in
            guard let host, let tab, let editor, editor.focusID == request,
                  scroll.superview === host, let window = host.window else { return }
            let active = editor.active === tab
            if active { window.initialFirstResponder = view }
            if let jump = tab.pendingJump {
                tab.pendingJump = nil
                // Rehydrate both visible selections, but only focus one pane.
                view.applyJump(jump, focus: active)
                if let y = tab.pendingScrollY {
                    tab.pendingScrollY = nil
                    // Reading a file can leave the caret outside the viewport.
                    // Restore that reading position independently of the caret.
                    let clip = scroll.contentView
                    let limit = max(0, view.bounds.height - clip.bounds.height)
                    clip.scroll(to: NSPoint(x: 0, y: min(limit, max(0, y))))
                    scroll.reflectScrolledClipView(clip)
                }
            } else if active { window.makeFirstResponder(view) }
            // The comparison shrinks the draft pane. Keep the insertion point
            // visible without moving it to a different line or stealing focus.
            if tab.latest != nil { view.centerSelectionInVisibleArea(nil) }
        }
    }
}
