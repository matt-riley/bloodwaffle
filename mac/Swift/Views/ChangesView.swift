import SwiftUI

struct ChangesButton: View {
    let store: WorkspaceStore
    let id: UInt64
    let folder: String
    @State private var showing = false

    var body: some View {
        Button { showing = true } label: { Label("Changes", systemImage: "arrow.triangle.branch") }
            .buttonStyle(.borderless).keyboardShortcut("g", modifiers: [.command, .shift])
            .help("Review, commit and sync Git changes (⇧⌘G)")
            .disabled(store.offline != nil || store.detail?.canReview != true || store.gitBusy)
            .sheet(isPresented: $showing) {
                ChangesView(store: store, id: id, folder: folder).id(folder)
            }
    }
}

struct ChangesView: View {
    let store: WorkspaceStore
    let id: UInt64
    let folder: String
    @Environment(\.dismiss) private var dismiss
    @State private var comparison = Comparison.local
    @State private var selected: GitChange.ID?
    @State private var preferred: GitChange.ID?
    @State private var review: RepositoryReview?
    @State private var history: [RepositoryReview.Commit] = []
    @State private var rows: [GitChange] = []
    @State private var loaded: Query?
    @State private var failure: String?
    @State private var actionFailure: String?
    @State private var reload = 0
    @State private var projectRoot: ProjectFileWatcher.TreeRoot?
    @State private var linkedRoot: ProjectFileWatcher.TreeRoot?
    @State private var projectWatch: ProjectFileWatcher.TreeStatus?
    @State private var linkedWatch: ProjectFileWatcher.TreeStatus?
    @State private var staleRoot = false
    @State private var operation: Task<Void, Never>?
    private var writing: Bool { store.gitBusy }
    @State private var syncing = false
    @State private var message = ""
    @State private var confirmation: GitRequest?
    @State private var receipt: String?

    private enum Comparison: Hashable {
        case local, combined, commit(String)
        var historical: Bool { if case .commit = self { true } else { false } }
    }

    private struct Query: Equatable {
        let comparison: Comparison
        let selection: GitChange.ID?
        let reload: Int
        let paused: Bool
        let local: Bool
    }

    private var active: Bool {
        store.selection == id && store.detail?.canReview == true &&
        store.detail?.folder.utf8.elementsEqual(folder.utf8) == true
    }

    private var query: Query {
        Query(comparison: comparison, selection: selected, reload: reload,
              paused: !active || staleRoot || writing || syncing || confirmation != nil, local: store.canUseLocalFiles)
    }
    private var repository: GitSnapshot? {
        guard store.canUseLocalFiles, let state = review?.repository, !state.root.isEmpty else { return nil }
        return state
    }
    private var split: Bool { comparison == .local && repository != nil }
    private var current: GitChange? { rows.first { $0.id == selected } }
    private var staged: [GitChange] { rows.filter { $0.scope == .staged } }
    private var restriction: String? { store.canUseLocalFiles && comparison == .local ? review?.writeRestriction(folder: folder) : nil }
    private var canWrite: Bool {
        active && store.canConfigure && split && loaded == query && failure == nil && restriction == nil && !query.paused
    }
    private var linkedDirectory: String? {
        guard !query.paused, let repo = repository, repo.root.utf8.elementsEqual(folder.utf8),
              !repo.gitDir.utf8.starts(with: (folder + "/").utf8),
              !comparison.historical else { return nil }
        return repo.gitDir
    }

    private var currentRoots: Bool {
        projectRoot?.current == true && linkedRoot?.current != false
    }

    private func invalidateRoot() {
        staleRoot = true
        projectWatch = nil
        linkedWatch = nil
        review = nil
        rows = []
        history = []
        loaded = nil
        selected = nil
        preferred = nil
    }

    private func refresh() {
        guard active, !staleRoot || currentRoots else { return }
        staleRoot = false
        reload += 1
    }

