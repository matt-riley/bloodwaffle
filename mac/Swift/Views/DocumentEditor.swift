import SwiftUI
import WaffleCore

struct DocumentEditor: View {
    let store: WorkspaceStore
    @Binding private var draft: DocumentDraft
    @State private var reload = false
    @State private var bufferID = UUID()
    @State private var failure: String?
    @State private var pane = Pane.draft
    @State private var focusRequest = 0
    @State private var reloadTarget: Snapshot?
    @State private var width: CGFloat = 0
    private enum Pane { case draft, preview, shared, history }
    @State private var keepSourceVisible = false
    private var split: Bool { width >= 732 }
    private var selection: Binding<Pane> {
        Binding(get: { keepSourceVisible ? .draft : pane }, set: { selected in
            keepSourceVisible = false
            pane = selected
        })
    }
    private var preview: Bool { pane == .preview }
    private var showDraft: Bool { split || pane == .draft || keepSourceVisible }
    private var readOnly: Bool { store.detail?.current.map(draft.canSave(in:)) != true }
    @State private var discard = false
    @AppStorage("VimMotions") private var vim = false
    @State private var mode = "NORMAL"

    init(store: WorkspaceStore, initial: DocumentDraft) {
        self.store = store
        _draft = Binding(get: { store.editor ?? initial }, set: { edited in
            guard store.editor?.id == edited.id else { return }
            store.editor = edited
        })
    }

