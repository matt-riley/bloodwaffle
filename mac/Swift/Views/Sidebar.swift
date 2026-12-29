import SwiftUI

struct Sidebar: View {
    let store: WorkspaceStore
    let rows: [Place]
    let create: () -> Void
    @State private var query = ""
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
                        if place.running { ProgressView().controlSize(.mini) }
                        else if place.pinned { Image(systemName: "pin.fill").font(.caption2) }
                    }
                    .padding(.leading, CGFloat(min(node.depth, 5)) * 11 + (node.branch ? 0 : 18))
                    .frame(minHeight: 27).contentShape(Rectangle()).help(place.name).tag(place.id)
                }
            }
            .listStyle(.sidebar)
            .overlay { if tree.isEmpty && !query.isEmpty { Text("No matches").foregroundStyle(.secondary) } }
            .onChange(of: store.selection) {
                if !tree.contains(where: { $0.id == store.selection }) { query = ""; folded.removeAll() }
            }
        }
    }
}
