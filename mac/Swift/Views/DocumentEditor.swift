import SwiftUI

struct DocumentEditor: View {
    let store: WorkspaceStore
    @State private var draft: DocumentDraft
    @State private var original: String
    @State private var failure: String?
    @State private var preview = false
    @State private var discard = false
    @AppStorage("VimMotions") private var vim = false
    @State private var mode = "NORMAL"

    init(store: WorkspaceStore, initial: DocumentDraft) {
        self.store = store
        _draft = State(initialValue: initial)
        _original = State(initialValue: initial.text)
    }

    private var dirty: Bool { !original.utf8.elementsEqual(draft.text.utf8) || (draft.isNew && !draft.name.isEmpty) }
    private var latest: Snapshot? {
        guard !draft.isNew, let state = store.detail, state.selected == draft.id,
              state.current?.version != draft.version else { return nil }
        return state
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            HStack {
                if draft.isNew {
                    Text("New document").font(.headline)
                    TextField("Document name", text: $draft.name)
                } else {
                    Text(verbatim: draft.name).font(.headline).lineLimit(1)
                    Text("v\(draft.version)").foregroundStyle(.secondary)
                }
                Spacer()
                Toggle("Vim", isOn: $vim)
                    .toggleStyle(.button).help("Vim motions in the document editor")
                    .disabled(preview)
                Toggle("Preview", isOn: $preview).toggleStyle(.button)
            }
            HStack(alignment: .top, spacing: 12) {
                if let latest, let current = latest.current {
                    VStack(alignment: .leading) {
                        Text("Latest · v\(current.version)").bold()
                        SourceText(text: latest.text)
                        Button("Use v\(current.version) as base, keep my text") {
                            draft.version = current.version
                            original = latest.text
                            failure = nil
                        }
                    }
                }
                VStack(alignment: .leading) {
                    if latest != nil { Text("Your draft").bold() }
                    if preview {
                        ScrollView {
                            MarkdownText(source: draft.text)
                                .frame(maxWidth: .infinity, alignment: .leading).padding()
                        }.background(.background)
                    } else {
                        EditorTextView(text: $draft.text, vim: vim, mode: $mode,
                                         focusOnOpen: !draft.isNew)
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
                Button("Save") {
                    Task {
                        do {
                            try await store.saveDocument(draft)
                            store.editor = nil
                        } catch { failure = error.localizedDescription }
                    }
                }
                .buttonStyle(.borderedProminent).keyboardShortcut("s")
                .disabled(!dirty || latest != nil || draft.text.utf8.count > 262144 ||
                          store.offline != nil || store.selection != draft.id ||
                          (draft.isNew && (draft.name.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty ||
                                           draft.name.utf8.count > 160)))
            }
        }
        .padding(18)
        .frame(minWidth: 660, idealWidth: 780, minHeight: 440, idealHeight: 550)
        .disabled(store.busy)
        .interactiveDismissDisabled()
        .alert("Discard unsaved changes?", isPresented: $discard) {
            Button("Keep editing", role: .cancel) {}
            Button("Discard", role: .destructive) { store.editor = nil }
        }
    }
}
