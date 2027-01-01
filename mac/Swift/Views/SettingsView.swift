import SwiftUI
import WaffleCore

extension EnvironmentValues {
    @Entry var settingsNavigation: SettingsNavigation?
}

extension WorkspaceStore {
    func openSettings(_ requested: SettingsPage? = nil) {
        guard let state = snapshot, !closed, !expired, !reviewingClose else { return }
        let pages = SettingsView.sections(owner: state.who == 1, local: api.localOwner)
        let page = requested ?? lastSettingsPage ?? (state.who == 1 ? .providers : .account)
        guard pages.contains(page) || (page == .add && state.who == 1) else { return }
        if let settings, let window = settings.window {
            if window.isMiniaturized { window.deminiaturize(nil) }
            window.makeKeyAndOrderFront(nil)
            if let requested {
                let scoped = requested == .defaults || requested == .tools || requested == .runLimits
                settings.select(requested, from: scoped ? selection : nil)
            }
            return
        }
        let navigation = SettingsNavigation(store: self, initial: page)
        let window = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 760, height: 560),
                              styleMask: [.titled, .closable, .miniaturizable, .resizable],
                              backing: .buffered, defer: false)
        window.isReleasedWhenClosed = false
        window.isRestorable = false
        window.title = "Settings — " + state.name + " · " + api.origin
        window.delegate = navigation
        navigation.window = window
        settings = navigation
        window.contentView = NSHostingView(rootView: SettingsView(store: self, navigation: navigation))
        window.contentMinSize = NSSize(width: 520, height: 400)
        window.center()
        if BundleInteraction.enabled {
            window.alphaValue = 0
            window.ignoresMouseEvents = true
        }
        window.makeKeyAndOrderFront(nil)
    }
}

struct SettingsView: View {
    let store: WorkspaceStore
    let navigation: SettingsNavigation

    static func sections(owner: Bool, local: Bool) -> [SettingsPage] {
        guard owner else { return [.account] }
        return [.account, .people, .providers, .defaults, .tools, .runLimits] + (local ? [.recovery] : [])
    }

    private var page: SettingsPage { navigation.page }
    private var section: SettingsPage { page == .add ? .providers : page }
    private var scopes: [Place] {
        Snapshot.writableScopes(store.snapshot?.rows ?? [], from: navigation.anchor)
    }
    private var scoped: Bool { page == .defaults || page == .tools || page == .runLimits }
    private var selection: Binding<SettingsPage> {
        Binding(get: { section }, set: { navigation.select($0) })
    }

    var body: some View {
        GeometryReader { geometry in
            if let state = store.snapshot, state.who == navigation.account, !store.closed, !store.expired {
                let sections = Self.sections(owner: state.who == 1, local: store.api.localOwner)
                let compact = geometry.size.width < 700
                VStack(spacing: 0) {
                    HStack {
                        Text("Settings").font(.title2.bold())
                        Spacer()
                        Label(state.name + " · " + store.api.origin, systemImage: "person.crop.circle")
                            .lineLimit(1).truncationMode(.middle).textSelection(.enabled)
                    }.padding(.horizontal, 20).padding(.vertical, 12)
                    Divider()
                    HStack(spacing: 0) {
                        if !compact && sections.count > 1 {
                            List(selection: Binding<SettingsPage?>(get: { section }, set: {
                                if let page = $0 { navigation.select(page) }
                            })) {
                                Section("Personal") { row(.account) }
                                Section("Workspace") {
                                    ForEach(sections.dropFirst()) { row($0) }
                                }
                            }
                            .listStyle(.sidebar).frame(width: 200)
                            .disabled(navigation.blocked || store.busy)
                            Divider()
                        }
                        VStack(spacing: 0) {
                            if compact && sections.count > 1 {
                                Picker("Section", selection: selection) {
                                    ForEach(sections) { Text($0.rawValue).tag($0) }
                                }
                                .disabled(navigation.blocked || store.busy)
                                .padding(.horizontal, 20).padding(.top, 12)
                            }
                            HStack {
                                Text(page.rawValue).font(.title3.bold()).accessibilityAddTraits(.isHeader)
                                    .fixtureTarget("settings-" + page.rawValue)
                                Spacer()
                                if scoped {
                                    Picker("Applies to", selection: Binding(
                                        get: { navigation.scope }, set: { navigation.select(page, scope: $0) })) {
                                        ForEach(scopes) { place in
                                            Label(state.path(to: place), systemImage: place.icon).tag(place.id)
                                        }
                                    }
                                    .frame(maxWidth: 320)
                                    .disabled(navigation.blocked || store.busy)
                                }
                            }.padding(.horizontal, 20).padding(.top, 14)
                            if store.offline != nil {
                                Label("Offline. Reconnect to save your changes.", systemImage: "wifi.slash")
                                    .padding(.top, 8)
                            }
                            form
                                .id("\(page.rawValue)-\(navigation.scope)")
                                .environment(\.settingsNavigation, navigation)
                                .disabled(store.reviewingClose)
                        }
                    }
                    Divider()
                    HStack {
                        if navigation.working || store.busy { ProgressView().controlSize(.small) }
                        else if navigation.dirty { Label("Unsaved changes", systemImage: "pencil") }
                        Spacer()
                        Button("Done") { navigation.requestClose() }
                            .keyboardShortcut(.cancelAction).disabled(navigation.blocked || store.busy)
                            .fixtureTarget("settingsDone")
                    }.padding(.horizontal, 20).padding(.vertical, 12)
                }
                .onChange(of: state.name) {
                    navigation.window?.title = "Settings — " + state.name + " · " + store.api.origin
                }
            } else {
                ContentUnavailableView("Settings unavailable", systemImage: "lock",
                    description: Text("Return to the workspace and reopen Settings when access is restored."))
            }
        }
        .frame(minWidth: 520, minHeight: 400)
    }

