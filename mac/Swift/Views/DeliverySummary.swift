import SwiftUI
import WaffleCore

struct DeliveryScope: Hashable {
    let role: UInt64
    let work: Bool
}

struct DeliverySummary: View {
    @Environment(\.conversationTextSize) private var textSize
    @Environment(\.isEnabled) private var enabled
    let store: WorkspaceStore
    let items: [DeliveryItem]
    let reveal: (UInt64) -> Void
    @State private var showing = false
    @State private var inspected = Set<UInt64>()
    @FocusState private var focused: Bool

    private var outstanding: [DeliveryItem] { items.filter { !$0.sent } }

    private var status: String {
        if let uncertain = outstanding.first(where: { $0.warning != nil }) { return uncertain.title }
        if let failed = outstanding.first(where: \.attention) { return failed.title }
        if let first = outstanding.first, outstanding.allSatisfy({ $0.title == first.title }) { return first.title }
        return "Delivery"
    }

    var body: some View {
        Group {
            if !outstanding.isEmpty || showing { summary }
        }
        .onChange(of: items) { previous, current in
            if showing { inspected.formUnion(previous.filter { !$0.sent }.map(\.id)) }
            guard enabled, store.activity.visible else { return }
            let old = Dictionary(uniqueKeysWithValues: previous.map { ($0.id, $0.label) })
            let changes = current.filter { item in
                if let label = old[item.id] { return item.label != label }
                return !item.sent
            }
            if !changes.isEmpty {
                AccessibilityNotification.Announcement(changes.map {
                    $0.label + ($0.warning.map { ". " + $0 } ?? "")
                }.joined(separator: ". ")).post()
            }
        }
        .onChange(of: enabled) { if !enabled { showing = false } }
        .onChange(of: outstanding.isEmpty) { _, empty in
            if empty && focused && !showing { store.focusComposer += 1 }
        }
    }

    private var summary: some View {
        Button {
            inspected = Set(outstanding.map(\.id))
            showing = true
        } label: {
            HStack(spacing: 8) {
                Text("\(status) · \(outstanding.count) in view")
                    .foregroundStyle(outstanding.contains(where: \.attention) ? Reading.attention : Reading.secondary)
                Spacer(minLength: 0)
                Image(systemName: "chevron.right").accessibilityHidden(true)
            }
            .font(textSize.metadata)
            .frame(minHeight: 28).contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .focused($focused)
        .accessibilityValue(showing ? "Expanded" : "Collapsed")
        .accessibilityHint("Show message delivery")
        .readingColumn()
        .fixtureTarget("delivery")
        .popover(isPresented: $showing, arrowEdge: .bottom) {
            DeliveryList(items: items.filter { !$0.sent || inspected.contains($0.id) }) { id in
                showing = false
                reveal(id)
            }
        }
    }
}

private struct DeliveryList: View {
    @Environment(\.conversationTextSize) private var textSize
    @Environment(\.dismiss) private var dismiss
    let items: [DeliveryItem]
    let reveal: (UInt64) -> Void
    @FocusState private var selected: UInt64?
    @FocusState private var closeFocused: Bool

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            HStack {
                Text("Message delivery").font(.headline)
                Spacer()
                Button("Close") { dismiss() }.keyboardShortcut(.cancelAction).focused($closeFocused)
            }
            ScrollView {
                VStack(alignment: .leading, spacing: 12) {
                    Text("Only messages in view are counted. Steering can skip pending tools. Follow-ups wait for a reply with no further tool calls. Both send text only.")
                        .readingProse().foregroundStyle(Reading.secondary)
                    ForEach(items) { item in
                        Divider()
                        Button { reveal(item.id) } label: {
                            VStack(alignment: .leading, spacing: 4) {
                                Text(item.label).font(textSize.label)
                                    .foregroundStyle(item.attention ? Reading.attention : Reading.text)
                                Text(verbatim: item.preview).readingProse().lineLimit(2)
                                if let warning = item.warning {
                                    Text(warning).font(textSize.metadata).foregroundStyle(Reading.attention)
                                }
                            }.frame(maxWidth: .infinity, alignment: .leading).contentShape(Rectangle())
                        }
                        .buttonStyle(.plain)
                        .focused($selected, equals: item.id)
                        .accessibilityHint("Show the original message")
                        .fixtureTarget("delivery-\(item.id)")
                    }
                }.padding(4)
            }
        }
        .padding(12)
        .frame(width: 360, height: 320)
        .background(Reading.canvas)
        .onChange(of: items.map(\.id)) { _, current in
            if let selected, !current.contains(selected) {
                if let first = current.first { self.selected = first }
                else { closeFocused = true }
            }
        }
    }
}
