import AppKit

@MainActor final class WorkspaceFocus {
    private weak var responder: NSResponder?
    private weak var window: NSWindow?
    private var item: UInt64?

    func capture(_ id: UInt64, window: NSWindow?) {
        self.window = window
        responder = window?.firstResponder
        item = id
    }

    func reset() {
        item = nil
        responder = nil
        window = nil
    }

    func restore(_ id: UInt64) {
        guard id == item, let responder, let window, window.attachedSheet == nil else { return }
        if let view = responder as? NSView, view.window !== window || view.isHiddenOrHasHiddenAncestor { return }
        window.makeFirstResponder(responder)
    }
}

extension WorkspaceStore {
    var showingPane: Bool { showingEditor || showChanges || showFiles || planPane != nil }

    func revealEditor() {
        guard let fileEditor else { return }
        if !reviewSelected { conversationFocus.capture(selection, window: window) }
        editorSelected = true
        reviewSelected = true
        fileEditor.focusActive()
    }

    func workPlacement(_ width: CGFloat) -> WorkspacePlacement {
        geometry.placement(width: width, files: showingPane, editor: showingEditor, split: fileEditor?.split == true)
    }

    var placement: WorkspacePlacement {
        workPlacement(window?.contentLayoutRect.width ?? 1190)
    }

    var showingDetails: Bool { compactDetails || placement.details > 0 }

    func toggleDetails() {
        if showingDetails {
            compactDetails = false
            detailsVisible = false
        } else {
            detailsFocus.capture(selection, window: window)
            detailsVisible = true
            compactDetails = placement.details == 0
        }
    }

    func toggleFiles() {
        if !showingEditor && showFiles && (reviewSelected || placement.review > 0) {
            showFiles = false
            reviewSelected = false
        } else {
            if !showingPane { conversationFocus.capture(selection, window: window) }
            closePlan()
            editorSelected = false
            showChanges = false
            showFiles = true
            reviewSelected = true
        }
    }

    func openChanges() {
        guard canUseWorkSurface, detail?.canReview == true, offline == nil else { return }
        if !showingPane || !reviewSelected { conversationFocus.capture(selection, window: window) }
        closePlan()
        editorSelected = false
        showFiles = false
        showChanges = true
        reviewSelected = true
    }

    func closeChanges() {
        guard showChanges, !gitBusy else { return }
        showChanges = false
        reviewSelected = false
        conversationFocus.restore(selection)
    }

    func switchPane(toReview: Bool) {
        guard showingPane, toReview != reviewSelected else { return }
        let current = toReview ? conversationFocus : reviewFocus
        current.capture(selection, window: window)
        reviewSelected = toReview
    }
}
