import SwiftUI
import WaffleCore

struct Sidebar: View {
    let store: WorkspaceStore
    let rows: [Place]
    let create: () -> Void
    @State private var query = ""
    @State private var organizing: OrganizeItem?
    @State private var renaming: OrganizeItem?
    @State private var proposedName = ""
    @FocusState private var listFocused: Bool
    @AccessibilityFocusState private var focusedRow: UInt64?
    @State private var archive = false
    @State private var filter = SidebarTree.Filter.spaces

    private func disclose(_ id: UInt64, expand: Bool) {
        if expand { store.sidebarFolded.remove(id) }
        else { store.sidebarFolded.insert(id) }
    }

    private func arrow(_ expand: Bool, nodes: [SidebarTree.Node]) -> KeyPress.Result {
        guard renaming == nil, store.canNavigate, let index = nodes.firstIndex(where: { $0.id == store.selection }), filter == .spaces,
              query.isEmpty else { return .ignored }
        let node = nodes[index]
        if node.branch && store.sidebarFolded.contains(node.id) == expand {
            disclose(node.id, expand: expand)
        } else if expand && node.branch && nodes.indices.contains(index + 1) {
            store.select(nodes[index + 1].id)
        } else if !expand && node.place.parent != 0 {
            store.select(node.place.parent)
        }
        return .handled
    }

    @ViewBuilder private func actions(_ place: Place, visible: Bool = true) -> some View {
        if let state = store.snapshot {
            if place.id == store.detail?.selected && place.canCreateDocument {
                NewWidgetMenu(store: store, parent: place)
            }
            if place.canShare {
                Button("Share…") { store.shareItem = place }
                    .disabled(store.busy || store.navigating || store.offline != nil)
            }
            ForEach([PlaceAction.createSpace, .rename, .pin, .unpin, .archive]) { action in
                if place.allows(action, in: state) {
                    Button(action.rawValue + (action == .pin || action == .unpin ? "" : "…"),
                           role: action == .archive ? .destructive : nil) {
                        if action == .pin || action == .unpin {
                            Task {
                                do { try await store.organize(action, item: place) }
                                catch { store.error = error.localizedDescription }
                            }
                        } else {
                            let request = OrganizeItem(action: action, place: place, destination: state.path(to: place))
                            if action == .rename, place.kind == "session", visible {
                                proposedName = place.name
                                renaming = request
                            } else {
                                organizing = request
                            }
                        }
                    }
                    .disabled(store.busy || store.navigating || store.offline != nil)
                }
            }
        }
    }

    private func row(_ node: SidebarTree.Node, tree: SidebarTree) -> some View {
        let place = node.place
        let label = tree.label(for: place)
        let expanded = !store.sidebarFolded.contains(place.id)
        return HStack(spacing: 6) {
            if node.branch {
                Button { disclose(place.id, expand: !expanded) } label: {
                    Image(systemName: expanded ? "chevron.down" : "chevron.right")
                        .font(.caption.bold()).frame(width: 12, height: 22)
                }
                .buttonStyle(.plain)
                .accessibilityLabel(expanded ? "Collapse \(label)" : "Expand \(label)")
                .accessibilityValue(expanded ? "Expanded" : "Collapsed")
            }
            Image(systemName: place.icon)
                .accessibilityLabel(place.isSpace ? "Space" : place.kind.capitalized)
            VStack(alignment: .leading, spacing: 2) {
                Text(verbatim: place.name).lineLimit(1).fontWeight(place.isSpace ? .semibold : .regular)
                if let subtitle = tree.subtitle(for: place, flat: filter != .spaces || !query.isEmpty) {
                    Text(verbatim: subtitle).font(.caption).lineLimit(1).truncationMode(.middle)
                }
                if place.kind == "session", let state = store.snapshot {
                    ActivityMarks(labels: state.activity(for: place), sidebar: true)
                }
            }
            Spacer(minLength: 0)
            if place.pinned { Image(systemName: "pin.fill").font(.caption).accessibilityLabel("Pinned") }
        }
        .padding(.leading, CGFloat(min(node.depth, 5)) * 11 + (node.branch ? 0 : 18))
        .frame(minHeight: 27).contentShape(Rectangle()).help(label)
        .accessibilityElement(children: .contain).accessibilityLabel(label)
        .accessibilityFocused($focusedRow, equals: place.id)
        .contextMenu { actions(place) }
    }

