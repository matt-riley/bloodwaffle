import SwiftUI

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
            if draft.isNew && store.detail?.current?.canShare == true { PrivateCreation(isolated: $draft.isolated) }
            HStack(alignment: .top, spacing: 12) {
                if let latest, let current = latest.current {
                    VStack(alignment: .leading) {
                        Text("Latest · v\(current.version)").bold()
                        SourceText(text: latest.text)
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
                    if preview {
                        ScrollView {
                            MarkdownText(source: draft.text)
                                .frame(maxWidth: .infinity, alignment: .leading).padding()
                        }.background(.background)
                    } else {
                        EditorTextView(text: $draft.text, vim: vim, mode: $mode,
                                         focusOnOpen: !draft.isNew).id(bufferID)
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
                .buttonStyle(.borderedProminent).keyboardShortcut("s")
                .disabled(!dirty || latest != nil || draft.text.utf8.count > 262144 ||
                          store.offline != nil || store.selection != draft.id ||
                          (draft.isNew && (draft.name.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty ||
                                           draft.name.utf8.count > 160)))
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
        .alert("Save changes to “\(draft.name.isEmpty ? "Untitled document" : draft.name)”?", isPresented: $discard) {
            Button("Save", action: save).disabled(latest != nil)
            Button("Keep editing", role: .cancel) {}
            Button("Discard", role: .destructive) { store.editor = nil }
        }
    }

    private func save() {
        Task {
            do {
                try await store.saveDocument(draft)
                store.editor = nil
            } catch { failure = error.localizedDescription }
        }
    }
}