    var body: some View {
        VStack(spacing: 0) {
            HStack {
                header
                if writing, let operation {
                    Button("Cancel Git Operation") { operation.cancel() }
                        .help("Stop Git and refresh the index. A commit may already exist.")
                }
            }.padding(.horizontal, 16).frame(height: 56)
            Divider()
            PendingToolReview(store: store)
            if !comparison.historical {
                VStack(alignment: .leading, spacing: 5) {
                    Text("Current project changes can include earlier work and edits by others, even in files the agent touched.")
                        .foregroundStyle(.secondary)
                    if let run = store.detail?.lastRun, run.folder.utf8.elementsEqual(folder.utf8) {
                        if !run.paths.isEmpty {
                            DisclosureGroup("Last run · direct writes and edits (\(run.paths.count))") {
                                ScrollView {
                                    Text(verbatim: run.paths.joined(separator: "\n"))
                                        .font(.body.monospaced()).textSelection(.enabled)
                                        .frame(maxWidth: .infinity, alignment: .leading)
                                }.frame(maxHeight: 100)
                            }
                        } else { Text("Last run · no direct writes or edits recorded.") }
                        if run.partial {
                            Text("The list is incomplete. Shell activity and some paths may be missing.")
                                .foregroundStyle(.secondary)
                        }
                    }
                }
                .frame(maxWidth: .infinity, alignment: .leading)
                .padding(.horizontal, 16).padding(.vertical, 8)
                Divider()
            }
            if !query.paused && query.local && !comparison.historical && (projectWatch == .manual || linkedWatch == .manual) {
                notice("Live updates are unavailable. Press ⌘R to refresh changes.", icon: "arrow.clockwise")
            }
            if let restriction { notice(restriction, icon: "lock") }
            else if review?.truncated == true { notice("Only the first 2,000 paths are shown.", icon: "info.circle") }
            if review?.historyIncomplete == true {
                notice("Some history is unavailable in this checkout.", icon: "info.circle")
            }
            if let actionFailure {
                HStack(alignment: .top) {
                    Image(systemName: "exclamationmark.triangle").foregroundStyle(.orange)
                    ScrollView {
                        Text(verbatim: actionFailure).textSelection(.enabled)
                            .frame(maxWidth: .infinity, alignment: .leading)
                    }.frame(maxHeight: 64)
                    Button { self.actionFailure = nil } label: { Image(systemName: "xmark") }
                        .buttonStyle(.borderless).accessibilityLabel("Dismiss Git error")
                }.padding(12).background(.orange.opacity(0.10))
                Divider()
            } else if let receipt {
                HStack {
                    Label(receipt.isEmpty ? "Committed locally" : "Committed \(receipt.prefix(8)) locally",
                          systemImage: "checkmark.circle.fill").foregroundStyle(.green)
                    if let revision = history.first(where: { $0.oid == receipt }) {
                        Button("View commit") { comparison = .commit(revision.oid); self.receipt = nil }.buttonStyle(.link)
                    }
                    Spacer()
                    Button { self.receipt = nil } label: { Image(systemName: "xmark") }
                        .buttonStyle(.borderless).accessibilityLabel("Dismiss commit confirmation")
                }.padding(.horizontal, 16).padding(.vertical, 8)
                Divider()
            }
            HSplitView {
                sidebar.frame(minWidth: 190, idealWidth: 245, maxWidth: 275)
                detail.frame(minWidth: 420, maxWidth: .infinity, maxHeight: .infinity)
            }
            if split {
                Divider()
                composer.padding(14)
            }
        }
        .frame(minWidth: 830, idealWidth: 960, minHeight: 520, idealHeight: 635)
        .interactiveDismissDisabled(writing)
        .sheet(isPresented: $syncing, onDismiss: { reload += 1 }) {
            GitSyncView(store: store, project: id, folder: folder)
        }
        .sheet(item: $confirmation) { request in
            CommitReview(request: request) { confirmed in
                confirmation = nil
                perform(confirmed)
            }
        }
        .onChange(of: comparison) {
            selected = nil
            rows = []
            preferred = nil
            review = nil
            failure = nil
            loaded = nil
        }
        .onChange(of: active) {
            if !active {
                operation?.cancel()
                if !writing { dismiss() }
            }
        }
        .onDisappear { operation?.cancel() }
        .task(id: query) {
            let request = query
            guard !Task.isCancelled, !request.paused else { return }
            projectWatch = nil
            if request.comparison.historical || !request.local {
                await read(request)
            } else {
                guard let root = projectRoot ?? ProjectFileWatcher.TreeRoot(folder),
                      root.folder.utf8.elementsEqual(folder.utf8), root.current, linkedRoot?.current != false else {
                    invalidateRoot()
                    return
                }
                projectRoot = root
                await ProjectFileWatcher.observeTree(root) { status in
                    guard !Task.isCancelled, request == query, active else { return }
                    guard status != .invalidated else { invalidateRoot(); return }
                    projectWatch = status
                    await read(request)
                }
            }
        }
        // A linked worktree stores the index and HEAD outside the project.
        .task(id: linkedDirectory?.pathBytes) {
            guard !Task.isCancelled else { return }
            linkedWatch = nil
            guard let directory = linkedDirectory else { return }
            guard currentRoots, let root = linkedRoot ?? ProjectFileWatcher.TreeRoot(directory),
                  root.folder.utf8.elementsEqual(directory.utf8) else { invalidateRoot(); return }
            linkedRoot = root
            var initial = true
            await ProjectFileWatcher.observeTree(root) { status in
                guard !Task.isCancelled, linkedDirectory?.pathBytes == directory.pathBytes else { return }
                guard status != .invalidated, currentRoots else { invalidateRoot(); return }
                linkedWatch = status
                if !initial { reload += 1 }
                initial = false
            }
        }
    }

