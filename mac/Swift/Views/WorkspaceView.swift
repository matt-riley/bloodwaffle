import SwiftUI

struct WorkspaceView: View {
    @Bindable var store: WorkspaceStore
    @State private var searchFocus = WorkspaceFocus()

    var body: some View {
        VStack(spacing: 0) {
            if let warning = store.offline ?? store.snapshot?.storageWarning {
                HStack {
                    Label(warning, systemImage: "exclamationmark.triangle")
                    Spacer()
                    if store.canSkipRestore { Button("Skip Restore") { store.skipRestore() } }
                    if !store.expired { Button("Retry") { store.refresh() } }
                }.padding(10).foregroundStyle(Reading.attention).background(Reading.attentionBg)
            }
            if store.fileEditor == nil { RestoreNotice(store: store) }
            if !store.unsentRequests.isEmpty { UnsentRequests(store: store) }
            if let state = store.snapshot {
                HSplitView {
                    if store.sidebarVisible {
                        Sidebar(store: store, rows: state.rows, create: { WorkspaceCommand.newSession.perform(in: store) })
                        .frame(minWidth: 185, idealWidth: 236, maxWidth: 270)
                    }
                    VStack(spacing: 0) {
                        if let detail = store.detail, let place = detail.current {
                            VSplitView {
                                VStack(spacing: 0) {
                                    if store.showFiles && detail.canReview {
                                        ProjectBrowser(store: store, id: detail.selected, folder: detail.folder)
                                            .id(detail.folder.pathBytes)
                                        if let decision = detail.pendingDecision {
                                            ApprovalPrompt(store: store, state: detail, decision: decision).id(decision.id)
                                        }
                                    } else {
                                        Conversation(store: store, state: detail, place: place)
                                            .environment(\.conversationTextSize, store.conversationTextSize)
                                            .foregroundStyle(Reading.text)
                                            .background(Reading.canvas)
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
                    if store.detailsVisible {
                        Inspector(store: store, state: state)
                            .frame(minWidth: 205, idealWidth: 242, maxWidth: 252)
                    }
                }
            } else if store.expired {
                ContentUnavailableView {
                    Label("Signed out", systemImage: "person.crop.circle.badge.exclamationmark")
                } description: {
                    Text("Open another account with a new link. Reopen the app to start a local owner session.")
                } actions: { Button("Open Workspace Link…") { store.showJoin = true } }
            } else if store.offline == nil {
                ProgressView("Opening workspace…").frame(maxWidth: .infinity, maxHeight: .infinity)
            } else { Spacer() }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .onChange(of: store.focusComposer) { store.showFiles = false }
        .onChange(of: store.selection) { store.showFiles = false }
        .onChange(of: store.revealedEvent) { if store.revealedEvent != nil { store.showFiles = false } }
        .onChange(of: store.showSearch) {
            if store.showSearch { searchFocus.capture(store.selection, window: store.window) }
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
        .sheet(isPresented: $store.showJoin) { JoinWorkspace(store: store) }
        .sheet(item: $store.shareItem) { item in
            AccessPanelView(store: store, item: item).frame(width: 580, height: 610)
        }
        .sheet(isPresented: $store.showRequests) { AwaitingApproval(store: store) }
        .sheet(item: $store.newSessionParent) { parent in
            NewSessionSheet(store: store, parent: parent)
        }
        .sheet(isPresented: $store.showChanges) {
            if let detail = store.detail, detail.canReview {
                ChangesView(store: store, id: detail.selected, folder: detail.folder).id(detail.folder.pathBytes)
            }
        }
        .modifier(ProjectNavigationSheet(store: store, id: store.selection, folder: store.detail?.folder ?? "",
                                         open: { store.fileEditor = EditorTabs($0) }, mode: $store.projectSearch))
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
                    field("Signed in as", state.name, "person.circle")
                    field("Server", store.api.origin, "network")
                    Button("Open Workspace Link…") { store.showJoin = true }.buttonStyle(.link)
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
                                field("Token usage", usage.summary, "chart.bar")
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
            }.padding(10).foregroundStyle(Reading.text).background(Reading.subtle)
        }
        if let message = store.messages?.warning ?? store.restoreNotice {
            HStack {
                Label(message, systemImage: "info.circle")
                    .lineLimit(1).truncationMode(.middle).help(message)
                Spacer()
                if store.messages?.warning != nil {
                    Button("Recovery Settings") { store.settingsPage = .recovery }
                } else { Button("Dismiss") { store.restoreNotice = nil } }
            }.padding(10).foregroundStyle(Reading.text).background(Reading.subtle)
        }
    }
}

@MainActor private final class WorkspaceFocus {
    private weak var responder: NSResponder?
    private weak var window: NSWindow?
    private var item: UInt64?

    func capture(_ id: UInt64, window: NSWindow?) {
        self.window = window
        responder = window?.firstResponder
        item = id
    }

    func restore(_ id: UInt64) {
        guard id == item, let responder, let window, window.attachedSheet == nil else { return }
        window.makeFirstResponder(responder)
    }
}
