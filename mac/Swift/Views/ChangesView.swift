import SwiftUI
import WaffleCore

struct ChangesButton: View {
    let store: WorkspaceStore
    let id: UInt64
    let folder: String
    @State private var showing = false

    var body: some View {
        Button { showing = true } label: { Label("Changes", systemImage: "arrow.triangle.branch") }
            .buttonStyle(.borderless)
            .help("Review, commit and sync Git changes (⇧⌘G)")
            .disabled(store.offline != nil || store.detail?.canReview != true || store.gitBusy)
            .sheet(isPresented: $showing) {
                ChangesView(store: store, id: id, folder: folder, standalone: true)
                    .id(folder.pathBytes).frame(minWidth: 700, minHeight: 450, idealHeight: 600)
            }
    }
}

struct ChangesView: View {
    let store: WorkspaceStore
    let id: UInt64
    let folder: String
    @Environment(\.dismiss) private var dismiss
    var standalone = false
    @State private var comparison = GitComparison.local
    @State private var width: CGFloat = 0
    @State private var page: Page = .files
    @State private var patch: GitPatch?
    @State private var commitFocus = PromptFocus()
    @State private var discard = false
    @State private var activity = false
    @State private var visit: UUID?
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
    private var writing: Bool { store.gitBusy || operation != nil }
    private var compact: Bool { width < 660 }
    private var message: Binding<String> {
        Binding(get: { store.commitMessage }, set: { value in
            guard active else { return }
            store.commitMessage = value
        })
    }
    @State private var syncing = false
    @State private var confirmation: GitRequest?
    @State private var receipt: String?

    private enum Page { case files, patch, commit }

    private struct Query: Equatable {
        let comparison: GitComparison
        let selection: GitChange.ID?
        let reload: Int
        let paused: Bool
        let local: Bool
    }

    private var active: Bool {
        store.selection == id && store.detail?.canReview == true && store.offline == nil &&
        store.detail?.folder.utf8.elementsEqual(folder.utf8) == true
    }

    private var query: Query {
        Query(comparison: comparison, selection: selected, reload: reload,
              paused: !active || staleRoot || writing || syncing, local: store.canUseLocalFiles)
    }
    private var repository: GitSnapshot? {
        guard store.canUseLocalFiles, let state = review?.repository, !state.root.isEmpty else { return nil }
        return state
    }
    private var split: Bool { comparison == .local && repository != nil }
    private var current: GitChange? { rows.first { $0.id == selected } }
    private var clean: Bool {
        loaded == query && !query.paused && !comparison.historical && review?.clean == true &&
            failure == nil && actionFailure == nil && restriction == nil && receipt == nil &&
            projectWatch != .manual && linkedWatch != .manual && !store.hasGitDrafts(folder)
    }
    private var staged: [GitChange] { rows.filter { $0.scope == .staged } }
    private var restriction: String? { store.canUseLocalFiles && comparison == .local ? review?.writeRestriction(folder: folder) : nil }
    private var canWrite: Bool {
        active && store.canConfigure && split && loaded == query && failure == nil && restriction == nil &&
            !query.paused && !store.hasGitDrafts(folder) && confirmation == nil
    }
    private var linkedDirectory: String? {
        guard !query.paused, let repo = repository, repo.root.utf8.elementsEqual(folder.utf8),
              !repo.gitDir.utf8.starts(with: (folder + "/").utf8),
              !comparison.historical else { return nil }
        return repo.gitDir
    }

    private var branchesAvailable: Bool {
        guard active, !syncing, !writing, !staleRoot, confirmation == nil,
              let repository, repository.root.pathBytes == folder.pathBytes else { return false }
        return store.canConfigure && currentRoots && (standalone || store.reviewSelected || store.placement.review > 0)
    }

    private func openBranches() {
        guard currentRoots else { invalidateRoot(); return }
        guard branchesAvailable else { return }
        syncing = true
    }

    private var currentRoots: Bool {
        projectRoot?.current == true && linkedRoot?.current != false
    }

