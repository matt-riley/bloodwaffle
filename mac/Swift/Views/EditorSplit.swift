import SwiftUI
import WaffleCore

// HSplitView doesn't expose the divider position. Keep the two SwiftUI panes
// in a native split view so the divider can follow the saved width ratio.
struct EditorSplit<Left: View, Right: View>: NSViewRepresentable {
    let editor: EditorTabs
    var compact = false
    let changed: () -> Void
    @ViewBuilder var left: () -> Left
    @ViewBuilder var right: () -> Right

    func makeCoordinator() -> Coordinator { Coordinator(editor: editor, changed: changed) }

    func makeNSView(context: Context) -> NSSplitView {
        let split = NSSplitView()
        split.isVertical = true
        split.dividerStyle = .thin
        split.delegate = context.coordinator
        return split
    }

    func updateNSView(_ split: NSSplitView, context: Context) {
        let coordinator = context.coordinator
        coordinator.updating = true
        defer { coordinator.updating = false }
        let expected = editor.split ? 2 : 1
        let wasSplit = split.subviews.count == 2
        if split.subviews.count > expected { split.subviews.last?.removeFromSuperview() }
        coordinator.mount(left(), at: 0, in: split)
        if editor.split { coordinator.mount(right(), at: 1, in: split) }
        let hidden = compact && editor.split
        let first = split.subviews.first
        let last = split.subviews.last
        if editor.split {
            first?.isHidden = hidden && editor.active === editor.right
            last?.isHidden = hidden && editor.active === editor.left
        } else {
            first?.isHidden = false
        }
        if wasSplit != editor.split || coordinator.compact != hidden || hidden {
            coordinator.compact = hidden
            coordinator.arrange(split)
        }
    }

    @MainActor
    final class Coordinator: NSObject, NSSplitViewDelegate {
        let editor: EditorTabs
        let changed: () -> Void
        var updating = false
        var compact = false
        private let minimum = WorkspaceGeometry.minimumEditor

        init(editor: EditorTabs, changed: @escaping () -> Void) {
            self.editor = editor
            self.changed = changed
        }

        func mount<Content: View>(_ content: Content, at index: Int, in split: NSSplitView) {
            if split.subviews.indices.contains(index), let host = split.subviews[index] as? NSHostingView<Content> {
                host.rootView = content
            } else {
                let host = NSHostingView(rootView: content)
                host.sizingOptions = []
                host.frame = split.bounds
                split.addArrangedSubview(host)
            }
        }

        func splitView(_ splitView: NSSplitView, constrainMinCoordinate proposedMinimumPosition: CGFloat,
                       ofSubviewAt dividerIndex: Int) -> CGFloat { minimum }

        func splitView(_ splitView: NSSplitView, constrainMaxCoordinate proposedMaximumPosition: CGFloat,
                       ofSubviewAt dividerIndex: Int) -> CGFloat {
            splitView.bounds.width - splitView.dividerThickness - minimum
        }

        func splitView(_ splitView: NSSplitView, resizeSubviewsWithOldSize oldSize: NSSize) {
            arrange(splitView)
        }

        func arrange(_ split: NSSplitView) {
            guard let first = split.subviews.first else { return }
            let prior = updating
            updating = true
            defer { updating = prior }
            guard split.subviews.count == 2 else {
                first.frame = split.bounds
                return
            }
            if compact {
                for pane in split.subviews where !pane.isHidden { pane.frame = split.bounds }
                return
            }
            let available = max(0, split.bounds.width - split.dividerThickness)
            let limit = min(minimum, available / 2)
            let width = min(available - limit, max(limit, (available * editor.splitFraction).rounded()))
            first.frame = NSRect(x: 0, y: 0, width: width, height: split.bounds.height)
            split.subviews[1].frame = NSRect(x: width + split.dividerThickness, y: 0,
                                             width: available - width, height: split.bounds.height)
        }

        func splitViewDidResizeSubviews(_ notification: Notification) {
            guard !updating, !compact, editor.split, let split = notification.object as? NSSplitView,
                  split.subviews.count == 2 else { return }
            let available = split.bounds.width - split.dividerThickness
            let width = split.subviews[0].frame.width
            guard available >= minimum * 2, width >= minimum, width <= available - minimum else { return }
            editor.splitFraction = width / available
            changed()
        }
    }
}
