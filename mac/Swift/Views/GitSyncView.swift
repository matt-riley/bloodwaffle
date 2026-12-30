import SwiftUI

struct GitSyncView: View {
    let store: WorkspaceStore
    let project: UInt64
    let folder: String
    @Environment(\.dismiss) private var dismiss
    @State private var inspectionAccepted = false
    @State private var state: GitSyncState?
    @State private var selected: Data?
    @State private var remoteID: Data?
    @State private var filter = ""
    @State private var review: GitSyncRequest?
    @State private var progress: String?
    @State private var operation: Task<Void, Never>?
    @State private var presented = true
    @State private var failure: String?
    @State private var result: String?

    private var active: Bool {
        store.selection == project && store.detail?.canReview == true &&
        store.detail?.folder.utf8.elementsEqual(folder.utf8) == true
    }
    private var working: Bool { progress != nil || store.gitBusy }
    private var remote: GitRemote? { state?.remotes.first { $0.id == remoteID } }
    private var drafts: Bool { store.hasGitDrafts(folder) }
    private var visible: [GitBranch] {
        (state?.branches ?? []).filter {
            ($0.remote == nil || $0.remote == remote?.name) &&
            (filter.isEmpty || $0.display.localizedCaseInsensitiveContains(filter))
        }
    }