    var body: some View {
        let tree = SidebarTree(rows)
        let nodes = tree.visible(folded: store.sidebarFolded, query: query, filter: filter,
                                 recent: store.recentPlaces)
        let pinned = rows.filter { $0.active && $0.pinned }
        let canEdit = renaming.map { edit in
            nodes.contains { $0.id == edit.id } && store.snapshot.map(edit.allowed) == true
        } ?? true
        VStack(spacing: 0) {
            VStack(alignment: .leading, spacing: 8) {
                Button(action: create) { Label("New session", systemImage: "square.and.pencil") }
                    .disabled(store.detail?.space?.canWrite != true || store.busy || store.offline != nil)
                    .help("New session (⇧⌘N)")
                Button { store.showSearch = true } label: { Label("Search", systemImage: "magnifyingglass") }
                    .help("Search workspace (⌘K)").disabled(!WorkspaceCommand.search.enabled(in: store))
                Button { store.showRequests = true } label: {
                    HStack {
                        Label("Needs you", systemImage: "tray")
                        Spacer()
                        Text(store.needsYouCount.formatted()).monospacedDigit()
                    }
                }
                .disabled(!store.canUseWorkSurface || store.offline != nil || store.needsYouCount == 0)
                .accessibilityValue("\(store.needsYouCount) outstanding decisions")
                Picker("Show", selection: $filter) {
                    Text("Working").tag(SidebarTree.Filter.working)
                    Text("Recent").tag(SidebarTree.Filter.recent)
                    Text("Spaces").tag(SidebarTree.Filter.spaces)
                }.labelsHidden().pickerStyle(.segmented)
                HStack(spacing: 8) {
                    TextField("Filter by name", text: $query).textFieldStyle(.roundedBorder)
                        .accessibilityLabel("Filter sidebar by name")
                    if !pinned.isEmpty {
                        Menu {
                            ForEach(pinned) { item in
                                Button(tree.label(for: item)) {
                                    query = ""
                                    filter = .spaces
                                    store.sidebarFolded.subtract(tree.ancestors(of: item.id))
                                    store.select(item.id)
                                }
                            }
                        } label: { Image(systemName: "pin") }
                        .menuStyle(.borderlessButton).menuIndicator(.hidden).fixedSize()
                        .accessibilityLabel("Pinned items").help("Pinned items")
                    }
                    Menu {
                        if let current = store.detail?.current {
                            actions(current, visible: nodes.contains { $0.id == current.id })
                        }
                        Button("Archive…") { archive = true }
                    } label: { Image(systemName: "ellipsis.circle") }
                    .menuStyle(.borderlessButton).menuIndicator(.hidden).fixedSize()
                    .accessibilityLabel("Item actions").help("Item actions")
                    .keyboardShortcut(".", modifiers: [.command, .shift])
                }
            }
            .buttonStyle(.borderless).padding(.horizontal, 12).padding(.vertical, 10)
            ScrollViewReader { reader in
                List(selection: Binding<UInt64?>(get: { store.selection }, set: { id in
                    if let id, id != renaming?.id, store.canNavigate { store.select(id) }
                })) {
                    ForEach(nodes) { node in
                        Group {
                            if let edit = renaming, edit.id == node.id, canEdit {
                                SessionRename(store: store, request: edit, name: $proposedName) {
                                    guard renaming?.id == edit.id else { return }
                                    renaming = nil
                                    proposedName = ""
                                    listFocused = true
                                    focusedRow = edit.id
                                }
                            } else {
                                row(node, tree: tree)
                            }
                        }
                        .id(node.id).tag(node.id)
                    }
                }
                .listStyle(.sidebar)
                .focused($listFocused)
                .onChange(of: renaming?.id) {
                    if let id = renaming?.id { reader.scrollTo(id) }
                }
                .onChange(of: canEdit) {
                    if !canEdit {
                        renaming = nil
                        proposedName = ""
                        store.error = "This item or your access changed. Reopen Rename to review it."
                    }
                }
                .onKeyPress(.leftArrow) { arrow(false, nodes: nodes) }
                .onKeyPress(.rightArrow) { arrow(true, nodes: nodes) }
                .overlay {
                    if nodes.isEmpty {
                        Text(query.isEmpty ? "No items" : "No matches").foregroundStyle(.secondary)
                    }
                }
                .onChange(of: store.detail?.selected, initial: true) {
                    guard let selected = store.detail?.selected else { return }
                    if !nodes.contains(where: { $0.id == selected }) {
                        query = ""
                        filter = .spaces
                        store.sidebarFolded.subtract(tree.ancestors(of: selected))
                    }
                    Task { @MainActor in
                        await Task.yield()
                        if store.detail?.selected == selected { reader.scrollTo(selected) }
                    }
                }
            }
            Divider()
            HStack {
                Button {
                    store.openSettings(.account)
                } label: {
                    Label(store.snapshot?.name ?? "Account", systemImage: "person.circle")
                        .lineLimit(1).truncationMode(.middle)
                }.help("Account and devices")
                Spacer()
                Button { store.showJoin = true } label: { Image(systemName: "link.badge.plus") }
                    .help("Open workspace link (⌘O)").accessibilityLabel("Open workspace link")
            }.buttonStyle(.borderless).padding(12)
        }
        .sheet(item: $organizing) { OrganizePanel(store: store, request: $0) }
        .sheet(isPresented: $archive) { ArchivePanel(store: store) }
    }
}

