import SwiftUI
import WaffleCore

struct WorkspaceView: View {
    @Bindable var store: WorkspaceStore
    @State private var searchFocus = WorkspaceFocus()

    var body: some View {
        VStack(spacing: 0) {
            WorkspaceNotices(store: store)
            if store.fileEditor == nil { RestoreNotice(store: store) }
            if !store.unsentRequests.isEmpty { UnsentRequests(store: store) }
            if let state = store.snapshot {
                GeometryReader { proxy in
                    let layout = store.workPlacement(proxy.size.width)
                    HStack(spacing: 0) {
                        if layout.sidebar > 0 {
                            Sidebar(store: store, rows: state.rows, create: { WorkspaceCommand.newSession.perform(in: store) })
                                .frame(width: layout.sidebar)
                                .accessibilityElement(children: .contain)
                                .accessibilityLabel("Sidebar")
                                .fixtureTarget("sidebar")
                            PaneDivider(title: "Sidebar", width: layout.sidebar,
                                        range: WorkspaceGeometry.sidebarRange, direction: 1, preference: $store.geometry.sidebarWidth)
                        }
                        if let draft = store.editor, !draft.isWidget {
                            DocumentEditor(store: store, initial: draft)
                                .environment(\.conversationTextSize, store.conversationTextSize)
                                .frame(maxWidth: .infinity, maxHeight: .infinity)
                                .id(draft.id)
                        } else if let detail = store.detail, let place = detail.current {
                            WorkspaceWork(store: store, state: detail, place: place, layout: layout, workHeight: proxy.size.height)
                                .id(WorkspaceScope(account: state.who, instance: store.instance, selection: place.id))
                        } else if !store.navigating && !state.rows.contains(where: \.active) {
                            ContentUnavailableView("No accessible items", systemImage: "lock",
                                description: Text("Check Archive or ask a workspace Admin for access."))
                                .frame(maxWidth: .infinity, maxHeight: .infinity)
                        } else {
                            OpeningWorkspace(name: state.place(store.selection)?.name).id(store.navigation)
                        }
                        if layout.details > 0 && !store.navigating {
                            PaneDivider(title: "Details", width: layout.details,
                                        range: WorkspaceGeometry.detailsRange, direction: -1, preference: $store.geometry.detailsWidth)
                            Inspector(store: store, state: state)
                                .frame(width: layout.details)
                                .accessibilityElement(children: .contain)
                                .accessibilityLabel("Details")
                                .fixtureTarget("details")
                        }
                    }
                    .frame(maxWidth: .infinity, maxHeight: .infinity)
                    .onChange(of: layout.details > 0) { _, visible in
                        if visible { store.compactDetails = false }
                    }
                    .popover(isPresented: $store.compactDetails, arrowEdge: .top) {
                        if let current = store.detail {
                            Inspector(store: store, state: current)
                                .frame(width: 300, height: 420)
                        }
                    }
                }
            } else if store.expired {
                ContentUnavailableView {
                    Label("Signed out", systemImage: "person.crop.circle.badge.exclamationmark")
                } description: {
                    Text("Open another account with a new link. Reopen the app to start a local owner session.")
                } actions: { Button("Open Workspace Link…") { store.showJoin = true } }
            } else if store.offline == nil {
                OpeningWorkspace(name: nil).id(store.navigation)
            } else { Spacer() }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .onChange(of: store.focusComposer) {
            store.showFiles = false
            store.closePlan()
            if store.showingPane && store.placement.review == 0 { store.switchPane(toReview: false) }
        }
        .onChange(of: store.revealedEvent) {
            if store.revealedEvent != nil {
                store.showFiles = false
                store.closePlan()
                if store.showChanges { store.switchPane(toReview: false) }
            }
        }
        .onChange(of: store.showingPane) { _, showing in
            if !showing { store.reviewSelected = false }
        }
        .onChange(of: store.detailsVisible) { _, showing in
            if showing && !store.compactDetails {
                AccessibilityNotification.Announcement("Details").post()
            } else if !showing {
                store.detailsFocus.restore(store.selection)
            }
        }
        .onChange(of: store.compactDetails) { _, showing in
            if !showing && !store.showingDetails { store.detailsFocus.restore(store.selection) }
        }
        .onChange(of: store.showSearch) {
            if store.showSearch { searchFocus.capture(store.selection, window: store.window) }
        }
        .sheet(isPresented: $store.showSearch, onDismiss: { searchFocus.restore(store.selection) }) {
            WorkspaceSearchPanel(store: store)
                .environment(\.fixtureHighlight, BundleInteraction.layoutHighlight)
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
        .sheet(item: Binding(get: { store.editor?.isWidget == true ? store.editor : nil },
                             set: { if store.editor?.isWidget == true { store.editor = $0 } })) { draft in
            DocumentEditor(store: store, initial: draft)
        }
        .sheet(isPresented: $store.showJoin) { JoinWorkspace(store: store) }
        .sheet(item: $store.shareItem) { item in
            let height = store.window?.contentView?.bounds.height ?? 640
            AccessPanelView(store: store, item: item).frame(width: 580, height: min(610, max(360, height - 30)))
        }
        .sheet(isPresented: $store.showRequests) { AwaitingApproval(store: store) }
        .sheet(item: $store.planReview, onDismiss: {
            store.planFocus.restore(store.selection)
            store.planFocus.reset()
        }) { review in
            RunApprovalSheet(store: store, review: review.approval, planReview: review)
                .environment(\.conversationTextSize, store.conversationTextSize)
        }
        .sheet(item: $store.newSessionParent) { parent in
            NewSessionSheet(store: store, parent: parent)
        }
        .modifier(ProjectNavigationSheet(store: store, id: store.selection, folder: store.detail?.folder ?? "",
                                         draftText: { store.fileEditor?.draftText(for: $0) },
                                         open: { store.openFile($0) }, mode: $store.projectSearch))
        .alert("Bloodwaffle", isPresented: Binding(get: { store.error != nil },
                set: { if !$0 { store.error = nil } })) {
            Button("OK", role: .cancel) {}
        } message: { Text(store.error ?? "") }
    }
}

private struct OpeningWorkspace: View {
    let name: String?
    @State private var visible = false
    @State private var delayed = false

    var body: some View {
        ZStack {
            if visible {
                ProgressView(delayed ? "Still waiting for \(name ?? "the workspace") to load…" : "Opening…")
                    .accessibilityAddTraits(.updatesFrequently)
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .task {
            do {
                try await Task.sleep(for: .milliseconds(250))
                visible = true
                try await Task.sleep(for: .milliseconds(2750))
                delayed = true
                AccessibilityNotification.Announcement("Still waiting for \(name ?? "the workspace") to load.").post()
            } catch { return }
        }
    }
}

private struct WorkspaceNotices: View {
    let store: WorkspaceStore

    private var connection: String? {
        if let route = store.failedRoute {
            let target = store.snapshot?.place(route)?.name ?? "the requested item"
            return "Couldn’t open \(target). Still viewing \(store.detail?.current?.name ?? "the workspace")."
        }
        guard let message = store.offline else { return nil }
        if let name = store.detail?.current?.name { return name + " · " + message }
        return message
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            if let connection, !store.navigating {
                HStack {
                    VStack(alignment: .leading, spacing: 4) {
                        Label(connection, systemImage: "exclamationmark.triangle")
                            .lineLimit(2).help(connection)
                        if let detail = store.connectionDetail {
                            DisclosureGroup("Technical details") { Text(verbatim: detail).textSelection(.enabled) }
                        }
                    }
                    Spacer()
                    if store.canSkipRestore { Button("Skip Restore") { store.skipRestore() } }
                    if store.failedRoute != nil { Button("Stay here") { store.stayHere() } }
                    if !store.expired { Button("Retry connection") { store.retryConnection() } }
                }.padding(10)
            }
            if let warning = store.snapshot?.storageWarning {
                Label(warning, systemImage: "externaldrive.badge.exclamationmark")
                    .frame(maxWidth: .infinity, alignment: .leading).padding(10)
            }
            if let state = store.detail, let problem = state.providerProblem {
                HStack {
                    Label(problem, systemImage: "exclamationmark.triangle")
                    Spacer()
                    if state.who == 1 {
                        if let status = state.events.last(where: { $0.kind == "error" })?.detail, status.hasPrefix("HTTP ") {
                            DisclosureGroup("Technical details") { Text(verbatim: status) }.fixedSize()
                        }
                        Button("Providers") { store.openSettings(.providers) }.disabled(!store.canConfigure)
                    }
                }.padding(10)
            }
        }
        .foregroundStyle(Reading.attention).background(Reading.attentionBg)
        .accessibilityElement(children: .contain).accessibilityLabel("Workspace notices")
        .onChange(of: connection) { _, notice in
            if let notice { AccessibilityNotification.Announcement(notice).post() }
        }
    }
}

private struct WorkspaceScope: Hashable {
    let account: UInt64
    let instance: String
    let selection: UInt64
}

private struct Inspector: View {
    let store: WorkspaceStore
    let state: Snapshot

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            HStack {
                Text("Details").font(.headline)
                Spacer()
                Button("Hide Details", systemImage: "xmark") {
                    store.compactDetails = false
                    store.detailsVisible = false
                }
                .labelStyle(.iconOnly).buttonStyle(.borderless).help("Hide Details")
            }.padding(.horizontal, 16).frame(height: 38)
            Divider()
            ScrollView {
                VStack(alignment: .leading, spacing: 12) {
                    field("Signed in as", state.name, "person.circle")
                    field("Server", store.api.origin, "network")
                    Button("Open Workspace Link…") { store.showJoin = true }.buttonStyle(.link)
                    if let detail = store.detail, let item = detail.current {
                        let role = state.who == 1 ? "Owner" : WorkspaceRole.label(item.role)
                        field("Access to " + item.name, role + " · " + WorkspaceRole.sourceLabel(detail.accessSource), "person.badge.key")
                        if let space = detail.space, space.active {
                            field("Space", space.name, "folder")
                        }
                        if detail.canReview {
                            if detail.folder.isEmpty { field("Project folder", "Unavailable", "folder.badge.gearshape") }
                            else { projectFolder(detail.folder) }
                        }
                        if item.canWrite && detail.work {
                            let model = store.draft?.model ?? detail.model
                            field("Model", detail.effectiveModel(model) ?? "Unavailable", "cpu")
                            if let limits = detail.options(model: model)?.limits {
                                field("Model limits", limits, "gauge.with.dots.needle.67percent")
                            }
                            if let limits = detail.limits { field("Run limits", limits.summary, "timer") }
                            let usage = detail.usage.flatMap { $0.available ? $0.summary : nil }
                            field("Token usage", usage ?? "No context estimate available.", "chart.bar")
                            if state.who == 1 {
                                Button("Agent settings…") { store.openSettings(.defaults) }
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

    private func projectFolder(_ folder: String) -> some View {
        VStack(alignment: .leading, spacing: 4) {
            HStack {
                Label("Project folder", systemImage: "folder.badge.gearshape")
                    .font(.subheadline).foregroundStyle(.secondary)
                Spacer()
                CopyButton(title: "Copy project folder", text: folder, iconOnly: true) {
                    guard let current = store.detail else { return false }
                    return current.canReview && current.folder.pathBytes == folder.pathBytes
                }
                .buttonStyle(.borderless).labelStyle(.iconOnly).help("Copy project folder")
            }
            Text(verbatim: folder).lineLimit(1).truncationMode(.middle).help(folder)
                .textSelection(.enabled)
            DisclosureGroup("Full path") {
                Text(verbatim: folder).textSelection(.enabled)
                    .fixedSize(horizontal: false, vertical: true)
            }
        }
    }

    private func field(_ title: String, _ value: String, _ symbol: String) -> some View {
        VStack(alignment: .leading, spacing: 5) {
            Label(title, systemImage: symbol).font(.subheadline).foregroundStyle(.secondary)
            Text(verbatim: value).monospacedDigit().textSelection(.enabled).fixedSize(horizontal: false, vertical: true)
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
                    Button("Recovery Settings") { store.openSettings(.recovery) }
                } else { Button("Dismiss") { store.restoreNotice = nil } }
            }.padding(10).foregroundStyle(Reading.text).background(Reading.subtle)
        }
    }
}