    var body: some View {
        VStack(spacing: 0) {
            HStack(spacing: 12) {
                Text("Branches & Sync").font(.title2.bold())
                Spacer()
                if let progress {
                    ProgressView().controlSize(.small)
                    Text(progress).font(.callout).foregroundStyle(.secondary)
                    Button("Cancel") { operation?.cancel() }.accessibilityLabel("Cancel Git operation")
                }
                Button { startReload() } label: { Image(systemName: "arrow.clockwise") }
                    .keyboardShortcut("r").accessibilityLabel("Refresh branches").help("Refresh local Git state (⌘R)")
                    .disabled(working || !inspectionAccepted)
                Button("Done") { dismiss() }.keyboardShortcut(.cancelAction).disabled(working)
            }.padding(.horizontal, 16).frame(height: 54)
            Divider()
            if let state {
                remoteBar(state).padding(.horizontal, 16).padding(.vertical, 12).disabled(working)
                Divider()
            }
            if let text = failure ?? result {
                HStack(alignment: .top) {
                    Image(systemName: failure == nil ? "checkmark.circle.fill" : "exclamationmark.triangle.fill")
                        .foregroundStyle(failure == nil ? Color.green : Color.orange)
                    Text(verbatim: text).textSelection(.enabled).fixedSize(horizontal: false, vertical: true)
                    Spacer()
                    Button { failure = nil; result = nil } label: { Image(systemName: "xmark") }
                        .buttonStyle(.borderless).accessibilityLabel("Dismiss Git message")
                }.padding(12)
                Divider()
            }
            if !inspectionAccepted {
                ContentUnavailableView {
                    Label("Inspect this local repository?", systemImage: "arrow.triangle.branch")
                } description: {
                    Text(verbatim: folder).textSelection(.enabled)
                    Text("This panel runs Git on your Mac to inspect local branches, remotes and tracking history. Repository settings can run commands. Continue only if you trust this repository.")
                    Text("Git transfers start when you choose Fetch or Pull, or confirm a push.")
                } actions: {
                    Button("Inspect Local Repository") { inspectionAccepted = true }
                        .buttonStyle(.borderedProminent)
                }
            } else if let state {
                HSplitView {
                    branchList(state).frame(minWidth: 215, idealWidth: 245, maxWidth: 290)
                    if let branch = visible.first(where: { $0.id == selected }) {
                        branchDetails(branch, state)
                            .frame(minWidth: 415, maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
                    } else {
                        ContentUnavailableView(state.branches.isEmpty ? "No branches yet" : "Select a branch",
                            systemImage: "arrow.triangle.branch",
                            description: Text(state.branches.isEmpty ? "Create your first commit or fetch a remote branch." : ""))
                            .frame(minWidth: 415, maxWidth: .infinity, maxHeight: .infinity)
                    }
                }.disabled(working)
                Divider()
                HStack {
                    if let hint = state.restriction ?? worktreeHint(state) {
                        Label(hint, systemImage: "info.circle")
                    } else {
                        Text(verbatim: folder).lineLimit(1).truncationMode(.middle)
                    }
                    Spacer()
                    Button("New Branch…") { begin(.create) }
                        .disabled(working || blocked(.create, state))
                        .help("Create a local branch at the current commit and switch to it")
                }.padding(12).foregroundStyle(.secondary)
            } else {
                Spacer()
                if progress == nil {
                    ContentUnavailableView("Branches unavailable", systemImage: "arrow.triangle.branch")
                }
                Spacer()
            }
        }
        .frame(minWidth: 785, idealWidth: 850, minHeight: 490, idealHeight: 555)
        .interactiveDismissDisabled(working)
        .onChange(of: active) {
            if !active {
                operation?.cancel()
                if !working { dismiss() }
            }
        }
        .onAppear { presented = true }
        .onDisappear { presented = false; operation?.cancel() }
        .sheet(item: $review) { request in
            GitSyncReview(request: request) { confirmed in
                review = nil
                run(confirmed)
            }
        }
        .onChange(of: inspectionAccepted) { if inspectionAccepted { startReload() } }
    }

    private func worktreeHint(_ state: GitSyncState) -> String? {
        if drafts { return "Save or close unsaved drafts before switching or pulling." }
        if state.trackedChanges { return "Commit tracked changes before switching or pulling." }
        if state.snapshot.head.isEmpty { return "Create a first commit or check out a remote branch." }
        if state.current == nil { return "Detached HEAD. Create a branch to publish this commit." }
        return nil
    }

    private func blocked(_ action: GitSyncAction, _ state: GitSyncState) -> Bool {
        !store.canConfigure || state.restriction(for: action, drafts: drafts) != nil
    }

    private func remoteBar(_ state: GitSyncState) -> some View {
        VStack(alignment: .leading, spacing: 10) {
            HStack(spacing: 12) {
                Label(state.snapshot.destination, systemImage: "arrow.triangle.branch")
                    .font(.headline).lineLimit(1).truncationMode(.middle).help(folder)
                if let target = state.upstream {
                    Image(systemName: "arrow.right").foregroundStyle(.tertiary)
                    Text(verbatim: target.display).lineLimit(1).truncationMode(.middle)
                    Text(state.distance?.summary ?? "No tracking ref")
                        .font(.callout).foregroundStyle(.secondary)
                        .help("Compared with the local tracking ref. Fetch to check the remote.")
                } else if state.current != nil {
                    Text("No upstream").foregroundStyle(.secondary)
                }
                Spacer()
                Button("Add Remote…") { begin(.addRemote) }.disabled(blocked(.addRemote, state))
            }
            if let remote {
                HStack(spacing: 10) {
                    Picker("Remote", selection: $remoteID) {
                        ForEach(state.remotes) { item in Text(verbatim: item.name).tag(Optional(item.id)) }
                    }.frame(maxWidth: 210)
                    Text(verbatim: remote.fetch?.label ?? "Unsupported address")
                        .font(.callout).foregroundStyle(.secondary).lineLimit(1).truncationMode(.middle)
                        .help(remote.fetch?.label ?? "This remote has no single supported fetch address")
                    Spacer()
                    Button { begin(.fetch(remote)) } label: { Label("Fetch", systemImage: "arrow.down.to.line") }
                        .disabled(blocked(.fetch(remote), state)).help("Update remote-tracking branches without changing project files")
                    Button { begin(.pull(remote)) } label: { Label("Pull…", systemImage: "arrow.down") }
                        .disabled(blocked(.pull(remote), state))
                        .help(state.restriction(for: .pull(remote), drafts: drafts) ?? "Fetch the upstream and review incoming commits")
                    Button { begin(.push(remote)) } label: {
                        Label(state.upstream == nil ? "Publish…" : "Push…", systemImage: "arrow.up")
                    }
                    .disabled(blocked(.push(remote), state))
                    .help(state.restriction(for: .push(remote), drafts: drafts) ?? "Review the destination and commits before pushing")
                }
            } else {
                Text("Add a Git remote to fetch, pull or publish a branch.").foregroundStyle(.secondary)
            }
        }
    }

    private func branchList(_ state: GitSyncState) -> some View {
        let current = state.current
        return VStack(spacing: 0) {
            TextField("Filter branches", text: $filter).textFieldStyle(.roundedBorder).padding(10)
            List(selection: $selected) {
                Section("Local") {
                    ForEach(visible.filter { $0.remote == nil }) { branch in
                        Label(branch.name, systemImage: branch == current ? "checkmark" :
                              branch.checkedOut ? "rectangle.on.rectangle" : "arrow.triangle.branch")
                            .lineLimit(1).truncationMode(.middle).help(branch.name).tag(branch.id)
                    }
                }
                if let remote {
                    let matches = visible.filter { $0.remote != nil }
                    Section("Remote · \(remote.name)") {
                        if matches.isEmpty {
                            Text(filter.isEmpty ? "Fetch to load branches" : "No matches").foregroundStyle(.secondary)
                                .selectionDisabled()
                        }
                        ForEach(matches) { branch in
                            Label(branch.name, systemImage: "cloud")
                                .lineLimit(1).truncationMode(.middle).help(branch.display).tag(branch.id)
                        }
                    }
                }
            }.listStyle(.sidebar)
        }
    }

    private func branchDetails(_ branch: GitBranch, _ state: GitSyncState) -> some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 14) {
                Text(verbatim: branch.display).font(.title2.bold()).textSelection(.enabled)
                if branch == state.current {
                    Label("Current branch", systemImage: "checkmark.circle").foregroundStyle(.secondary)
                } else if branch.checkedOut {
                    Label("Open in another worktree", systemImage: "rectangle.on.rectangle").foregroundStyle(.secondary)
                } else {
                    Text(branch.remote == nil ? "Local branch" : "Remote-tracking branch").foregroundStyle(.secondary)
                }
                Divider()
                LabeledContent("Commit") {
                    Text(verbatim: branch.oid).monospaced().font(.callout).textSelection(.enabled)
                }
                if branch.remote == nil {
                    LabeledContent("Upstream", value: branch.upstream?.display ?? "None")
                    HStack {
                        if branch != state.current {
                            Button("Switch…") { begin(.switchTo(branch)) }.disabled(blocked(.switchTo(branch), state))
                        }
                        Button("Rename…") { begin(.rename(branch)) }.disabled(blocked(.rename(branch), state))
                        if branch != state.current {
                            Button("Delete…", role: .destructive) { begin(.delete(branch)) }.disabled(blocked(.delete(branch), state))
                        }
                    }
                    if branch == state.current, let remote {
                        Text("Push destination").font(.headline).padding(.top, 4)
                        Text(verbatim: state.destination(on: remote).display).textSelection(.enabled)
                        Text(verbatim: remote.push?.label ?? "No single push destination")
                            .foregroundStyle(.secondary).textSelection(.enabled)
                        if remote.separatePush && remote.push != nil {
                            Label("Separate push address. Fetch to verify the upstream after pushing.",
                                  systemImage: "info.circle").foregroundStyle(.secondary)
                        }
                    }
                } else {
                    HStack {
                        Button("Check Out…") { begin(.checkout(branch)) }.disabled(blocked(.checkout(branch), state))
                        Button("Set Upstream…") { begin(.track(branch)) }.disabled(blocked(.track(branch), state))
                    }
                    Text("Check Out creates a local tracking branch. Set Upstream links the current local branch to this one.")
                        .foregroundStyle(.secondary)
                }
            }.frame(maxWidth: .infinity, alignment: .leading).padding(20)
        }
    }

    private func begin(_ action: GitSyncAction) {
        guard !working, let state, !blocked(action, state) else { return }
        var request = GitSyncRequest(state: state, action: action)
        switch action {
        case .fetch(let remote), .pull(let remote):
            if remote.fetch?.insecure != true { run(request); return }
        case .push: run(request); return
        case .addRemote: request.name = state.remotes.isEmpty ? "origin" : ""
        case .rename(let branch), .checkout(let branch): request.name = branch.name
        default: break
        }
        review = request
    }

    private func run(_ request: GitSyncRequest) {
        guard active, !working else { return }
        result = nil
        failure = nil
        switch request.action {
        case .push where request.transfer == nil: progress = "Preparing push review…"
        case .pull where request.transfer == nil: progress = "Fetching upstream…"
        default: progress = request.action.title + "…"
        }
        operation = Task {
            do {
                let outcome = try await store.syncGit(request)
                switch outcome {
                case .review(let prepared):
                    try Task.checkCancellation()
                    state = prepared.state
                    review = prepared
                    progress = nil
                    operation = nil
                    return
                case .done(let message):
                    result = message
                    filter = ""
                    selected = nil
                    if case .addRemote = request.action { remoteID = Data(request.name.utf8) }
                }
            } catch {
                failure = error is CancellationError ? "Git cancelled. Review the refreshed repository." : error.localizedDescription
            }
            // Re-read local state in a fresh task even when the action was
            // cancelled. Never repeat a transfer to determine its outcome.
            state = nil
            startReload(keepMessage: true)
        }
    }

    private func startReload(keepMessage: Bool = false) {
        guard inspectionAccepted, presented, active else { progress = nil; operation = nil; dismiss(); return }
        if !keepMessage { failure = nil; result = nil }
        progress = "Reading branches…"
        operation = Task { await reload() }
    }

    private func reload() async {
        defer { progress = nil; operation = nil; if !active { dismiss() } }
        do {
            let fresh = try await store.gitBranches(project: project, folder: folder)
            guard active, !Task.isCancelled else { return }
            state = fresh
            if remote == nil { remoteID = fresh.defaultRemote?.id }
            if !visible.contains(where: { $0.id == selected }) {
                selected = fresh.current?.id ?? visible.first?.id
            }
        } catch {
            state = nil
            let detail = Task.isCancelled ? "Local refresh cancelled. Refresh to review the repository." : error.localizedDescription
            failure = [failure ?? result, detail].compactMap { $0 }.joined(separator: " ")
        }
    }
}
