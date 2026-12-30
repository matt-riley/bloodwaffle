import SwiftUI
import WaffleCore

struct ProjectFileEditor: View {
    let store: WorkspaceStore
    @Bindable var editor: EditorTabs
    var visible = true
    @State private var compact = false
    @AppStorage("VimMotions") private var vim = false
    @State private var discard: [EditorTab] = []
    @State private var closingAll = false
    @State private var lastWarning: String?

    var body: some View {
        let tab = editor.active
        VStack(spacing: 0) {
            toolbar.padding(.horizontal, 10).frame(height: 36)
            Divider()
            RestoreNotice(store: store)
            EditorTabStrip(editor: editor, close: close)
            Divider()
            EditorSplit(editor: editor, compact: compact, changed: { store.workspaceChanged?() }) {
                pane(editor.left)
            } right: {
                if editor.split {
                    if let right = editor.right {
                        pane(right, isRight: true)
                    } else {
                        ContentUnavailableView("Open a second file", systemImage: "rectangle.split.2x1",
                                               description: Text("Use Quick Open (⌘P) or Search project (⇧⌘F)."))
                            .frame(maxWidth: .infinity, maxHeight: .infinity)
                    }
                }
            }.frame(maxWidth: .infinity, maxHeight: .infinity)
            Divider()
            footer(tab).padding(.horizontal, 10).frame(height: 36)
        }
        .onGeometryChange(for: Bool.self) { $0.size.width < WorkspaceGeometry.minimumSplit } action: {
            compact = $0
        }
        .disabled(editor.saving || store.reviewingClose || !visible)
        .task(id: visible) {
            guard visible else { return }
            // The outgoing work surface must release its responder and the
            // split must unhide the active host before dispatching focus.
            await Task.yield()
            guard !Task.isCancelled else { return }
            editor.focusActive()
            announceWarning(editor.active)
        }
        .onChange(of: tab.id) { announceWarning(editor.active) }
        .onChange(of: warning(tab), initial: true) { announceWarning(tab) }
        .onChange(of: editor.focusID) { store.workspaceChanged?() }
        .onChange(of: editor.split) { store.workspaceChanged?() }
        .onChange(of: tab.position) { store.workspaceChanged?() }
        .onChange(of: store.closeTabRequest) {
            if visible && !editor.saving && editor.review == nil { close(editor.active) }
        }
        .sheet(item: $editor.review, onDismiss: editor.focusActive) { review in
            MergeReview(store: store, review: review)
        }
        .alert(discard.count > 1 ? "Save changes to \(discard.count) files?" : "Save changes before closing?",
               isPresented: Binding(get: { !discard.isEmpty }, set: { if !$0 { discard = [] } }),
               presenting: discard) { tabs in
            Button(closingAll ? "Save All and Close" : "Save and Close") {
                let all = closingAll
                Task {
                    guard let first = tabs.first else { return }
                    if !all { editor.select(first) }
                    await editor.save(store, all: all)
                    guard !tabs.contains(where: \.dirty) else { return }
                    if all { closeEditor() } else { remove(first) }
                }
            }.disabled(!tabs.allSatisfy { $0.canSave(store) })
            Button("Keep editing", role: .cancel) {}
            Button(closingAll ? "Discard and close editor" : "Discard", role: .destructive) {
                if closingAll { closeEditor() }
                else if let first = tabs.first { remove(first) }
            }
        } message: { tabs in
            Text(verbatim: tabs.map(\.path).joined(separator: "\n"))
        }
    }

