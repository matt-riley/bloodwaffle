import SwiftUI

struct WorkspaceView: View {
    @Bindable var store: WorkspaceStore
    @State private var inspector = true
    @State private var showingFiles = false
    @State private var creating = false
    @State private var name = ""
    @State private var parent: Place?
    @State private var searchFocus = WorkspaceFocus()

    var body: some View {
        VStack(spacing: 0) {
            if let warning = store.offline ?? (store.snapshot?.failed == true ? "Changes could not be saved to disk." : nil) {
                HStack {
                    Label(warning, systemImage: "exclamationmark.triangle")
                    Spacer()
                    if !store.expired { Button("Retry") { store.refresh() } }
                }.padding(10).background(.orange.opacity(0.14))
            }
            if store.fileEditor == nil { RestoreNotice(store: store) }
            if let state = store.snapshot {
                HSplitView {
                    if store.sidebarVisible {
                        Sidebar(store: store, rows: state.rows, create: {
                            name = ""
                            parent = store.detail?.space
                            creating = parent != nil
                        })
                        .frame(minWidth: 185, idealWidth: 236, maxWidth: 270)
                    }
                    VStack(spacing: 0) {
                        HStack(spacing: 12) {
                            Button { store.sidebarVisible.toggle() } label: { Image(systemName: "sidebar.left") }
                                .accessibilityLabel("Toggle Sidebar").help("Toggle Sidebar (⌃⌘S)")
                            Text(state.rows.first { $0.id == store.selection }?.name ?? "Workspace")
                                .font(.headline).lineLimit(1)
                            Spacer()
                            if store.detail?.current?.running == true {
                                ProgressView().controlSize(.small)
                            }
                            if let place = store.detail?.current, place.canCreateDocument {
                                Button { store.editor = DocumentDraft(id: place.id) } label: {
                                    Image(systemName: "doc.badge.plus")
                                }
                                .accessibilityLabel("New document").help("New document (⇧⌘D)")
                                .keyboardShortcut("d", modifiers: [.command, .shift])
                                .disabled(store.busy || store.offline != nil)
                            }
                            if let detail = store.detail, detail.canReview {
                                ProjectNavigationButtons(store: store, id: detail.selected, folder: detail.folder) {
                                    store.fileEditor = EditorTabs($0)
                                }
                                Button { showingFiles.toggle() } label: {
                                    Image(systemName: showingFiles ? "bubble.left.and.bubble.right" : "folder")
                                }
                                .accessibilityLabel(showingFiles ? "Conversation" : "Files")
                                .help(showingFiles ? "Return to conversation (⇧⌘E)" : "Browse files (⇧⌘E)")
                                .keyboardShortcut("e", modifiers: [.command, .shift])
                                Button {
                                    if store.terminal == nil { store.openTerminal() }
                                    else { store.closeTerminal() }
                                } label: {
                                    Image(systemName: store.terminal == nil ? "terminal" : "terminal.fill")
                                }
                                .accessibilityLabel(store.terminal == nil ? "Terminal" : "Close terminal")
                                .help(store.terminal == nil ? "Open project shell (⌃\u{60})" : "Close shell (⌃\u{60})")
                                .keyboardShortcut("\u{60}", modifiers: .control)
                                .disabled(store.terminal == nil && store.offline != nil)
                                ChangesButton(store: store, id: detail.selected, folder: detail.folder)
                            }
                            if state.who == 1 {
                                Button { store.settingsPage = .providers } label: { Image(systemName: "gearshape") }
                                    .help("Settings (⌘,)").accessibilityLabel("Settings")
                                    .disabled(!store.canConfigure)
                            }
                            Button { store.refresh() } label: { Image(systemName: "arrow.clockwise") }
                                .help("Reload (⌘R)")
                            Button { inspector.toggle() } label: { Image(systemName: "sidebar.right") }
                                .keyboardShortcut("i", modifiers: [.command, .option])
                                .help("Toggle inspector")
                        }
                        .buttonStyle(.borderless).padding(.horizontal, 18).frame(height: 48)
                        Divider()
                        if let detail = store.detail, let place = detail.current {
                            VSplitView {
                                VStack(spacing: 0) {
                                    if showingFiles && detail.canReview {
                                        ProjectBrowser(store: store, id: detail.selected, folder: detail.folder)
                                            .id(detail.folder)
                                        if let decision = detail.pendingDecision {
                                            ApprovalPrompt(store: store, state: detail, decision: decision).id(decision.id)
                                        }
                                    } else {
                                        Conversation(store: store, state: detail, place: place)
                                    }
                                }
                                .frame(minHeight: 240, maxHeight: .infinity)
                                if let terminal = store.terminal {
                                    TerminalPane(store: store, session: terminal)
                                        .id(ObjectIdentifier(terminal))
                                }
                            }.id(place.id)
                        } else if !store.navigating && !state.rows.contains(where: \.active) {
                            ContentUnavailableView("No accessible items", systemImage: "lock",
                                description: Text("Check Archive or ask a workspace Admin for access."))
                                .frame(maxWidth: .infinity, maxHeight: .infinity)
                        } else {
                            ProgressView().frame(maxWidth: .infinity, maxHeight: .infinity)
                        }
                    }
                    .frame(minWidth: 390, maxWidth: .infinity, maxHeight: .infinity)
                    if inspector {
                        Inspector(store: store, state: state)
                            .frame(minWidth: 205, idealWidth: 242, maxWidth: 252)
                    }
                }
            } else if store.offline == nil {
                ProgressView("Opening workspace…").frame(maxWidth: .infinity, maxHeight: .infinity)
            } else { Spacer() }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .onChange(of: store.focusComposer) { showingFiles = false }
        .onChange(of: store.selection) { showingFiles = false }
        .onChange(of: store.revealedEvent) { if store.revealedEvent != nil { showingFiles = false } }
        .onChange(of: store.showSearch) {
            if store.showSearch { searchFocus.capture(store.selection) }
        }
        .sheet(isPresented: $store.showSearch, onDismiss: { searchFocus.restore(store.selection) }) {
            WorkspaceSearchPanel(store: store)
        }
        .disabled(store.restoring || store.reviewingClose)
        .overlay {
            if store.restoring {
                HStack {
                    ProgressView().controlSize(.small)
                    Text("Restoring editor…")
                    Button("Skip") { store.skipRestore() }
                }.padding(16).background(.regularMaterial, in: RoundedRectangle(cornerRadius: 12))
            }
        }
        .sheet(item: $store.fileEditor) { editor in
            ProjectFileEditor(store: store, editor: editor)
        }
        .sheet(item: $store.editor) { draft in
            DocumentEditor(store: store, initial: draft)
        }
        .sheet(item: $store.settingsPage) { initial in
            SettingsView(store: store, initial: initial)
        }
        .alert("New session", isPresented: $creating) {
            TextField("Session name", text: $name)
            Button("Cancel", role: .cancel) {}
            Button("Create") {
                if let space = parent, store.snapshot?.place(space.id)?.canWrite == true {
                    Task { await store.create(name: name, in: space.id) }
                }
            }.disabled(name.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
        } message: {
            Text("In \(parent?.name ?? "workspace")")
        }
        .alert("Bloodwaffle", isPresented: Binding(get: { store.error != nil },
                set: { if !$0 { store.error = nil } })) {
            Button("OK", role: .cancel) {}
        } message: { Text(store.error ?? "") }
    }
}

private struct Inspector: View {
    let store: WorkspaceStore
    let state: Snapshot

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            Text("Details").font(.headline).padding(.horizontal, 16).frame(height: 48)
            Divider()
            ScrollView {
                VStack(alignment: .leading, spacing: 18) {
                    if let detail = store.detail, let item = detail.current {
                        if let space = detail.space {
                            field("Space", space.name, "folder")
                        }
                        if !detail.folder.isEmpty {
                            field("Project folder", detail.folder, "folder.badge.gearshape")
                        }
                        if item.canWrite && detail.work {
                            let model = store.draft?.model ?? detail.model
                            field("Model", detail.effectiveModel(model) ?? "Unavailable", "cpu")
                            if let limits = detail.options(model: model)?.limits {
                                field("Model limits", limits, "gauge.with.dots.needle.67percent")
                            }
                            if let usage = detail.usage, usage.contextWindow > 0 {
                                field("Last request", usage.summary, "chart.bar")
                            }
                            if state.who == 1 {
                                Button("Agent settings…") { store.settingsPage = .defaults }
                                    .buttonStyle(.link).disabled(!store.canConfigure)
                            }
                        }
                        if item.kind == "session" {
                            field("Last activity", Date(timeIntervalSince1970: Double(item.updated) / 1000)
                                .formatted(date: .abbreviated, time: .shortened), "clock")
                        }
                        if !detail.status.isEmpty { field("Status", detail.status, "info.circle") }
                        Divider()
                        Text("Here now").font(.headline)
                        ForEach(detail.people) { peer in
                            Label(peer.name + (peer.id == state.who ? " (you)" : ""), systemImage: "person.crop.circle")
                        }
                    }
                }
                .frame(maxWidth: .infinity, alignment: .leading).padding(16)
            }
            Divider()
            Button { Task { await store.openBrowser() } } label: {
                Label("Open web client", systemImage: "arrow.up.forward.app")
            }
            .buttonStyle(.link).padding(16)
            .disabled(store.busy || store.offline != nil)
            .help("Create a one-use sign-in link and open it in the default browser")
        }
    }