    private var header: some View {
        HStack(spacing: 12) {
            Text("Changes").font(.title2.bold())
            Picker("Compare", selection: $comparison) {
                Text(store.canUseLocalFiles ? "Local changes" : "Server changes").tag(Comparison.local)
                if store.canUseLocalFiles { Text("Working tree vs. HEAD").tag(Comparison.combined) }
                if !history.isEmpty {
                    Divider()
                    ForEach(history) { revision in
                        Text(verbatim: "\(revision.oid.prefix(8))  \(revision.subject)").tag(Comparison.commit(revision.oid))
                    }
                }
            }.labelsHidden().frame(minWidth: 135, maxWidth: 220)
            Spacer()
            if let repository {
                Button {
                    guard currentRoots else { invalidateRoot(); return }
                    receipt = nil
                    syncing = true
                } label: {
                    Label("Branches & Sync", systemImage: "arrow.triangle.branch")
                }
                .keyboardShortcut("b", modifiers: [.command, .shift])
                .help("Inspect the local Git repository and manage branches, fetch, pull and push (⇧⌘B)")
                .disabled(!store.canConfigure || !active || repository.root != folder)
                Text(verbatim: repository.destination).lineLimit(1).truncationMode(.middle)
                    .help(repository.destination + " · " + repository.root)
            }
            if !query.paused && !comparison.historical && projectWatch == .live &&
                (linkedDirectory == nil || linkedWatch == .live) {
                Label("Live", systemImage: "dot.radiowaves.left.and.right")
                    .foregroundStyle(.secondary).help("Watching the project for changes")
            }
            if writing { ProgressView().controlSize(.small) }
            Button { refresh() } label: { Image(systemName: "arrow.clockwise") }
                .help("Refresh changes (⌘R)").accessibilityLabel("Refresh changes").keyboardShortcut("r")
            Button("Done") { dismiss() }.keyboardShortcut(.cancelAction)
        }.disabled(writing)
    }

    private func notice(_ text: String, icon: String) -> some View {
        Label(text, systemImage: icon).foregroundStyle(.secondary)
            .frame(maxWidth: .infinity, alignment: .leading).padding(.horizontal, 16).padding(.vertical, 8)
    }

    private var sidebar: some View {
        VStack(spacing: 0) {
            List(selection: $selected) {
                if split {
                    let conflicts = rows.filter { $0.scope == .conflict }
                    if !conflicts.isEmpty { section("Conflicts", conflicts) }
                    section("Staged", staged)
                    section("Unstaged", rows.filter { $0.scope == .unstaged })
                } else {
                    section("Files", rows)
                }
            }.listStyle(.sidebar).disabled(writing)
            if !comparison.historical && !split && rows.count >= 2000 {
                Text("First 2,000 paths shown").font(.caption).padding(8)
            }
        }
    }

    private func section(_ title: String, _ files: [GitChange]) -> some View {
        Section("\(title) (\(files.count))") {
            if files.isEmpty {
                Text("None").foregroundStyle(.tertiary).font(.callout).selectionDisabled()
            }
            ForEach(files) { file in
                HStack(spacing: 7) {
                    Text(verbatim: file.code).font(.system(.callout, design: .monospaced, weight: .semibold))
                        .frame(minWidth: split ? 15 : 22).foregroundStyle(.secondary)
                    Text(verbatim: file.displayPath).lineLimit(1).truncationMode(.middle)
                }.help(file.displayPath).tag(file.id)
            }
        }
    }

