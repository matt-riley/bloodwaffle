import SwiftUI
import WaffleCore

struct Sidebar: View {
    let store: WorkspaceStore
    let rows: [Place]
    let create: () -> Void
    @State private var query = ""
    @State private var organizing: OrganizeItem?
    @State private var archive = false
    @State private var filter = SidebarTree.Filter.spaces

    private func disclose(_ id: UInt64, expand: Bool) {
        if expand { store.sidebarFolded.remove(id) }
        else { store.sidebarFolded.insert(id) }
    }

    private func arrow(_ expand: Bool, nodes: [SidebarTree.Node]) -> KeyPress.Result {
        guard store.canNavigate, let index = nodes.firstIndex(where: { $0.id == store.selection }), filter == .spaces,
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

    @ViewBuilder private func actions(_ place: Place) -> some View {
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
                            organizing = OrganizeItem(action: action, place: place, destination: state.path(to: place))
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
        .contextMenu { actions(place) }
    }

    var body: some View {
        let tree = SidebarTree(rows)
        let nodes = tree.visible(folded: store.sidebarFolded, query: query, filter: filter,
                                 recent: store.recentPlaces)
        let pinned = rows.filter { $0.active && $0.pinned }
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
                        if let current = store.detail?.current { actions(current) }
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
                    if let id, store.canNavigate { store.select(id) }
                })) {
                    ForEach(nodes) { node in
                        row(node, tree: tree)
                            .id(node.id).tag(node.id)
                    }
                }
                .listStyle(.sidebar)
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
                    store.settingsPage = .account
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