    private var dirty: Bool { draft.dirty }
    private var canSave: Bool {
        guard dirty, latest == nil, !store.busy, !store.reviewingClose, store.offline == nil,
              store.editor?.id == draft.id, store.detail?.current.map(draft.canSave(in:)) == true,
              draft.text.utf8.count <= 262144 else { return false }
        return !draft.isNew || (!draft.name.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty &&
                                draft.name.utf8.count <= 160)
    }
    private var latest: Snapshot? {
        guard !draft.isNew, let state = store.detail, state.selected == draft.id,
              state.current?.version != draft.version else { return nil }
        return state
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            HStack {
                if draft.isNew {
                    Text(draft.isWidget ? "New widget" : "New document").font(.headline)
                    DocumentNameField(label: draft.isWidget ? "Widget name" : "Document name", text: $draft.name)
                        .disabled(readOnly)
                } else {
                    Text(verbatim: draft.name).font(.title2.bold()).lineLimit(1).accessibilityAddTraits(.isHeader)
                    Text("v\(draft.version)").foregroundStyle(.secondary)
                }
                Spacer()
                Toggle("Vim", isOn: $vim)
                    .toggleStyle(.button).help("Vim motions in the editor")
                    .disabled(!showDraft || readOnly)
            }
            PendingToolReview(store: store)
            if draft.isWidget {
                Label("HTML is shown as text. Saving publishes the code to browser participants and keeps the current shared data.",
                      systemImage: "info.circle").font(.callout).foregroundStyle(.secondary)
                if draft.isNew, let current = store.detail?.current {
                    Text("Create in \(store.detail?.path(to: current) ?? current.name)").lineLimit(1)
                }
            }
            if draft.isNew && store.detail?.current?.canShare == true { PrivateCreation(isolated: $draft.isolated) }
            if !draft.isWidget || latest != nil {
                Picker("Document pane", selection: selection) {
                    Text(latest == nil ? "Source" : "My draft").tag(Pane.draft)
                    if !draft.isWidget { Text("Preview").tag(Pane.preview) }
                    if let version = latest?.current?.version { Text("Shared v\(version)").tag(Pane.shared) }
                    if !draft.isNew && !draft.isWidget { Text("History").tag(Pane.history) }
                }
                .pickerStyle(.segmented).labelsHidden()
                .accessibilityLabel("Document pane")
            }
            if let latest, let current = latest.current {
                Label("Shared v\(current.version) is available. Review it before saving.",
                      systemImage: "exclamationmark.triangle")
                    .foregroundStyle(Reading.attention)
                conflictActions(latest, current)
            } else if readOnly {
                HStack {
                    Text("Editing is unavailable.").foregroundStyle(Reading.danger)
                    copyDraft
                }
            }
            editor
            if let error = failure ?? store.offline {
                Text(verbatim: error).foregroundStyle(.red).textSelection(.enabled)
            }
            HStack {
                if vim && showDraft {
                    Text(mode).font(.system(.caption, design: .monospaced).bold())
                        .foregroundStyle(Color.accentColor)
                    Text("i insert · Esc normal").font(.caption).foregroundStyle(.secondary)
                }
                Text("\(draft.text.utf8.count) / 262144 bytes").foregroundStyle(.secondary)
                Spacer()
                Button("Cancel") {
                    if dirty { discard = true } else { store.editor = nil }
                }
                .keyboardShortcut(.cancelAction)
                Button("Save", action: save)
                .buttonStyle(.borderedProminent)
                .keyboardShortcut(canSave && !discard && !reload ? KeyboardShortcut("s") : nil)
                .disabled(!canSave)
            }
        }
        .padding(18)
        .frame(minWidth: draft.isWidget ? 660 : 0, idealWidth: 780, minHeight: draft.isWidget ? 440 : 0, idealHeight: 550)
        .foregroundStyle(Reading.text)
        .background(Reading.canvas)
        .onChange(of: latest?.current?.version, initial: true) { _, version in
            if let version {
                if split || pane != .draft { pane = .shared }
                AccessibilityNotification.Announcement("Shared revision \(version) is available. Review it before saving.").post()
            } else if pane == .shared { pane = .draft }
        }
        .onChange(of: pane) { _, new in
            if new == .draft { focusRequest += 1; keepSourceVisible = false }
        }
        .disabled(store.busy || store.reviewingClose)
        .onChange(of: store.closeTabRequest) {
            guard !store.busy && !store.reviewingClose else { return }
            if dirty { discard = true } else { store.editor = nil }
        }
        .interactiveDismissDisabled(dirty || store.busy)
        .alert("Save changes to “\(draft.name.isEmpty ? draft.untitled : draft.name)”?", isPresented: $discard) {
            Button("Save", action: save).disabled(!canSave)
            Button("Keep editing", role: .cancel) {}
            Button("Discard", role: .destructive) { store.editor = nil }
        }
    }

    private var editor: some View {
        GeometryReader { proxy in
            let side = split ? (proxy.size.width - 12) / 2 : proxy.size.width
            let comparing = pane != .draft
            ZStack(alignment: .leading) {
                EditorTextView(text: $draft.text, vim: vim, mode: $mode,
                               focusOnOpen: !draft.isNew, path: draft.isWidget ? "widget.html" : nil,
                               markdown: !draft.isWidget, label: latest == nil ? "Source" : "My draft",
                               focusRequest: focusRequest)
                    .id(bufferID)
                    .frame(width: split && comparing ? side : proxy.size.width)
                    .opacity(showDraft ? 1 : 0)
                    .allowsHitTesting(showDraft)
                    .accessibilityHidden(!showDraft)
                    .disabled(readOnly || !showDraft)
                if comparing {
                    inspection
                        .frame(width: side, height: proxy.size.height)
                        .offset(x: split ? side + 12 : 0)
                        .opacity(keepSourceVisible ? 0 : 1)
                        .allowsHitTesting(!keepSourceVisible)
                        .accessibilityHidden(keepSourceVisible)
                }
            }
        }
        .onGeometryChange(for: CGFloat.self) { $0.size.width } action: { next in
            let wide = next >= 732
            if width == 0 && wide {
                if latest != nil { pane = .shared }
                else if !draft.isWidget { pane = .preview }
            } else if split && !wide {
                // Capture focus before hiding a control. A later onChange would
                // see the already-disabled AppKit field and lose the selection.
                keepSourceVisible = (store.window?.firstResponder as? WorkspaceTextView)?.isEditable == true
            } else if wide { keepSourceVisible = false }
            width = next
        }
    }

    @ViewBuilder private var inspection: some View {
        if pane == .shared, let latest, let current = latest.current {
            if draft.isWidget { WidgetSource(text: latest.text) }
            else { SourceText(text: latest.text, label: "Shared v\(current.version)") }
        } else if pane == .history, let place = store.detail?.current {
            HistoryView(store: store, place: place, inline: true)
        } else if preview {
            DocumentPreview(text: draft.text)
        }
    }

    private var copyDraft: some View {
        Button("Copy My Draft") {
            NSPasteboard.general.clearContents()
            NSPasteboard.general.setString(draft.text, forType: .string)
        }
    }

    private func conflictActions(_ latest: Snapshot, _ current: Place) -> some View {
        HStack {
            copyDraft
            Button("Keep My Text") {
                draft.updateBase(latest, reload: false)
                failure = nil
            }
            .help("Merge against v\(current.version)")
            .disabled(readOnly)
            Button("Reload Shared Text…") {
                reloadTarget = latest
                reload = true
            }
            .disabled(readOnly)
        }
        .alert("Replace your draft with v\(reloadTarget?.current?.version ?? current.version)?",
               isPresented: $reload, presenting: reloadTarget) { target in
            Button("Cancel", role: .cancel) {}
            Button("Reload Shared Text", role: .destructive) {
                guard let current = store.detail?.current, draft.canSave(in: current),
                      target.current?.version == current.version else {
                    failure = "The shared version changed. Review it before reloading."
                    return
                }
                draft.updateBase(target, reload: true)
                bufferID = UUID()
                failure = nil
            }
        }
    }

    private func save() {
        guard canSave, (NSApp.keyWindow?.firstResponder as? NSTextView)?.hasMarkedText() != true else { return }
        Task {
            do {
                try await store.saveDocument(draft)
                store.editor = nil
            } catch { failure = error.localizedDescription }
        }
    }
}