    private func row(_ page: SettingsPage) -> some View {
        Label(page.rawValue, systemImage: page.symbol).tag(page)
    }

    @ViewBuilder private var form: some View {
        switch page {
        case .account: AccountView(store: store)
        case .people: AccessPanelView(store: store)
        case .recovery: ConversationSettings(store: store)
        case .providers: ProviderList(store: store, add: { navigation.select(.add) })
        case .add:
            ProviderForm(store: store) { navigation.select(.providers) }
        case .defaults, .tools, .runLimits:
            if let place = scopes.first(where: { $0.id == navigation.scope }) {
                AgentEditor(store: store, place: place, page: page)
            } else {
                ContentUnavailableView("Settings unavailable", systemImage: "lock",
                    description: Text("Access to this item changed. Choose another scope."))
                    .onAppear { navigation.clearUnavailableScope() }
            }
        }
    }
}

private extension SettingsPage {
    var symbol: String {
        switch self {
        case .account: "person.crop.circle"
        case .people: "person.2"
        case .providers, .add: "cpu"
        case .defaults: "gearshape"
        case .tools: "hammer"
        case .runLimits: "timer"
        case .recovery: "doc.text"
        }
    }
}

private struct ConversationSettings: View {
    let store: WorkspaceStore
    @State private var clearing = false

    var body: some View {
        Form {
            Section("Unsent messages") {
                Toggle("Restore conversation drafts on this Mac", isOn: Binding(
                    get: { store.messages?.enabled == true },
                    set: { enabled in
                        if enabled { store.setConversationRecovery(true) }
                        else { clearing = true }
                    }))
                Text("Off by default. Save unsent text and its audience in owner-only files inside this site’s data directory. Each window and conversation has its own draft. Restored drafts are never sent automatically.")
                Text("Attachments, sign-in links, model choices and approvals are excluded. Sign-out and loss of access clear affected drafts. Project file recovery is separate.")
                    .foregroundStyle(.secondary)
                if let warning = store.messages?.warning {
                    Label(warning, systemImage: "exclamationmark.triangle").foregroundStyle(.orange)
                    if store.messages?.enabled == true {
                        Button("Retry Saving") { store.setConversationRecovery(true) }
                    }
                }
                Button("Disable and Clear Saved Drafts…", role: .destructive) { clearing = true }
                    .disabled(store.messages?.enabled != true && store.messages?.warning == nil)
            }
        }
        .formStyle(.grouped).disabled(store.messages == nil || !store.canConfigure)
        .alert("Clear all saved conversation drafts?", isPresented: $clearing) {
            Button("Cancel", role: .cancel) {}
            Button("Disable and Clear", role: .destructive) { store.setConversationRecovery(false) }
        } message: { Text("Current messages stay in memory while their windows are open.") }
    }
}