    @ViewBuilder private var detail: some View {
        if staleRoot {
            ContentUnavailableView("Project folder changed", systemImage: "exclamationmark.triangle",
                                   description: Text("Live updates stopped. Restore the original folder and press ⌘R, or verify the project and reopen Changes."))
        } else if let failure {
            ContentUnavailableView("Cannot show changes", systemImage: "exclamationmark.triangle",
                                   description: Text(failure))
        } else if review == nil || loaded?.selection != selected {
            ProgressView("Reading changes…")
        } else if let current {
            VStack(alignment: .leading, spacing: 0) {
                if split {
                    HStack {
                        Text(current.scope == .staged ? "HEAD → Staged" :
                             current.scope == .unstaged ? "Staged → On disk" : "Unmerged")
                            .font(.headline)
                        Spacer()
                        if current.scope == .unstaged || current.scope == .staged {
                            Button { prepare(.toggle(current)) } label: {
                                if current.scope == .staged { Label("Unstage File", systemImage: "minus") }
                                else { Label("Stage File", systemImage: "plus") }
                            }
                            .fixtureTarget(current.scope == .staged ? "unstage" : "stage")
                            .disabled(!canWrite || !current.canToggle)
                            .help(current.scope == .staged ? "Remove this path from the next commit. Keep the file on disk." :
                                    "Stage the saved file, including all its changes. Git filters may run.")
                        }
                    }.padding(14)
                    Divider()
                    if current.scope == .unstaged && !current.canToggle {
                        notice("Only regular project files and deletions can be staged.", icon: "lock")
                    }
                }
                if split && rows.contains(where: { $0.id.path == current.id.path && $0.scope != current.scope }) {
                    notice(current.scope == .staged
                           ? "This file also has unstaged edits. Unstaging removes the staged version and keeps the copy on disk."
                           : "This file already has staged changes. Staging replaces them with the full copy on disk.",
                           icon: "square.stack")
                }
                if let warning = review?.warning, !warning.isEmpty {
                    ContentUnavailableView("Preview unavailable", systemImage: "doc",
                                           description: Text(warning))
                } else if let patch = review?.patch, !patch.isEmpty {
                    ScrollView {
                        DiffView(title: current.displayPath, patch: patch).padding(14)
                        if patch.utf8.count >= 524285 {
                            Text("This patch may be truncated.").font(.caption)
                        }
                    }.id(current.id)
                } else {
                    ContentUnavailableView("No patch available", systemImage: "doc.text",
                                           description: Text(current.displayPath))
                }
            }
        } else {
            ContentUnavailableView(rows.isEmpty ? "No changes" : "Select a file",
                                   systemImage: rows.isEmpty ? "checkmark.circle" : "doc.text")
        }
    }

    private var composer: some View {
        HStack(alignment: .center, spacing: 16) {
            VStack(alignment: .leading, spacing: 6) {
                TextField("Commit message", text: $message, axis: .vertical)
                    .textFieldStyle(.roundedBorder).lineLimit(2...4).disabled(writing)
                if message.utf8.count > 32768 {
                    Text("Shorten the message to 32 KiB or less.").foregroundStyle(.orange).font(.caption)
                } else if store.fileEditor?.hasChanges == true {
                    Label("Save editor drafts before staging them. Only changes on disk appear here.", systemImage: "info.circle")
                        .font(.caption).foregroundStyle(.secondary)
                } else {
                    Text("All staged files will be included. Unstaged changes stay on disk.")
                        .font(.caption).foregroundStyle(.secondary)
                }
            }
            Button { prepare(.commit(message)) } label: {
                Text(staged.isEmpty ? "Review Commit…" : "Review Commit (\(staged.count))…")
            }
            .keyboardShortcut(.return, modifiers: .command).buttonStyle(.borderedProminent)
            .disabled(!canWrite || staged.isEmpty || !GitRequest.validMessage(message))
            .help("Review staged files and message (⌘Return)")
        }
    }

    private func prepare(_ action: GitRequest.Action) {
        guard canWrite, let review else { return }
        do {
            let request = try GitRequest(project: id, folder: folder, review: review, action: action)
            switch action {
            case .toggle: perform(request)
            case .commit: confirmation = request
            }
        } catch {
            actionFailure = error.localizedDescription
        }
    }