    private var toolbar: some View {
        HStack(spacing: 10) {
            Button { editor.travel(backwards: true) } label: { Image(systemName: "chevron.left") }
                .disabled(!editor.canGoBack).accessibilityLabel("Go back").help("Go back (⌘[)")
            Button { editor.travel(backwards: false) } label: { Image(systemName: "chevron.right") }
                .disabled(!editor.canGoForward).accessibilityLabel("Go forward").help("Go forward (⌘])")
            Divider().frame(height: 18)
            Button { store.projectSearch = .files } label: { Image(systemName: "doc.text.magnifyingglass") }
                .disabled(!store.canSearchProject || store.busy)
                .accessibilityLabel("Quick Open").help("Quick Open (⌘P)")
            Button { store.projectSearch = .text } label: { Image(systemName: "magnifyingglass") }
                .disabled(!store.canSearchProject || store.busy)
                .accessibilityLabel("Search project").help("Search project (⇧⌘F)")
            Button { store.openChanges() } label: { Image(systemName: "arrow.triangle.branch") }
                .disabled(store.offline != nil || store.detail?.canReview != true || store.gitBusy)
                .accessibilityLabel("Changes").help("Changes (⇧⌘G)")
            Button { Task { await editor.checkFiles(store) } } label: { Image(systemName: "arrow.clockwise") }
                .help("Check open files (⌘R)").accessibilityLabel("Check open files")
            Divider().frame(height: 18)
            Button { editor.toggleSplit() } label: {
                Image(systemName: editor.split ? "rectangle" : "rectangle.split.2x1")
            }
            .keyboardShortcut("\\").accessibilityLabel(editor.split ? "Join panes" : "Split editor")
            .help(Text(verbatim: editor.split ? "Join panes (⌘\\)" : "Split editor (⌘\\)"))
            if editor.right != nil {
                Button(action: editor.focusOther) { Image(systemName: "arrow.left.arrow.right") }
                    .keyboardShortcut("\\", modifiers: [.command, .shift])
                    .help(Text(verbatim: "Focus other pane (⇧⌘\\)")).accessibilityLabel("Focus other pane")
            }
            Spacer(minLength: 0)
            Toggle("Vim", isOn: $vim).toggleStyle(.button).help("Use the same motions as the document editor")
        }
        .buttonStyle(.borderless)
    }

    private func warning(_ tab: EditorTab) -> String? {
        if let message = tab.recoveryError { return message }
        if tab.copyOnly { return "The original file is unavailable or read only. Your recovered text is safe here." }
        if let message = tab.diskIssue ?? tab.error ?? store.offline { return message }
        if tab.bytes > ProjectDraft.limit { return "This draft exceeds the 512 KiB limit. Reduce its size to save." }
        if !tab.base.readOnly && !store.canWatch(tab.base) {
            return "This project is no longer available. Copy your draft before closing."
        }
        return nil
    }

    private func announceWarning(_ tab: EditorTab) {
        let message = visible ? warning(tab) : nil
        guard lastWarning != message else { return }
        lastWarning = message
        if let message { AccessibilityNotification.Announcement(tab.path + ". " + message).post() }
    }

    private func copyDraft(_ tab: EditorTab) {
        NSPasteboard.general.clearContents()
        NSPasteboard.general.setString(tab.text, forType: .string)
    }

    private func warningBar(_ tab: EditorTab, message: String) -> some View {
        HStack(spacing: 8) {
            Label(message, systemImage: "exclamationmark.triangle")
                .foregroundStyle(Reading.attention).lineLimit(2).help(message)
            Spacer(minLength: 0)
            if tab.recoveryError != nil {
                Button("Retry") { tab.checkpoint() }
            } else if tab.diskIssue != nil {
                Button("Check Again") { Task { await tab.checkDisk(store) } }
            } else if tab.copyOnly || !store.canWatch(tab.base) {
                Button("Copy Draft") { copyDraft(tab) }
            }
        }
        .font(.callout).padding(.horizontal, 10).padding(.vertical, 6)
        .background(Reading.attentionBg)
    }