private struct SessionRename: View {
    let store: WorkspaceStore
    let request: OrganizeItem
    @Binding var name: String
    let finish: @MainActor () -> Void
    @State private var failure: String?
    @State private var saving = false

    private func save() {
        guard !saving, store.snapshot.map(request.allowed) == true else { return }
        let trimmed = name.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty, trimmed.utf8.count <= 160,
              !trimmed.utf8.contains(where: { $0 < 32 || $0 == 127 }) else {
            failure = "Enter a single line of 1–160 bytes."
            return
        }
        if trimmed.utf8.elementsEqual(request.place.name.utf8) { return finish() }
        saving = true
        Task {
            defer { saving = false }
            do {
                try await store.organize(.rename, item: request.place, name: trimmed)
                finish()
            } catch {
                failure = error.localizedDescription
            }
        }
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 5) {
            SessionNameField(label: "Rename \(request.place.name)", name: Binding(get: { name }, set: {
                name = $0
                failure = nil
            }), submit: { save() }, cancel: finish)
                .frame(maxWidth: .infinity)
            if let failure {
                Text(failure).font(.callout).fixedSize(horizontal: false, vertical: true)
                    .fixtureTarget("renameError")
                    .onAppear { AccessibilityNotification.Announcement(failure).post() }
            }
            HStack {
                Spacer(minLength: 0)
                Button("Cancel") { finish() }
                Button("Save") { save() }.disabled(store.busy || store.offline != nil)
            }
            .buttonStyle(.bordered)
        }
        .padding(.vertical, 4)
        .disabled(saving)
    }
}

// Keep Return and Escape in the field editor. The input method gets to
// finish a composition before either key can act on the session.
private struct SessionNameField: NSViewRepresentable {
    let label: String
    @Binding var name: String
    let submit: @MainActor () -> Void
    let cancel: @MainActor () -> Void
    @Environment(\.isEnabled) private var enabled

    func makeCoordinator() -> Coordinator { Coordinator(self) }

    func makeNSView(context: Context) -> NSTextField {
        let field = NSTextField(string: name)
        field.bezelStyle = .roundedBezel
        field.usesSingleLineMode = true
        field.cell?.isScrollable = true
        field.setContentCompressionResistancePriority(.defaultLow, for: .horizontal)
        field.setAccessibilityLabel(label)
        field.delegate = context.coordinator
        DispatchQueue.main.async { field.window?.makeFirstResponder(field) }
        return field
    }

    func updateNSView(_ field: NSTextField, context: Context) {
        context.coordinator.parent = self
        field.isEnabled = enabled
        if field.currentEditor() == nil && !field.stringValue.utf8.elementsEqual(name.utf8) { field.stringValue = name }
    }

    @MainActor final class Coordinator: NSObject, NSTextFieldDelegate {
        var parent: SessionNameField
        init(_ parent: SessionNameField) { self.parent = parent }

        func controlTextDidChange(_ note: Notification) {
            guard let field = note.object as? NSTextField,
                  (field.currentEditor() as? NSTextView)?.hasMarkedText() != true else { return }
            parent.name = field.stringValue
        }

        func control(_ control: NSControl, textView: NSTextView, doCommandBy selector: Selector) -> Bool {
            if textView.hasMarkedText() {
                guard selector == #selector(NSResponder.insertNewline(_:)) else { return false }
                textView.unmarkText()
                parent.name = textView.string
                return true
            }
            switch selector {
            case #selector(NSResponder.insertNewline(_:)): parent.submit()
            case #selector(NSResponder.cancelOperation(_:)): parent.cancel()
            default: return false
            }
            return true
        }
    }
}