    private func perform(_ request: GitRequest) {
        guard active, !writing, operation == nil else { return }
        guard currentRoots else { invalidateRoot(); return }
        operation = Task {
            defer { operation = nil }
            do {
                switch try await store.applyGit(request) {
                case .cancelled:
                    return
                case .toggled(let file):
                    preferred = file
                    receipt = nil
                case .committed(let oid):
                    message = ""
                    receipt = oid
                }
                actionFailure = nil
            } catch {
                receipt = nil
                actionFailure = error is CancellationError ? "Git cancelled. Review the refreshed changes." : error.localizedDescription
            }
            if active { reload += 1 } else { dismiss() }
        }
    }

    // Preserve the current diff and scroll position during background reads.
    // Selecting a different side of a file always requests a separate patch.
    private func read(_ request: Query) async {
        guard active, !Task.isCancelled else { return }
        let path = request.selection.map { String(decoding: $0.path, as: UTF8.self) } ?? ""
        let commit: String
        let kind: String?
        switch request.comparison {
        case .local:
            commit = ""
            let side = request.selection?.scope
            kind = store.canUseLocalFiles ? ((side == .staged || side == .unstaged) ? side?.rawValue : "local") : nil
        case .combined: commit = ""; kind = nil
        case .commit(let oid): commit = oid; kind = nil
        }
        do {
            let result = try await store.api.changes(id: id, commit: commit, path: path, folder: folder,
                                                     kind: kind, activity: store.activity)
            guard !Task.isCancelled, active, request == query else { return }
            if request.local && !request.comparison.historical && !currentRoots { invalidateRoot(); return }
            if !request.comparison.historical { history = result.history }
            failure = nil
            review = result
            rows = result.changes(split: split)
            if let preferred {
                selected = rows.first { $0.id.path == preferred.path && $0.scope != preferred.scope }?.id
                self.preferred = nil
            }
            if loaded == nil {
                let path = store.fileEditor?.active.path
                let editorRows = rows.filter { path?.utf8.elementsEqual($0.path.utf8) == true }
                selected = (editorRows.first { $0.scope == .unstaged } ?? editorRows.first ?? rows.first)?.id
            } else if current == nil {
                // If a selected path disappears during a live update, never
                // put an unrelated file under the Stage button.
                selected = rows.first { $0.id.path == selected?.path && $0.scope == selected?.scope }?.id
            }
        } catch {
            guard !Task.isCancelled, active, request == query else { return }
            failure = error.localizedDescription
            if case ClientError.expired = error { store.refresh(); dismiss() }
        }
        loaded = request
    }
}

private struct CommitReview: View {
    let request: GitRequest
    let submit: (GitRequest) -> Void
    @State private var specifyIdentity = false
    @State private var identity = GitIdentity()
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            Text("Review commit").font(.title2.bold())
            Label(request.snapshot.destination, systemImage: "arrow.triangle.branch").font(.headline)
            Text(verbatim: request.snapshot.root).font(.callout).foregroundStyle(.secondary)
                .lineLimit(2).truncationMode(.middle).textSelection(.enabled)
            if case .commit(let message) = request.action {
                ScrollView {
                    Text(verbatim: message).frame(maxWidth: .infinity, alignment: .leading).textSelection(.enabled)
                }.frame(maxHeight: 92).padding(10)
                    .background(.quaternary.opacity(0.5), in: RoundedRectangle(cornerRadius: 6))
            }
            Text("Staged files (\(request.staged.count))").font(.headline)
            List(request.staged) { file in
                HStack(alignment: .top) {
                    Text(verbatim: file.code).monospaced().foregroundStyle(.secondary)
                    Text(verbatim: file.displayPath).textSelection(.enabled)
                    Spacer()
                }
            }.frame(minHeight: 90, maxHeight: 210)
            Toggle("Set name and email for this commit only", isOn: $specifyIdentity)
            if specifyIdentity {
                HStack {
                    TextField("Name", text: $identity.name)
                    TextField("Email", text: $identity.email)
                }.textFieldStyle(.roundedBorder)
                Text("Used as author and committer. Your Git settings stay unchanged.").font(.caption).foregroundStyle(.secondary)
            }
            Text("This creates a local commit from all staged changes. Git hooks and configured signing may run.")
                .font(.callout).foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true)
            HStack {
                Spacer()
                Button("Cancel") { dismiss() }.keyboardShortcut(.cancelAction)
                Button("Commit") {
                    var confirmed = request
                    if specifyIdentity { confirmed.identity = identity }
                    submit(confirmed)
                }
                .disabled(specifyIdentity && !identity.valid)
                .buttonStyle(.borderedProminent).keyboardShortcut(.defaultAction)
            }
        }.padding(20).frame(width: 510)
    }
}
