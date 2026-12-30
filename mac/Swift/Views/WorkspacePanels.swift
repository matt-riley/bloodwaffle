import SwiftUI

struct OrganizeItem: Identifiable {
    let action: PlaceAction
    let place: Place
    let destination: String
    var id: UInt64 { place.id }
}

struct OrganizePanel: View {
    let store: WorkspaceStore
    let request: OrganizeItem
    @Environment(\.dismiss) private var dismiss
    @State private var name: String
    @State private var folder = ""
    @State private var isolated = false
    @State private var failure: String?
    @State private var saving = false
    @FocusState private var focused: Bool

    init(store: WorkspaceStore, request: OrganizeItem) {
        self.store = store
        self.request = request
        _name = State(initialValue: request.action == .rename ? request.place.name : "")
    }

    private var needsName: Bool { request.action == .createSpace || request.action == .rename }
    private var allowed: Bool {
        guard let state = store.snapshot, let current = state.place(request.id),
              current.name == request.place.name, current.parent == request.place.parent else { return false }
        return current.allows(request.action, in: state) && state.path(to: current) == request.destination
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 14) {
            Text(request.action.rawValue).font(.title2.bold())
            Label(request.destination, systemImage: request.place.icon).foregroundStyle(.secondary)
                .textSelection(.enabled).lineLimit(4)
            if needsName {
                TextField("Name", text: $name).focused($focused)
                if request.action == .createSpace && request.place.canShare { PrivateCreation(isolated: $isolated) }
                if request.action == .createSpace && store.snapshot?.who == 1 && store.api.localOwner {
                    HStack {
                        Text(folder.isEmpty ? "Inherit the parent project folder" : folder)
                            .lineLimit(2).truncationMode(.middle).foregroundStyle(.secondary)
                        Spacer()
                        if !folder.isEmpty { Button("Clear") { folder = "" } }
                        Button("Choose Folder…") {
                            let panel = NSOpenPanel()
                            panel.canChooseDirectories = true
                            panel.canChooseFiles = false
                            panel.allowsMultipleSelection = false
                            if panel.runModal() == .OK, let url = panel.url { folder = url.path }
                        }
                    }
                }
            } else if request.action == .archive {
                Text("This hides the item and its children from the sidebar and stops active turns there. Authorized drafts stay available when you restore the item.")
            }
            if !allowed { Text("The item or your access changed. Reopen this action.").foregroundStyle(.orange) }
            if let failure { Text(failure).foregroundStyle(.red).textSelection(.enabled) }
            HStack {
                Spacer()
                Button("Cancel") { dismiss() }.keyboardShortcut(.cancelAction)
                Button(request.action == .createSpace ? "Create Space" : request.action.rawValue,
                       role: request.action == .archive ? .destructive : nil) {
                    saving = true
                    Task {
                        defer { saving = false }
                        do {
                            try await store.organize(request.action, item: request.place, name: name, folder: folder, isolated: isolated)
                            dismiss()
                        } catch { failure = error.localizedDescription }
                    }
                }
                .keyboardShortcut(.defaultAction)
                .disabled(!allowed || store.busy || store.offline != nil ||
                          (needsName && (name.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty ||
                                         name.utf8.count > 160)))
            }
        }
        .onAppear { focused = needsName }
        .frame(width: 440).padding(20).disabled(saving).interactiveDismissDisabled(saving)
    }
}

