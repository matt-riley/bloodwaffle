import AppKit
import SwiftUI
import WaffleCore

// The desktop app owns NSWindows directly. Keep each toolbar, its command
// targets and its current projection with that window, including when inactive.
@MainActor
final class WorkspaceToolbar: NSObject, NSToolbarDelegate {
    private weak var window: NSWindow?
    private let store: WorkspaceStore
    private let number: Int
    private let toolbar = NSToolbar(identifier: "Workspace")
    private let location: NSHostingView<ToolbarLocation>
    private let more = NSMenuToolbarItem(itemIdentifier: .more)
    private var actions: [WorkspaceCommand: NSToolbarItem] = [:]
    private let commands: [WorkspaceCommand] = [.sidebar, .requests, .changes, .share, .details]
    private let secondary: [WorkspaceCommand] = [
        .search, .files, .quickOpen, .projectSearch, .terminal, .newSession, .newDocument, .checklist, .widget
    ]

    init(window: NSWindow, store: WorkspaceStore, number: Int) {
        self.window = window
        self.store = store
        self.number = number
        location = NSHostingView(rootView: ToolbarLocation(store: store, width: 280))
        location.sizingOptions = [.intrinsicContentSize]
        super.init()
        for command in commands {
            let item = NSToolbarItem(itemIdentifier: identifier(command))
            item.tag = command.rawValue
            item.target = self
            item.action = #selector(invoke(_:))
            item.isBordered = true
            if command == .requests {
                let button = NSButton(title: "", target: self, action: #selector(invoke(_:)))
                button.tag = command.rawValue
                button.imagePosition = .imageLeading
                item.view = button
            }
            item.autovalidates = false
            item.visibilityPriority = command == .share ? .standard : .high
            actions[command] = item
        }
        more.label = "More"
        more.toolTip = "More actions"
        more.image = NSImage(systemSymbolName: "ellipsis", accessibilityDescription: "More actions")
        more.showsIndicator = false
        more.visibilityPriority = .high
        toolbar.delegate = self
        toolbar.displayMode = .iconOnly
        toolbar.allowsUserCustomization = false
        toolbar.allowsExtensionItems = false
        window.toolbarStyle = .unified
        window.titleVisibility = .hidden
        window.toolbar = toolbar
        observe()
        resize()
    }

    private func identifier(_ command: WorkspaceCommand) -> NSToolbarItem.Identifier {
        .init("Workspace." + String(describing: command))
    }

    private var identifiers: [NSToolbarItem.Identifier] {
        [identifier(.sidebar), .location, .flexibleSpace] + commands.dropFirst().map(identifier) + [.more]
    }

    func toolbarAllowedItemIdentifiers(_ toolbar: NSToolbar) -> [NSToolbarItem.Identifier] { identifiers }
    func toolbarDefaultItemIdentifiers(_ toolbar: NSToolbar) -> [NSToolbarItem.Identifier] { identifiers }

    func toolbar(_ toolbar: NSToolbar, itemForItemIdentifier id: NSToolbarItem.Identifier,
                 willBeInsertedIntoToolbar flag: Bool) -> NSToolbarItem? {
        if id == .location {
            let item = NSToolbarItem(itemIdentifier: id)
            item.label = "Location"
            item.view = location
            item.visibilityPriority = .user
            return item
        }
        if id == .more { return more }
        return actions.values.first { $0.itemIdentifier == id }
    }

    // Leave room for traffic lights, the native buttons and their spacing.
    // The full path remains available from the title even at minimum width.
    func resize() {
        guard let window else { return }
        let width = max(230, window.frame.width - 520)
        if location.rootView.width != width {
            location.rootView = ToolbarLocation(store: store, width: width)
            location.invalidateIntrinsicContentSize()
            location.frame.size.width = width
            update()
        }
    }

    private func observe() {
        withObservationTracking {
            update()
        } onChange: { [weak self] in
            Task { @MainActor in self?.observe() }
        }
    }

    private func update() {
        let path = WorkspaceLocation(store.offline == nil ? store.detail : nil)
        let title = "\(path.description) · Window \(number) · Bloodwaffle"
        if window?.title != title { window?.title = title }
        let edited = store.hasUnsavedWork
        if window?.isDocumentEdited != edited { window?.isDocumentEdited = edited }
        let count = store.needsYouCount
        let available: [WorkspaceCommand: Bool] = [
            .sidebar: true, .requests: !store.sidebarVisible && count > 0,
            .changes: store.detail?.canReview == true, .share: store.detail?.current?.canShare == true,
            .details: true
        ]
        for command in commands {
            guard let item = actions[command] else { continue }
            let label = command == .requests ? "Needs you (\(count))" : command.label(in: store)
            let enabled = command.enabled(in: store)
            if item.label != label {
                item.label = label
                item.toolTip = command.shortcutHint.isEmpty ? label : "\(label) (\(command.shortcutHint))"
                let symbol: String
                switch command {
                case .sidebar: symbol = "sidebar.left"
                case .details: symbol = "sidebar.right"
                case .changes: symbol = "arrow.triangle.branch"
                case .share: symbol = "person.badge.plus"
                case .requests: symbol = "tray"
                default: continue
                }
                item.image = NSImage(systemSymbolName: symbol, accessibilityDescription: label)
                if let button = item.view as? NSButton {
                    button.image = item.image
                    button.title = count.formatted()
                    button.setAccessibilityLabel(label)
                    button.toolTip = label
                    let menuItem = NSMenuItem(title: label, action: #selector(invoke(_:)), keyEquivalent: "")
                    menuItem.target = self
                    menuItem.tag = command.rawValue
                    item.menuFormRepresentation = menuItem
                }
            }
            item.isEnabled = enabled
            item.menuFormRepresentation?.isEnabled = enabled
            // A toolbar identifier is shared between windows. Hide individual
            // items in this instance rather than editing the shared layout.
            item.isHidden = available[command] != true
        }
        let menu = NSMenu()
        menu.autoenablesItems = false
        for command in secondary {
            let item = menu.addItem(withTitle: command.label(in: store), action: #selector(invoke(_:)), keyEquivalent: "")
            item.tag = command.rawValue
            item.target = self
            item.isEnabled = command.enabled(in: store)
            item.toolTip = command.shortcutHint.isEmpty ? nil : command.shortcutHint
        }
        more.menu = menu
        more.isEnabled = menu.items.contains(where: \.isEnabled)
    }

    @objc private func invoke(_ sender: AnyObject) {
        guard window?.attachedSheet == nil, NSApp.modalWindow == nil,
              let command = WorkspaceCommand(rawValue: sender.tag) else { return }
        command.perform(in: store)
    }
}

private extension NSToolbarItem.Identifier {
    static let location = Self("Workspace.location")
    static let more = Self("Workspace.more")
}

private struct ToolbarLocation: View {
    let store: WorkspaceStore
    let width: CGFloat
    @State private var showingPath = false

    var body: some View {
        let location = WorkspaceLocation(store.detail)
        Button { showingPath = true } label: {
            VStack(alignment: .leading, spacing: 1) {
                Text(verbatim: location.title).font(.headline).lineLimit(1)
                    .truncationMode(.middle).fixtureTarget("sessionTitle")
                if !location.activity.isEmpty || location.parent != nil {
                    HStack(spacing: 8) {
                        if let parent = location.parent {
                            Text(verbatim: parent).font(.caption)
                                .foregroundStyle(Color(nsColor: .secondaryLabelColor))
                                .lineLimit(1).truncationMode(.middle)
                        }
                        if !location.activity.isEmpty {
                            ActivityMarks(labels: location.activity, foreground: Color(nsColor: .labelColor),
                                          restored: store.restoredSnapshot)
                                .fixtureTarget("sessionActivity")
                                .layoutPriority(1)
                                .onChange(of: location.activity) { _, labels in
                                    AccessibilityNotification.Announcement(
                                        labels.map(\.rawValue).joined(separator: ", ")
                                    ).post()
                                }
                                .id(store.selection)
                        }
                    }
                }
            }
            .frame(width: width, alignment: .leading)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .foregroundStyle(Color(nsColor: .labelColor))
        .accessibilityLabel(location.description)
        .accessibilityValue(location.activity.map(\.rawValue).joined(separator: ", "))
        .accessibilityHint("Show location")
        .help(location.description)
        .popover(isPresented: $showingPath) {
            ScrollView {
                VStack(alignment: .leading, spacing: 10) {
                    if !store.api.localOwner {
                        Text(verbatim: store.api.origin).foregroundStyle(.secondary)
                    }
                    ForEach(location.path) { row in
                        Button {
                            showingPath = false
                            guard store.canNavigate, store.detail?.place(row.id)?.active == true else { return }
                            store.select(row.id)
                        } label: {
                            Label {
                                Text(verbatim: row.name).fixedSize(horizontal: false, vertical: true)
                            } icon: { Image(systemName: row.icon) }
                        }
                        .buttonStyle(.link)
                        .disabled(row.id == store.selection || !store.canNavigate)
                    }
                }.frame(maxWidth: .infinity, alignment: .leading).padding(16)
            }.frame(width: 350).frame(maxHeight: 360)
        }
        .onChange(of: store.navigation) { showingPath = false }
        .onChange(of: store.snapshot?.who) { showingPath = false }
    }
}
