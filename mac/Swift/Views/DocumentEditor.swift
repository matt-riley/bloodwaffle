import SwiftUI
import WaffleCore

struct DocumentEditor: View {
    let store: WorkspaceStore
    @Binding private var draft: DocumentDraft
    @State private var reload = false
    @State private var bufferID = UUID()
    @State private var failure: String?
    @State private var preview = false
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
                } else {
                    Text(verbatim: draft.name).font(.headline).lineLimit(1)
                    Text("v\(draft.version)").foregroundStyle(.secondary)
                }
                Spacer()
                Toggle("Vim", isOn: $vim)
                    .toggleStyle(.button).help("Vim motions in the editor")
                    .disabled(preview)
                if !draft.isWidget { Toggle("Preview", isOn: $preview).toggleStyle(.button) }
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
            HStack(alignment: .top, spacing: 12) {
                if let latest, let current = latest.current {
                    VStack(alignment: .leading) {
                        Text("Latest · v\(current.version)").bold()
                        if draft.isWidget { WidgetSource(text: latest.text) }
                        else { SourceText(text: latest.text) }
                        HStack {
                            Button("Copy My Draft") {
                                NSPasteboard.general.clearContents()
                                NSPasteboard.general.setString(draft.text, forType: .string)
                            }
                            Button("Reload Shared Text…") { reload = true }
                        }
                        Button("Keep My Text and Merge Against v\(current.version)") {
                            draft.updateBase(latest, reload: false)
                            failure = nil
                        }
                        .alert("Replace your draft with v\(current.version)?", isPresented: $reload) {
                            Button("Cancel", role: .cancel) {}
                            Button("Reload Shared Text", role: .destructive) {
                                draft.updateBase(latest, reload: true)
                                bufferID = UUID()
                                failure = nil
                            }
                        }
                    }
                }
                VStack(alignment: .leading) {
                    if latest != nil { Text("Your draft").bold() }
                    if preview && !draft.isWidget {
                        ScrollView {
                            MarkdownText(source: draft.text)
                                .frame(maxWidth: .infinity, alignment: .leading).padding()
                        }.background(.background)
                    } else {
                        EditorTextView(text: $draft.text, vim: vim, mode: $mode,
                                         focusOnOpen: !draft.isNew, path: draft.isWidget ? "widget.html" : nil).id(bufferID)
                    }
                }
            }
            if latest != nil {
                Label("A newer version is available. Merge its changes into your draft before updating the base.",
                      systemImage: "exclamationmark.triangle")
            }
            if let error = failure ?? store.offline {
                Text(verbatim: error).foregroundStyle(.red).textSelection(.enabled)
            }
            HStack {
                if vim && !preview {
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
        .frame(minWidth: 660, idealWidth: 780, minHeight: 440, idealHeight: 550)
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