// The shared AppKit field editor can replay a title edit without publishing
// the restored string through SwiftUI. Keep the saved draft in sync with
// exactly the field editor that owns this control while it is editing.
private struct DocumentNameField: NSViewRepresentable {
    let label: String
    @Binding var text: String
    @Environment(\.isEnabled) private var enabled

    func makeCoordinator() -> Coordinator { Coordinator($text) }

    func makeNSView(context: Context) -> NSTextField {
        let field = NSTextField(string: text)
        context.coordinator.observe(field)
        field.placeholderString = label
        field.setAccessibilityLabel(label)
        field.usesSingleLineMode = true
        field.setContentCompressionResistancePriority(.defaultLow, for: .horizontal)
        Task { @MainActor [weak field] in
            guard let field, let window = field.window, field.isEnabled else { return }
            window.makeFirstResponder(field)
        }
        return field
    }

    func updateNSView(_ field: NSTextField, context: Context) {
        context.coordinator.text = $text
        field.isEnabled = enabled
        if field.currentEditor() == nil && !field.stringValue.utf8.elementsEqual(text.utf8) {
            field.stringValue = text
        }
    }

    @MainActor final class Coordinator: NSObject {
        var text: Binding<String>
        private weak var field: NSTextField?
        init(_ text: Binding<String>) { self.text = text }

        func observe(_ field: NSTextField) {
            self.field = field
            let center = NotificationCenter.default
            center.addObserver(self, selector: #selector(started(_:)),
                               name: NSControl.textDidBeginEditingNotification, object: field)
            center.addObserver(self, selector: #selector(edited(_:)),
                               name: NSControl.textDidChangeNotification, object: field)
            center.addObserver(self, selector: #selector(stopped(_:)),
                               name: NSControl.textDidEndEditingNotification, object: field)
        }

        @objc private func started(_ note: Notification) {
            guard let manager = field?.currentEditor()?.undoManager else { return }
            for name: Notification.Name in [.NSUndoManagerDidUndoChange, .NSUndoManagerDidRedoChange] {
                NotificationCenter.default.addObserver(self, selector: #selector(edited(_:)), name: name, object: manager)
            }
        }

        @objc private func edited(_ note: Notification) {
            if let editor = field?.currentEditor() { text.wrappedValue = editor.string }
        }

        @objc private func stopped(_ note: Notification) {
            for name: Notification.Name in [.NSUndoManagerDidUndoChange, .NSUndoManagerDidRedoChange] {
                NotificationCenter.default.removeObserver(self, name: name, object: nil)
            }
        }
    }
}