struct ArchivePanel: View {
    let store: WorkspaceStore
    @Environment(\.dismiss) private var dismiss
    @State private var failure: String?
    @State private var saving = false

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            HStack {
                Text("Archive").font(.title2.bold())
                Spacer()
                Button("Done") { dismiss() }.keyboardShortcut(.cancelAction)
            }
            if let state = store.snapshot {
                List(state.rows.filter { !$0.active }) { item in
                    HStack {
                        VStack(alignment: .leading) {
                            Label(state.path(to: item), systemImage: item.icon).lineLimit(2)
                            if !item.archived || (item.parent != 0 && state.place(item.parent)?.active != true) {
                                Text("Restore the parent first.").font(.caption).foregroundStyle(.secondary)
                            } else if item.role < 3 {
                                Text("An Editor or Admin can restore this item.").font(.caption).foregroundStyle(.secondary)
                            }
                        }
                        Spacer()
                        if state.canRestore(item) {
                            Button("Restore") {
                                saving = true
                                Task {
                                    defer { saving = false }
                                    do { try await store.organize(.restore, item: item); dismiss() }
                                    catch { failure = error.localizedDescription }
                                }
                            }.disabled(store.busy || store.offline != nil)
                        }
                    }.padding(.vertical, 4)
                }
                .overlay {
                    if !state.rows.contains(where: { !$0.active }) {
                        ContentUnavailableView("Archive is empty", systemImage: "archivebox")
                    }
                }
            }
            if let failure { Text(failure).foregroundStyle(.red) }
        }
        .padding(18).frame(width: 540, height: 390).disabled(saving).interactiveDismissDisabled(saving)
    }
}

struct WorkspaceSearchPanel: View {
    let store: WorkspaceStore
    @State private var results = WorkspaceSearch()
    @State private var text = ""
    @FocusState private var focused: Bool
    @Environment(\.dismiss) private var dismiss

    private var visible: [WorkspaceHit] {
        let active = Set(store.snapshot?.rows.filter(\.active).map(\.id) ?? [])
        guard results.query == text else { return [] }
        return results.hits.filter { active.contains($0.id) }
    }

    private func open(_ index: Int) {
        let hits = visible
        guard hits.indices.contains(index) else { return }
        store.go(to: hits[index])
    }

    private func move(_ step: Int) -> KeyPress.Result {
        results.index = max(0, min(visible.count - 1, results.index + step))
        return .handled
    }

    var body: some View {
        VStack(spacing: 10) {
            HStack {
                Image(systemName: "magnifyingglass").foregroundStyle(.secondary)
                TextField("Search spaces, sessions, shared items and messages", text: $text)
                    .textFieldStyle(.plain).font(.title3).focused($focused)
                    .onSubmit { open(results.index) }
                    .onKeyPress(.upArrow) { move(-1) }
                    .onKeyPress(.downArrow) { move(1) }
                if results.pending { ProgressView().controlSize(.small) }
                Button("Cancel") { dismiss() }.keyboardShortcut(.cancelAction)
            }
            Divider()
            let hits = visible
            ScrollViewReader { reader in
                ScrollView {
                    LazyVStack(alignment: .leading, spacing: 3) {
                        ForEach(hits.indices, id: \.self) { i in
                            let hit = hits[i]
                            Button { open(i) } label: {
                                VStack(alignment: .leading, spacing: 3) {
                                    HStack {
                                        Text(verbatim: hit.name).fontWeight(.medium).lineLimit(1)
                                        Spacer()
                                        Text(hit.kind == "project" ? "Space" : hit.kind.capitalized)
                                            .font(.caption).foregroundStyle(.secondary)
                                    }
                                    if !hit.snippet.isEmpty {
                                        Text(verbatim: hit.snippet).lineLimit(2).foregroundStyle(.secondary)
                                    }
                                }
                                .padding(9).contentShape(Rectangle())
                                .background(i == results.index ? Color.accentColor.opacity(0.18) : .clear,
                                            in: RoundedRectangle(cornerRadius: 6))
                            }
                            .buttonStyle(.plain).id(i)
                            .accessibilityAddTraits(i == results.index ? .isSelected : [])
                        }
                    }
                }
                .onChange(of: results.index) { reader.scrollTo(results.index) }
                .overlay {
                    if let error = results.error { Text(error).foregroundStyle(.red) }
                    else if hits.isEmpty && !results.pending {
                        ContentUnavailableView("No accessible matches", systemImage: "magnifyingglass")
                    }
                }
            }
            Text("↑ ↓ Choose     Return Open     Esc Cancel").font(.caption).foregroundStyle(.secondary)
        }
        .padding(18).frame(width: 580, height: 420)
        .onAppear { focused = true }
        .task(id: text) {
            await results.update(text, api: store.api)
            if let last = visible.indices.last, results.index > last { results.index = last }
        }
        .onDisappear { results.cancel() }
    }
}