    private func field(_ title: String, _ value: String, _ symbol: String) -> some View {
        VStack(alignment: .leading, spacing: 5) {
            Label(title, systemImage: symbol).font(.subheadline).foregroundStyle(.secondary)
            Text(verbatim: value).textSelection(.enabled).fixedSize(horizontal: false, vertical: true)
        }
    }
}


struct RestoreNotice: View {
    let store: WorkspaceStore

    var body: some View {
        if !store.recoverableFiles.isEmpty {
            HStack {
                Label("Unsaved files are available for this project.", systemImage: "doc.badge.clock")
                Spacer()
                Button("Recover Files") { store.recoverFiles() }
            }.padding(10).background(.secondary.opacity(0.08))
        }
        if let message = store.messages?.warning ?? store.restoreNotice {
            HStack {
                Label(message, systemImage: "info.circle")
                    .lineLimit(1).truncationMode(.middle).help(message)
                Spacer()
                if store.messages?.warning != nil {
                    Button("Recovery Settings") { store.settingsPage = .recovery }
                } else { Button("Dismiss") { store.restoreNotice = nil } }
            }.padding(10).background(.secondary.opacity(0.08))
        }
    }
}

@MainActor private final class WorkspaceFocus {
    private weak var responder: NSResponder?
    private weak var window: NSWindow?
    private var item: UInt64?

    func capture(_ id: UInt64) {
        window = NSApp.keyWindow
        responder = window?.firstResponder
        item = id
    }

    func restore(_ id: UInt64) {
        guard id == item, let responder, let window, window.attachedSheet == nil else { return }
        window.makeFirstResponder(responder)
    }
}
