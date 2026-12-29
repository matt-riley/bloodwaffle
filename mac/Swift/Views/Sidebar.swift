import SwiftUI

struct Sidebar: View {
    let store: WorkspaceStore
    let rows: [Place]
    let create: () -> Void
    @State private var query = ""
    @State private var organizing: OrganizeItem?
    @State private var archive = false
    @State private var folded: Set<UInt64> = []

    private struct Node: Identifiable {
        let place: Place
        let depth: Int
        let branch: Bool
        var id: UInt64 { place.id }
    }

    private var tree: [Node] {
        let items = rows.filter(\.active)
        if !query.isEmpty {
            return items.filter { $0.name.localizedCaseInsensitiveContains(query) }
                .map { Node(place: $0, depth: 0, branch: false) }
        }
        let children = Dictionary(grouping: items, by: \.parent)
        func visit(_ parent: UInt64, depth: Int) -> [Node] {
            let sorted = (children[parent] ?? []).sorted { lhs, rhs in
                if lhs.isSpace != rhs.isSpace { return lhs.isSpace }
                if lhs.pinned != rhs.pinned { return lhs.pinned }
                return lhs.updated > rhs.updated
            }
            return sorted.flatMap { place -> [Node] in
                let node = Node(place: place, depth: depth, branch: children[place.id] != nil)
                if !node.branch || folded.contains(place.id) { return [node] }
                return [node] + visit(place.id, depth: depth + 1)
            }
        }
        return visit(0, depth: 0)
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

    var body: some View {
        VStack(spacing: 0) {
            HStack {
                Image(nsImage: NSApp.applicationIconImage).resizable().frame(width: 27, height: 27)
                Text("Bloodwaffle").font(.headline)
                Spacer()
                Button(action: create) { Image(systemName: "square.and.pencil") }
                    .buttonStyle(.borderless).keyboardShortcut("n", modifiers: [.shift, .command])
                    .disabled(store.detail?.space?.canWrite != true || store.busy || store.offline != nil)
                    .help("New session (⇧⌘N)").accessibilityLabel("New session")
            }.padding(.horizontal, 12).frame(height: 48)
            HStack(spacing: 8) {
                Button { store.showSearch = true } label: { Label("Search", systemImage: "magnifyingglass") }
                    .help("Search workspace (⌘K)").disabled(!store.canNavigate)
                Spacer()
                if let current = store.detail?.current {
                    Menu { actions(current) } label: { Image(systemName: "ellipsis.circle") }
                        .menuStyle(.borderlessButton).menuIndicator(.hidden).fixedSize()
                        .accessibilityLabel("Actions for \(current.name)").help("Item actions")
                        .keyboardShortcut(".", modifiers: [.command, .shift])
                }
                Button { archive = true } label: { Image(systemName: "archivebox") }
                    .help("Archive").accessibilityLabel("Archive")
            }.buttonStyle(.borderless).padding(.horizontal, 12).padding(.bottom, 10)
            if let state = store.snapshot, state.work {
                let pending = state.awaitingReview.reduce(0) { $0 + $1.pending }
                let tools = state.awaitingReview.filter(\.needsToolReview).count
                Button {
                    store.showRequests = true
                } label: {
                    HStack {
                        Label("Awaiting approval", systemImage: "tray")
                        Spacer()
                        if tools > 0 {
                            Label(tools.formatted(), systemImage: "hammer.fill").foregroundStyle(.orange)
                                .accessibilityLabel("\(tools) tool approvals")
                        }
                        if pending > 0 {
                            Text(pending.formatted()).bold().foregroundStyle(.orange)
                                .accessibilityLabel("\(pending) requests")
                        }
                    }.frame(maxWidth: .infinity)
                }
                .buttonStyle(.borderless).padding(.horizontal, 12).padding(.bottom, 9)
                .disabled(!store.canNavigate)
            }
            TextField("Filter by name", text: $query).textFieldStyle(.roundedBorder)
                .padding(.horizontal, 12).padding(.bottom, 8)
            List(selection: Binding<UInt64?>(get: { store.selection }, set: { id in
                if let id { store.select(id) }
            })) {
                ForEach(tree) { node in
                    let place = node.place
                    HStack(spacing: 6) {
                        if node.branch {
                            Button {
                                if !folded.insert(place.id).inserted { folded.remove(place.id) }
                            } label: {
                                Image(systemName: folded.contains(place.id) ? "chevron.right" : "chevron.down")
                                    .font(.caption.bold()).frame(width: 12, height: 22)
                            }.buttonStyle(.plain).accessibilityLabel("Toggle \(place.name)")
                        }
                        Image(systemName: place.icon).foregroundStyle(.secondary)
                        Text(place.name).lineLimit(1).fontWeight(place.isSpace ? .semibold : .regular)
                        Spacer(minLength: 0)
                        if place.pending > 0 && place.canWrite && store.snapshot?.work == true {
                            Image(systemName: "hand.raised.fill").foregroundStyle(.orange)
                                .help("\(place.pending) pending requests")
                        }
                        if place.needsToolReview && store.snapshot?.work == true {
                            Image(systemName: "hammer.fill").foregroundStyle(.orange)
                                .help("Tool approval needed").accessibilityLabel("Tool approval needed")
                        } else if place.running { ProgressView().controlSize(.mini) }
                        else if place.pinned { Image(systemName: "pin.fill").font(.caption2) }
                    }
                    .padding(.leading, CGFloat(min(node.depth, 5)) * 11 + (node.branch ? 0 : 18))
                    .frame(minHeight: 27).contentShape(Rectangle()).help(place.name).tag(place.id)
                    .contextMenu { actions(place) }
                }
            }
            .listStyle(.sidebar)
            .overlay { if tree.isEmpty && !query.isEmpty { Text("No matches").foregroundStyle(.secondary) } }
            .onChange(of: store.detail?.selected) {
                if let selected = store.detail?.selected, !tree.contains(where: { $0.id == selected }) {
                    query = ""
                    var parent = store.snapshot?.place(selected)?.parent ?? 0
                    var seen = Set<UInt64>()
                    while parent != 0, seen.insert(parent).inserted {
                        folded.remove(parent)
                        parent = store.snapshot?.place(parent)?.parent ?? 0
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