    private func invalidateRoot() {
        staleRoot = true
        projectWatch = nil
        linkedWatch = nil
        review = nil
        patch = nil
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
        Group {
            if syncing {
                GitSyncView(store: store, project: id, folder: folder) { syncing = false }
            } else {
                VStack(spacing: 0) {
                    header.padding(8)
                    Divider()
                    if standalone { PendingToolReview(store: store) }
                    status
                    if page == .commit && split {
                        composer
                    } else if compact {
                        if page == .patch { detail }
                        else { sidebar }
                    } else {
                        HSplitView {
                            sidebar.frame(minWidth: 190, idealWidth: 245, maxWidth: 275)
                            detail.frame(minWidth: 340, maxWidth: .infinity, maxHeight: .infinity)
                        }
                    }
                    if split && page != .commit {
                        Divider()
                        HStack(spacing: 8) {
                            Text("\(staged.count) staged").monospacedDigit()
                            Spacer()
                            Button("Prepare commit", systemImage: "square.and.pencil") {
                                page = .commit
                                commitFocus.request(after: store.commitMessage)
                            }
                            .fixtureTarget("prepareCommit")
                            .disabled(writing)
                        }.padding(8)
                    }
                }
            }
        }
        .onGeometryChange(for: CGFloat.self) { $0.size.width } action: { width = $0 }
        .onAppear { visit = store.navigation }
        .interactiveDismissDisabled(writing)
        .sheet(item: $confirmation) { request in
            CommitReview(request: request) { confirmed in
                confirmation = nil
                perform(confirmed)
            }
        }
        .onChange(of: comparison) {
            page = .files
            selected = nil
            rows = []
            preferred = nil
            review = nil
            patch = nil
            failure = nil
            loaded = nil
        }
        .onChange(of: active) {
            if !active {
                operation?.cancel()
                confirmation = nil
                if !writing { close() }
            }
        }
        .onChange(of: branchesAvailable, initial: true) { store.branchesAvailable = branchesAvailable }
        .onChange(of: store.branchesRequest) { openBranches() }
        .onDisappear { operation?.cancel(); store.branchesAvailable = false }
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

    private func close() {
        if standalone { dismiss() }
        else { store.closeChanges() }
    }

    private var header: some View {
        VStack(spacing: 8) {
            HStack(spacing: 8) {
                if page == .commit || compact && page == .patch {
                    Button("Back", systemImage: "chevron.left") { page = .files }
                        .keyboardShortcut(.cancelAction).fixtureTarget("backToFiles")
                } else {
                    Text("Changes").font(.headline).accessibilityAddTraits(.isHeader)
                }
                if let repository {
                    Text(verbatim: repository.destination).lineLimit(1).truncationMode(.middle)
                        .foregroundStyle(Reading.secondary).help(repository.destination + " · " + repository.root)
                }
                Spacer(minLength: 0)
                if writing, let operation {
                    ProgressView().controlSize(.small)
                    Button("Cancel Git Operation") { operation.cancel() }
                        .help("Stop Git and refresh the index. A commit may already exist.")
                } else {
                    Button("Refresh changes", systemImage: "arrow.clockwise") { refresh() }
                        .labelStyle(.iconOnly).help("Refresh changes")
                    Button("Close Changes", systemImage: "xmark") { close() }
                        .labelStyle(.iconOnly).help("Close Changes")
                        .keyboardShortcut(page == .files || !compact && page == .patch ? .cancelAction : nil)
                }
            }
            HStack(spacing: 8) {
                Picker("Compare", selection: $comparison) {
                    Text(store.canUseLocalFiles ? "Local changes" : "Server changes").tag(GitComparison.local)
                    if store.canUseLocalFiles { Text("Working tree vs. HEAD").tag(GitComparison.combined) }
                    if !history.isEmpty {
                        Divider()
                        ForEach(history) { revision in
                            Text(verbatim: "\(revision.oid.prefix(8))  \(revision.subject)").tag(GitComparison.commit(revision.oid))
                        }
                    }
                    if case .commit(let oid) = comparison, !history.contains(where: { $0.oid == oid }) {
                        Text(verbatim: String(oid.prefix(12))).tag(comparison)
                    }
                }.labelsHidden().frame(maxWidth: 240)
                Spacer(minLength: 0)
                if repository != nil {
                    Button("Branches & Sync", systemImage: "arrow.triangle.branch", action: openBranches)
                    .fixtureTarget("branches")
                    .help("Inspect the local Git repository and manage branches, fetch, pull and push (⇧⌘B)")
                    .disabled(!branchesAvailable)
                }
            }.disabled(writing)
        }.buttonStyle(.borderless)
    }

    @ViewBuilder private var status: some View {
        if let actionFailure {
            HStack(alignment: .top, spacing: 8) {
                Image(systemName: "exclamationmark.triangle").foregroundStyle(Reading.danger)
                ScrollView {
                    Text(verbatim: actionFailure).textSelection(.enabled)
                        .frame(maxWidth: .infinity, alignment: .leading)
                }.frame(maxHeight: 60)
                Button("Dismiss Git error", systemImage: "xmark") { self.actionFailure = nil }
                    .labelStyle(.iconOnly).buttonStyle(.borderless)
            }.padding(8).background(Reading.removeBg)
            Divider()
        } else if let receipt {
            HStack {
                Label(receipt.isEmpty ? "Committed locally" : "Committed \(receipt.prefix(8)) locally",
                      systemImage: "checkmark.circle.fill").foregroundStyle(Reading.pass)
                if !receipt.isEmpty {
                    Button("View commit") { comparison = .commit(receipt); self.receipt = nil }.buttonStyle(.link)
                }
                Spacer()
                Button("Dismiss commit confirmation", systemImage: "xmark") { self.receipt = nil }
                    .labelStyle(.iconOnly).buttonStyle(.borderless)
            }.padding(8)
            Divider()
        }
        if let restriction {
            notice(restriction, icon: "lock")
        } else if review?.truncated == true {
            notice("Only the first 2,000 paths are shown.", icon: "info.circle")
        } else if split && store.hasGitDrafts(folder) {
            notice("Save or close unsaved project drafts in all windows before staging or committing.", icon: "lock")
        }
        if review?.historyIncomplete == true { notice("Some history is unavailable.", icon: "info.circle") }
        if !query.paused && query.local && !comparison.historical && (projectWatch == .manual || linkedWatch == .manual) {
            notice("Live updates are unavailable. Refresh to see changes.", icon: "arrow.clockwise")
        }
    }

    private func notice(_ text: String, icon: String) -> some View {
        Label(text, systemImage: icon).foregroundStyle(Reading.secondary).font(.callout)
            .frame(maxWidth: .infinity, alignment: .leading).padding(8)
    }

    private var sidebar: some View {
        VStack(spacing: 0) {
            if !comparison.historical {
                DisclosureGroup("Current project changes", isExpanded: $activity) {
                    ScrollView {
                        VStack(alignment: .leading, spacing: 4) {
                            Text("May include earlier work and edits by others, even in files the agent touched.")
                            if let run = store.detail?.lastRun, run.folder.pathBytes == folder.pathBytes {
                                if run.paths.isEmpty { Text("Last run · no direct writes or edits recorded.") }
                                else {
                                    Text("Last run · direct writes and edits (\(run.paths.count))")
                                    Text(verbatim: run.paths.joined(separator: "\n")).readingCode().textSelection(.enabled)
                                }
                                if run.partial { Text("The list is incomplete. Shell activity and some paths may be missing.") }
                            }
                        }.frame(maxWidth: .infinity, alignment: .leading)
                    }.frame(maxHeight: 100)
                }.font(.callout).padding(8)
            }
            if compact, let current {
                Button("View patch", systemImage: "chevron.right") { page = .patch }
                    .help(current.displayPath).fixtureTarget("viewPatch")
            }
            if compact && rows.isEmpty && !comparison.historical {
                detail.frame(maxWidth: .infinity, maxHeight: .infinity)
            } else {
                fileList
            }
            if let failure, compact && !rows.isEmpty { notice(failure, icon: "exclamationmark.triangle") }
            if !comparison.historical && !split && rows.count >= 2000 {
                Text("First 2,000 paths shown").font(.caption).padding(8)
            }
        }
    }

    private var fileList: some View {
        List(selection: Binding(get: { selected }, set: { value in
            selected = value
            if compact && value != nil { page = .patch }
        })) {
            if split {
                let conflicts = rows.filter { $0.scope == .conflict }
                if !conflicts.isEmpty { section("Conflicts", conflicts) }
                section("Staged", staged)
                section("Unstaged", rows.filter { $0.scope == .unstaged })
            } else {
                section("Files", rows)
            }
        }.listStyle(.sidebar).disabled(writing)
    }

    private func section(_ title: String, _ files: [GitChange]) -> some View {
        Section("\(title) (\(files.count))") {
            if files.isEmpty {
                Text("None").foregroundStyle(.secondary).font(.callout).selectionDisabled()
            }
            ForEach(files) { file in
                HStack(spacing: 7) {
                    Text(verbatim: file.code).font(.system(.callout, design: .monospaced, weight: .semibold))
                        .frame(minWidth: split ? 15 : 22).foregroundStyle(.secondary)
                    Text(verbatim: file.displayPath).lineLimit(1).truncationMode(.middle)
                }
                .help(file.displayPath).tag(file.id)
                .accessibilityLabel("\(title), \(scope(file)), \(file.displayPath), \(file.code)")
            }
        }
    }

    private func scope(_ file: GitChange) -> String {
        if let sides = comparison.sides(for: file.scope) {
            return "\(sides.old) → \(sides.new)"
        }
        return file.scope == .conflict ? "Unmerged" : "Server changes"
    }

    @ViewBuilder private var detail: some View {
        if staleRoot {
            ContentUnavailableView("Project folder changed", systemImage: "exclamationmark.triangle",
                                   description: Text("Restore the original folder and refresh, or verify the project and reopen Changes."))
        } else if let failure {
            ContentUnavailableView("Cannot show changes", systemImage: "exclamationmark.triangle",
                                   description: Text(failure))
        } else if review == nil || loaded?.selection != selected {
            ProgressView("Reading changes…")
        } else if let current {
            VStack(alignment: .leading, spacing: 0) {
                VStack(alignment: .leading, spacing: 4) {
                    Text(verbatim: current.displayPath).font(.headline).lineLimit(1).truncationMode(.middle)
                        .help(current.displayPath).textSelection(.enabled)
                    HStack(spacing: 8) {
                        Text(verbatim: scope(current)).foregroundStyle(Reading.secondary).font(.callout)
                            .lineLimit(1).truncationMode(.middle).help(scope(current))
                        Spacer(minLength: 0)
                        if split && (current.scope == .unstaged || current.scope == .staged) {
                            let stage = current.scope == .unstaged
                            Button(stage ? "Stage File" : "Unstage File", systemImage: stage ? "plus" : "minus") {
                                prepare(.toggle(current))
                            }
                            .fixtureTarget(stage ? "stage" : "unstage")
                            .keyboardShortcut(stage ? "a" : "u", modifiers: [.command, .control])
                            .disabled(!canWrite || !current.canToggle)
                            .help(stage ? "Stage the full saved file (⌃⌘A). Git filters may run." :
                                    "Remove this path from the next commit (⌃⌘U). Keep the file on disk.")
                        }
                    }
                }.padding(8)
                Divider()
                if current.scope == .unstaged && !current.canToggle {
                    notice("Only regular project files and deletions can be staged.", icon: "lock")
                }
                if split && rows.contains(where: { $0.id.path == current.id.path && $0.scope != current.scope }) {
                    notice(current.scope == .staged
                           ? "Unstaging removes the staged version and keeps the copy on disk."
                           : "Staging replaces the staged version with the full copy on disk.",
                           icon: "square.stack")
                }
                if let warning = review?.warning, !warning.isEmpty {
                    ContentUnavailableView("Preview unavailable", systemImage: "doc", description: Text(warning))
                } else if let raw = review?.patch, !raw.isEmpty, let visit {
                    GitPatchView(store: store, file: current, comparison: comparison, patch: patch, raw: raw,
                                 visit: visit, canReference: !standalone && store.canInsertReference && repository != nil)
                        .id(current.id)
                } else {
                    ContentUnavailableView("No patch available", systemImage: "doc.text",
                                           description: Text(current.displayPath))
                }
            }
        } else if clean {
            ViewThatFits(in: .vertical) {
                VStack(spacing: 0) {
                    QuietScene(.desk, small: compact)
                    noChanges
                }
                noChanges
            }
        } else if rows.isEmpty && !comparison.historical && review?.clean != true {
            Text("Review incomplete").font(.headline).accessibilityAddTraits(.isHeader)
        } else {
            ContentUnavailableView(rows.isEmpty ? "No changes" : "Select a file",
                                   systemImage: rows.isEmpty ? "checkmark.circle" : "doc.text")
        }
    }

    private var noChanges: some View {
        Text("No changes").font(.headline).accessibilityAddTraits(.isHeader)
    }

    private var composer: some View {
        VStack(alignment: .leading, spacing: 8) {
            Text("Staged files (\(staged.count))").font(.headline).monospacedDigit()
            List(staged) { file in
                Text(verbatim: file.displayPath).help(file.displayPath).lineLimit(1).truncationMode(.middle)
            }.listStyle(.plain)
            Divider()
            Text("Commit message").font(.headline)
            PromptEditor(text: message, focus: commitFocus, files: { _ in }, command: { _ in false },
                         send: { prepare(.commit(store.commitMessage)) }, label: "Commit message", drop: { _ in })
                .frame(minHeight: 54, maxHeight: 120)
                .padding(8).background(Reading.surface)
                .overlay(RoundedRectangle(cornerRadius: 6).stroke(commitFocus.focused ? Color.accentColor : Reading.control))
                .disabled(writing)
            if store.commitMessage.utf8.count > 32768 {
                Text("Shorten the message to 32 KiB or less.").foregroundStyle(Reading.attention).font(.callout)
            } else {
                Text("All staged files will be included. Unstaged changes stay on disk.")
                    .font(.callout).foregroundStyle(Reading.secondary)
            }
            HStack {
                if !store.commitMessage.isEmpty {
                    Button("Discard message…") { discard = true }.disabled(writing)
                        .confirmationDialog("Discard this commit message?", isPresented: $discard) {
                            Button("Discard", role: .destructive) { store.commitMessage = "" }
                        }
                }
                Spacer()
                Button("Review Commit…") { prepare(.commit(store.commitMessage)) }
                    .fixtureTarget("reviewCommit")
                    .buttonStyle(.borderedProminent)
                    .disabled(!canWrite || staged.isEmpty || !GitRequest.validMessage(store.commitMessage))
                    .help("Review staged files and message (⌘Return)")
            }
        }.padding(12)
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
                    page = .files
                    receipt = oid
                }
                actionFailure = nil
            } catch {
                receipt = nil
                actionFailure = error is CancellationError ? "Git cancelled. Review the refreshed changes." : error.localizedDescription
            }
            if active { reload += 1 } else { close() }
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
            if review?.patch.utf8.elementsEqual(result.patch.utf8) != true || review?.patchTruncated != result.patchTruncated {
                patch = GitPatch(result.patch, incomplete: result.patchTruncated == true)
            }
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
            if case ClientError.expired = error { store.refresh(); close() }
        }
        loaded = request
    }
}

private struct CommitReview: View {
    let request: GitRequest
    let submit: (GitRequest) -> Void
    @FocusState private var cancelFocused: Bool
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
            if !specifyIdentity {
                Text("Author and committer follow this repository’s Git identity settings.")
                    .font(.callout).foregroundStyle(.secondary)
            }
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
                Button("Cancel") { dismiss() }.keyboardShortcut(.cancelAction).focused($cancelFocused)
                Button("Commit") {
                    var confirmed = request
                    if specifyIdentity { confirmed.identity = identity }
                    submit(confirmed)
                }
                .disabled(specifyIdentity && !identity.valid)
                .buttonStyle(.borderedProminent)
            }
        }.padding(20).frame(width: 510).onAppear { cancelFocused = true }
    }
}
