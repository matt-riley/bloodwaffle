import SwiftUI
import WaffleCore

struct OrganizeItem: Identifiable {
    let action: PlaceAction
    let place: Place
    let destination: String
    var id: UInt64 { place.id }

    func allowed(in state: Snapshot) -> Bool {
        guard let current = state.place(id), current.name.utf8.elementsEqual(place.name.utf8),
              current.parent == place.parent else { return false }
        return current.allows(action, in: state) && state.path(to: current) == destination
    }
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
    @State private var selection: TextSelection?

    init(store: WorkspaceStore, request: OrganizeItem) {
        self.store = store
        self.request = request
        _name = State(initialValue: request.action == .rename ? request.place.name : "")
    }

    private var needsName: Bool { request.action == .createSpace || request.action == .rename }
    private var allowed: Bool {
        guard let state = store.snapshot else { return false }
        return request.allowed(in: state)
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 14) {
            Text(request.action.rawValue).font(.title2.bold())
            Label(request.destination, systemImage: request.place.icon).foregroundStyle(.secondary)
                .textSelection(.enabled).lineLimit(4)
            if needsName {
                TextField("Name", text: $name, selection: $selection).focused($focused)
                    .accessibilityLabel(request.action == .rename ? "Rename \(request.place.name)" : "Name")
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
                            Task {
                                do {
                                    let urls = try await store.chooseFiles(panel, inSheet: true) {
                                        $0.who == 1 && store.api.localOwner && request.allowed(in: $0)
                                    }
                                    if let url = urls.first { folder = url.path }
                                } catch { failure = error.localizedDescription }
                            }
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
        .onAppear {
            focused = needsName
            if request.action == .rename { selection = TextSelection(range: name.startIndex..<name.endIndex) }
        }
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
    @State private var selection = SearchSelection<Result.ID>()
    @State private var command: (WorkspaceCommand, String)?
    @State private var drafts: [PromptSuggestion] = []
    @State private var chosen: PromptSuggestion?
    @State private var grants: [UInt64: UInt64] = [:]
    @State private var origin: Origin?
    @Environment(\.dismiss) private var dismiss

    private struct Origin: Equatable {
        let instance: String
        let account: UInt64?
        let navigation: UUID
    }

    private var owner: Origin {
        Origin(instance: store.instance, account: store.snapshot?.who, navigation: store.navigation)
    }

    private var active: Bool {
        origin == owner && store.canNavigate && store.offline == nil
    }

    private enum Result: Identifiable {
        enum ID: Hashable {
            case hit(UInt64, UInt64), command(WorkspaceCommand, String), draft(String)
        }
        case hit(WorkspaceHit, Place), command(WorkspaceCommand, String), draft(PromptSuggestion)

        var id: ID {
            switch self {
            case .hit(let hit, _): .hit(hit.id, hit.event)
            case .command(let action, let label): .command(action, label)
            case .draft(let item): .draft(item.name)
            }
        }
    }

    private var visible: [Result] {
        guard active, let state = store.snapshot else { return [] }
        let places = Dictionary(uniqueKeysWithValues: state.rows.filter(\.active).map { ($0.id, $0) })
        switch SearchInput(text) {
        case .recent:
            return store.recentPlaces.compactMap { id in
                guard let place = places[id] else { return nil }
                let hit = WorkspaceHit(id: id, event: 0, name: place.name, kind: place.kind, snippet: "")
                return .hit(hit, place)
            }
        case .commands(let query):
            let commands: [Result] = WorkspaceCommand.allCases.compactMap { action in
                guard action.enabled(in: store, fromSearch: true) else { return nil }
                let label = action.label(in: store)
                guard query.isEmpty || label.localizedCaseInsensitiveContains(query) else { return nil }
                return .command(action, label)
            }
            // Choosing one drafts a prompt. It never sends.
            return commands + (store.canDraftCommand ? drafts : []).filter {
                query.isEmpty || ("/" + $0.name).localizedCaseInsensitiveContains(query)
            }.map(Result.draft)
        case .places(let query):
            guard query == results.query else { return [] }
            return results.hits.compactMap { hit in
                guard let place = places[hit.id], grants[hit.id] == place.role else { return nil }
                return .hit(hit, place)
            }
        }
    }

    private func open(_ id: Result.ID?) {
        guard active, store.showSearch, let item = visible.first(where: { $0.id == id }) else { return }
        switch item {
        case .hit(let hit, _): store.go(to: hit)
        case .command(let action, let label):
            command = (action, label)
            store.showSearch = false
        case .draft(let item):
            chosen = item
            store.showSearch = false
        }
    }

    private func move(_ step: Int) {
        let items = visible
        let ids = items.map(\.id)
        selection.move(step, in: ids)
        guard let id = selection.current(in: ids), let index = ids.firstIndex(of: id) else { return }
        let title: String
        switch items[index] {
        case .command(_, let label): title = label
        case .draft(let item): title = "/" + item.name + ", " + item.detail
        case .hit(let hit, let place):
            let location = SidebarTree(store.snapshot?.rows ?? []).label(for: place)
            title = [location, hit.snippet].filter { !$0.isEmpty }.joined(separator: ", ")
        }
        AccessibilityNotification.Announcement("\(index + 1) of \(items.count), \(title)").post()
    }

    private func row(_ item: Result, tree: SidebarTree, selected: Bool) -> some View {
        let content: SearchResultRow
        switch item {
        case .command(let action, let label):
            let shortcut = action.shortcutHint
            content = SearchResultRow(icon: "command", title: label, subtitle: "",
                                      shortcut: shortcut, match: SearchInput(text).match, selected: selected)
        case .draft(let item):
            content = SearchResultRow(icon: "text.badge.plus", title: "/" + item.name, subtitle: item.detail,
                                      match: SearchInput(text).match, selected: selected)
        case .hit(let hit, let place):
            let subtitle = tree.subtitle(for: place, flat: true) ?? ""
            let detail = [subtitle, hit.snippet].filter { !$0.isEmpty }.joined(separator: " · ")
            content = SearchResultRow(icon: hit.event == 0 ? place.icon : "text.bubble",
                                      title: place.name, subtitle: detail, match: SearchInput(text).match, selected: selected)
        }
        return Button { open(item.id) } label: { content }
            .buttonStyle(.plain)
            .accessibilityAddTraits(selected ? .isSelected : [])
    }

    var body: some View {
        let items = visible
        let ids = items.map(\.id)
        let current = selection.current(in: ids)
        let tree = SidebarTree(store.snapshot?.rows ?? [])
        let input = SearchInput(text)
        VStack(spacing: 10) {
            HStack {
                NavigationField(text: $text, placeholder: "Search places and messages or type > for commands",
                                move: move, submit: { open(selection.current(in: visible.map(\.id))) },
                                cancel: { dismiss() })
                    .frame(height: 26)
                if results.pending { ProgressView().controlSize(.small) }
                Button("Cancel") { dismiss() }.keyboardShortcut(.cancelAction)
            }
            Divider()
            ScrollViewReader { reader in
                ScrollView {
                    LazyVStack(spacing: 2) {
                        ForEach(items) { item in
                            row(item, tree: tree, selected: item.id == current).id(item.id)
                        }
                    }
                }
                .onChange(of: current) { if let current { reader.scrollTo(current) } }
                .onChange(of: ids, initial: true) {
                    selection.markInitial(in: ids)
                    if let current { reader.scrollTo(current) }
                }
                .overlay {
                    if let error = results.error { Text(error).foregroundStyle(Reading.danger) }
                    else if items.isEmpty && !results.pending {
                        if case .places(let query) = input, active, query == results.query, results.hits.isEmpty {
                            VStack(spacing: 0) {
                                QuietScene(.tray)
                                Text("No accessible matches").font(.headline).accessibilityAddTraits(.isHeader)
                                Text("Try a shorter search.").foregroundStyle(Reading.secondary).padding(.top, 4)
                            }
                        } else {
                            ContentUnavailableView(input == .recent ? "No recent items" : "No accessible matches",
                                                   systemImage: "magnifyingglass")
                        }
                    }
                }
            }
            HStack {
                Text(results.pending ? "Searching…" : input.summary(items.count, returned: results.hits.count))
                Spacer()
                Text("↑ ↓ Choose    Return Open    Esc Cancel")
            }.font(.caption).foregroundStyle(.secondary)
        }
        .padding(18).frame(width: 580, height: 420)
        .onAppear { origin = owner }
        .onChange(of: active) { if !active { dismiss() } }
        // Without this list the remaining commands still work.
        .task { drafts = (try? await store.listedCommands()) ?? [] }
        .task(id: input) {
            selection = SearchSelection()
            if case .places(let query) = input {
                let rows = store.snapshot?.rows ?? []
                grants = Dictionary(uniqueKeysWithValues: rows.filter(\.active).map { ($0.id, $0.role) })
                await results.update(query, api: store.api)
            } else {
                results.cancel()
            }
            try? await Task.sleep(for: .milliseconds(400))
            guard !Task.isCancelled, active, store.showSearch, results.error == nil,
                  input == SearchInput(text) else { return }
            AccessibilityNotification.Announcement(input.summary(visible.count, returned: results.hits.count)).post()
        }
        .onDisappear {
            results.cancel()
            if active, let (action, label) = command, action.label(in: store) == label {
                action.perform(in: store)
            }
            if active, let chosen { Task { await store.draftCommand(chosen) } }
            command = nil
            chosen = nil
        }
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
                Text("Needs you").font(.title2.bold())
                Spacer()
                Button("Done") { dismiss() }.keyboardShortcut(.cancelAction)
            }
            let pending = store.snapshot?.reviewRoutes ?? []
            let tree = SidebarTree(store.snapshot?.rows ?? [])
            List(pending) { route in
                Button {
                    store.openReview(route)
                } label: {
                    HStack {
                        Label(tree.label(for: route.place),
                              systemImage: route.event == nil ? "hand.raised" : "bubble.left")
                        Spacer()
                        Text(route.event == nil ? (route.place.awaitingQuestion == true ? "Question" : "Tool approval") : route.count == 1
                             ? "Run request" : "\(route.count) requests · Oldest first")
                        Image(systemName: "chevron.right")
                    }.contentShape(Rectangle()).padding(.vertical, 6)
                }.buttonStyle(.plain)
            }
            .overlay {
                if pending.isEmpty { ContentUnavailableView("No outstanding decisions", systemImage: "checkmark.circle") }
            }
        }.padding(16).frame(width: 550, height: 420)
    }
}

struct UnsentRequests: View {
    let store: WorkspaceStore
    @State private var selected: UInt64?
    @State private var copy = CopyFeedback()
    var body: some View {
        HStack {
            Label("Your access changed. Unsent requests stay on this Mac until you sign out.", systemImage: "lock")
            Spacer()
            Menu("Unsent requests") {
                ForEach(store.unsentRequests.keys.sorted(), id: \.self) { id in
                    if let text = store.unsentRequests[id] {
                        Menu(String(text.prefix(44))) {
                            Button("Copy text") { copy.write(text) }
                            Button("Discard…", role: .destructive) { selected = id }
                        }
                    }
                }
            }.fixedSize().modifier(CopyNotice(feedback: $copy))
        }
        .alert("Discard this request?", isPresented: Binding(get: { selected != nil }, set: { if !$0 { selected = nil } }),
               presenting: selected) { id in
            Button("Cancel", role: .cancel) {}
            Button("Discard", role: .destructive) { store.discardRequest(id) }
        }
        .padding(10)
    }
}
