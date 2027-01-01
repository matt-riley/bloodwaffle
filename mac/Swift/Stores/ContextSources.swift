import Foundation

extension WorkspaceStore {
    private static let missingSource = "This message is no longer available."

    // Use the same navigation as search, so Back returns to the draft.
    package func openSource(_ id: UInt64, displayed: Snapshot) {
        guard let state = detail, state.selected == displayed.selected else { return }
        guard state.events.contains(where: { $0.id == id }) else { error = Self.missingSource; return }
        go(to: WorkspaceHit(id: state.selected, event: id, name: "", kind: "", snippet: ""))
    }

    // Append to the draft. Sending stays a separate, deliberate action.
    package func quoteSource(_ source: ContextRecall.Source, displayed: Snapshot) {
        guard !busy, !closed, !retryingSend, let state = detail, state.selected == displayed.selected,
              state.current?.canWrite == true, source.canQuote, var value = draft else { return }
        guard let entry = state.events.first(where: { $0.id == source.event }) else {
            error = Self.missingSource
            return
        }
        if !value.text.isEmpty && !value.text.hasSuffix("\n\n") {
            value.text += value.text.hasSuffix("\n") ? "\n" : "\n\n"
        }
        value.text += entry.quotation()
        guard value.text.utf8.count <= 65536 else { error = "This quote does not fit in the draft."; return }
        draft = value
        focusComposer += 1
    }
}
