import AppKit

@MainActor package final class WorkspaceFocus {
    private weak var responder: NSResponder?
    private weak var window: NSWindow?
    private var item: UInt64?

    package func capture(_ id: UInt64, window: NSWindow?) {
        self.window = window
        responder = window?.firstResponder
        item = id
    }

    package func reset() {
        item = nil
        responder = nil
        window = nil
    }

    package func restore(_ id: UInt64) {
        guard id == item, let responder, let window, window.attachedSheet == nil else { return }
        if let view = responder as? NSView, view.window !== window || view.isHiddenOrHasHiddenAncestor { return }
        window.makeFirstResponder(responder)
    }
    package init(responder: NSResponder? = nil, window: NSWindow? = nil, item: UInt64? = nil) {
        self.responder = responder
        self.window = window
        self.item = item
    }
}

extension WorkspaceStore {
    package var showingPane: Bool { showingEditor || showChanges || showFiles || planPane != nil }

    package func revealEditor() {
        guard let fileEditor else { return }
        if !reviewSelected { conversationFocus.capture(selection, window: window) }
        editorSelected = true
        reviewSelected = true
        fileEditor.focusActive()
    }

    package func workPlacement(_ width: CGFloat) -> WorkspacePlacement {
        geometry.placement(width: width, files: showingPane, editor: showingEditor, split: fileEditor?.split == true)
    }

    package var placement: WorkspacePlacement {
        workPlacement(window?.contentLayoutRect.width ?? 1190)
    }

    package var showingDetails: Bool { compactDetails || placement.details > 0 }

    package func toggleDetails() {
        if showingDetails {
            compactDetails = false
            detailsVisible = false
        } else {
            detailsFocus.capture(selection, window: window)
            detailsVisible = true
            compactDetails = placement.details == 0
        }
    }

    package func toggleFiles() {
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

    package func openChanges() {
        guard canUseWorkSurface, detail?.canReview == true, offline == nil else { return }
        if !showingPane || !reviewSelected { conversationFocus.capture(selection, window: window) }
        closePlan()
        editorSelected = false
        showFiles = false
        showChanges = true
        reviewSelected = true
    }

    package func closeChanges() {
        guard showChanges, !gitBusy else { return }
        showChanges = false
        reviewSelected = false
        conversationFocus.restore(selection)
    }

    package func switchPane(toReview: Bool) {
        guard showingPane, toReview != reviewSelected else { return }
        let current = toReview ? conversationFocus : reviewFocus
        current.capture(selection, window: window)
        reviewSelected = toReview
    }
}