    private func pane(_ tab: EditorTab, isRight: Bool = false) -> some View {
        let active = editor.active === tab
        return VStack(spacing: 0) {
            if editor.split {
                Button { editor.select(tab) } label: {
                    HStack(spacing: 6) {
                        Text(isRight ? "Right" : "Left").foregroundStyle(Reading.muted)
                        Text(verbatim: editor.labels[tab.id] ?? tab.path).lineLimit(1).truncationMode(.middle)
                            .fontWeight(active ? .semibold : .regular)
                        Spacer(minLength: 2)
                        if active { Image(systemName: "checkmark") }
                    }
                    .font(.callout).padding(.horizontal, 10).frame(height: 28).contentShape(Rectangle())
                }
                .buttonStyle(.plain).help(tab.base.folder + "/" + tab.path)
                .accessibilityLabel((isRight ? "Right pane, " : "Left pane, ") + tab.path)
                .accessibilityValue(active ? "Active" : "Open")
                Rectangle().fill(active ? Reading.brand : Reading.line).frame(height: 2)
            }
            if let message = warning(tab) { warningBar(tab, message: message) }
            if tab.previous != nil {
                HStack(spacing: 8) {
                    Label("Reloaded from disk", systemImage: "arrow.clockwise").lineLimit(1)
                    Spacer()
                    Button("Review Changes") {
                        editor.select(tab)
                        editor.review = tab.review
                    }.disabled(tab.diskIssue != nil)
                    Button { tab.dismissUpdate() } label: { Image(systemName: "xmark") }
                        .accessibilityLabel("Dismiss file update").buttonStyle(.borderless)
                }.font(.callout).padding(8).background(Color.accentColor.opacity(0.09))
            }
            if let latest = tab.latest {
                VStack(alignment: .leading) {
                    HStack {
                        Text("On disk").bold()
                        Spacer()
                        Button("Show First Difference") {
                            editor.select(tab, jump: tab.showDifference())
                        }.buttonStyle(.link)
                    }
                    EditorTextView(text: .constant(latest.text), vim: false, mode: .constant(""),
                                   focusOnOpen: false, path: tab.path, readOnly: true,
                                   jump: latest.jump, focusOnJump: false)
                        .id(latest.token)
                    HStack(spacing: 8) {
                        if let review = tab.review {
                            Button("Review Merge…") {
                                editor.select(tab)
                                editor.review = review
                            }.buttonStyle(.borderedProminent)
                        }
                        Button("Keep My Draft") {
                            editor.select(tab)
                            tab.acceptDiskBase(token: latest.token)
                        }.help("Use the disk version as the new base. Keep the entire draft without saving.")
                    }.disabled(tab.diskIssue != nil || !store.canSave(tab.base))
                    if tab.review == nil {
                        Text("This older draft has no original text. Merge changes manually before keeping it.")
                            .font(.caption).foregroundStyle(.secondary)
                    }
                    Text("Your draft").bold()
                }.padding(8)
            }
            ProjectEditorHost(tab: tab, editor: editor, vim: vim && !tab.base.readOnly, isRight: isRight, visible: visible)
                .frame(maxWidth: .infinity, maxHeight: .infinity)
        }.frame(maxWidth: .infinity, maxHeight: .infinity)
            .disabled(editor.saving)
    }

    private func footer(_ tab: EditorTab) -> some View {
        let bytes = tab.bytes
        let size = ByteCountFormatter.string(fromByteCount: Int64(bytes), countStyle: .file)
        let language = SourceSyntax(path: tab.path)?.language ?? "Plain text"
        let details = "\(language) · \(tab.base.crlf ? "CRLF" : "LF") · \(bytes) / \(ProjectDraft.limit) bytes"
        return HStack(spacing: 8) {
            if tab.base.readOnly { Image(systemName: "lock").accessibilityLabel("Read only") }
            else if vim {
                Text(tab.mode).font(.system(.caption, design: .monospaced).bold()).foregroundStyle(Reading.running)
                    .help("i insert · Esc normal")
            }
            LineJumpButton(text: tab.text, jump: Binding(get: { nil }, set: { jump in
                if let jump { editor.select(tab, jump: jump) }
            }), position: tab.position)
                .buttonStyle(.borderless).monospacedDigit()
            if let lines = tab.lineCount {
                Text("\(lines) lines").monospacedDigit().foregroundStyle(Reading.muted)
            }
            Spacer(minLength: 0)
            Text(size).foregroundStyle(bytes > ProjectDraft.limit ? Reading.danger : Reading.muted)
                .help(details).accessibilityLabel(details)
            Button {
                closingAll = true
                discard = editor.tabs.filter(\.dirty)
                if discard.isEmpty { closeEditor() }
            } label: { Image(systemName: "xmark.rectangle") }
                .accessibilityLabel("Close Editor").help("Close Editor")
            Button { Task { await editor.save(store, all: true) } } label: {
                Image(systemName: "square.stack")
            }
            .accessibilityLabel("Save All").help("Save All (⌥⌘S)")
            .keyboardShortcut("s", modifiers: [.command, .option])
            .disabled(!editor.tabs.contains(where: { $0.canSave(store) }))
            Button("Save") { Task { await editor.save(store, all: false) } }
                .keyboardShortcut("s").buttonStyle(.borderedProminent).disabled(!tab.canSave(store))
        }.font(.callout).lineLimit(1)
    }

    private func close(_ tab: EditorTab) {
        closingAll = false
        if tab.dirty { discard = [tab] } else { remove(tab) }
    }

    private func closeEditor() {
        if editor.finishRecovery(discard: true) { store.fileEditor = nil }
    }

    private func remove(_ tab: EditorTab) {
        if editor.tabs.count == 1 { closeEditor() }
        else { editor.remove(tab) }
    }
}