struct PrivateCreation: View {
    @Binding var isolated: Bool
    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            Toggle("Create privately", isOn: $isolated)
            Text("Skip ordinary inherited access for this item and its children. Ancestor Admins still have access.")
                .font(.caption).foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true)
        }
    }
}

struct NewSessionSheet: View {
    let store: WorkspaceStore
    let parent: Place
    @Environment(\.dismiss) private var dismiss
    @State private var name = ""
    @State private var isolated = false
    @FocusState private var focused: Bool

    var body: some View {
        VStack(alignment: .leading, spacing: 14) {
            Text("New session").font(.title2.bold())
            Text("In " + parent.name).foregroundStyle(.secondary)
            TextField("Session name", text: $name).focused($focused)
            if parent.canShare { PrivateCreation(isolated: $isolated) }
            HStack {
                Spacer()
                Button("Cancel") { dismiss() }.keyboardShortcut(.cancelAction)
                Button("Create") {
                    dismiss()
                    Task { await store.create(name: name, in: parent.id, isolated: isolated) }
                }
                .keyboardShortcut(.defaultAction)
                .disabled(store.snapshot?.place(parent.id)?.canWrite != true ||
                    name.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || name.utf8.count > 160)
            }
        }.frame(width: 400).padding(20).onAppear { focused = true }
    }
}

struct AwaitingApproval: View {
    let store: WorkspaceStore
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            HStack {
                Text("Awaiting approval").font(.title2.bold())
                Spacer()
                Button("Done") { dismiss() }.keyboardShortcut(.cancelAction)
            }
            Text("Select a session to review a waiting tool or the oldest pending request.")
                .foregroundStyle(Reading.secondary).fixedSize(horizontal: false, vertical: true)
            let pending = store.snapshot?.awaitingReview ?? []
            List(pending) { item in
                Button {
                    dismiss()
                    store.openRequest(item)
                } label: {
                    HStack {
                        Label(store.snapshot?.path(to: item) ?? item.name, systemImage: "bubble.left")
                        Spacer()
                        if item.needsToolReview {
                            Label("Tool approval", systemImage: "hammer.fill").foregroundStyle(Reading.attention)
                        }
                        if item.pending > 0 {
                            Text(item.pending.formatted() + (item.pending == 1 ? " request" : " requests"))
                                .foregroundStyle(Reading.secondary)
                        }
                        Image(systemName: "chevron.right")
                    }.contentShape(Rectangle()).padding(.vertical, 6)
                }.buttonStyle(.plain)
            }
            .overlay {
                if pending.isEmpty { ContentUnavailableView("No outstanding requests", systemImage: "checkmark.circle") }
            }
        }.padding(16).frame(width: 550, height: 420)
    }
}

struct UnsentRequests: View {
    let store: WorkspaceStore
    @State private var selected: UInt64?
    var body: some View {
        HStack {
            Label("Your access changed. Unsent requests stay on this Mac until you sign out.", systemImage: "lock")
            Spacer()
            Menu("Unsent requests") {
                ForEach(store.unsentRequests.keys.sorted(), id: \.self) { id in
                    if let text = store.unsentRequests[id] {
                        Menu(String(text.prefix(44))) {
                            Button("Copy text") {
                                NSPasteboard.general.clearContents()
                                NSPasteboard.general.setString(text, forType: .string)
                            }
                            Button("Discard…", role: .destructive) { selected = id }
                        }
                    }
                }
            }.fixedSize()
        }
        .alert("Discard this request?", isPresented: Binding(get: { selected != nil }, set: { if !$0 { selected = nil } }),
               presenting: selected) { id in
            Button("Cancel", role: .cancel) {}
            Button("Discard", role: .destructive) { store.discardRequest(id) }
        }
        .padding(10)
    }
}
