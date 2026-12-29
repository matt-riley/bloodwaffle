import SwiftUI

struct ProjectFileEditor: View {
    let store: WorkspaceStore
    @Bindable var editor: EditorTabs
    @AppStorage("VimMotions") private var vim = false
    @State private var discard: [EditorTab] = []
    @State private var closingAll = false

    var body: some View {
        let tab = editor.active
        VStack(spacing: 0) {
            toolbar(tab).padding(.horizontal, 16).frame(height: 46)
            Divider()
            PendingToolReview(store: store)
            RestoreNotice(store: store)
            EditorTabStrip(editor: editor, close: close)
            Divider()
            EditorSplit(editor: editor, changed: { store.workspaceChanged?() }) {
                pane(editor.left)
            } right: {
                if editor.split {
                    if let right = editor.right {
                        pane(right, isRight: true)
                    } else {
                        ContentUnavailableView("Open a second file", systemImage: "rectangle.split.2x1",
                                               description: Text("Use Quick Open (⌘P) or Search project (⇧⌘F)."))
                            .frame(minWidth: 285, maxWidth: .infinity, maxHeight: .infinity)
                    }
                }
            }.frame(maxWidth: .infinity, maxHeight: .infinity)
            Divider()
            if let warning = tab.recoveryError {
                HStack {
                    Label(warning, systemImage: "exclamationmark.triangle").foregroundStyle(.orange)
                    Button("Retry") { tab.checkpoint() }
                }.padding(.top, 8)
            } else if tab.copyOnly {
                HStack {
                    Text("The original file is unavailable or read only. Your recovered text is safe here.")
                    Button("Copy Draft") {
                        NSPasteboard.general.clearContents()
                        NSPasteboard.general.setString(tab.text, forType: .string)
                    }
                }.padding(.top, 8)
            } else if let warning = tab.diskIssue {
                HStack {
                    Label(warning, systemImage: "exclamationmark.triangle").foregroundStyle(.orange)
                    Button("Check Again") { Task { await tab.checkDisk(store) } }
                }.padding(.top, 8)
            } else if let warning = tab.error ?? store.offline {
                Label(warning, systemImage: "exclamationmark.triangle").foregroundStyle(.orange).padding(.top, 8)
            } else if !tab.base.readOnly && !store.canSave(tab.base) && !editor.saving {
                Text("This project is no longer available. Copy your draft before closing.").padding(.top, 8)
            }
            footer(tab).padding(.horizontal, 16).frame(height: 48)
        }
        .frame(minWidth: editor.split ? 940 : 760, idealWidth: 990, minHeight: 460, idealHeight: 640)
        .disabled(editor.saving || store.reviewingClose)
        .interactiveDismissDisabled()
        .onChange(of: editor.focusID) { store.workspaceChanged?() }
        .onChange(of: editor.split) { store.workspaceChanged?() }
        .onChange(of: tab.position) { store.workspaceChanged?() }
        .onChange(of: store.closeTabRequest) { if !editor.saving && editor.review == nil { close(tab) } }
        .sheet(item: $editor.review) { review in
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

    private func toolbar(_ tab: EditorTab) -> some View {
        HStack(spacing: 14) {
            Group {
                Button { editor.travel(backwards: true) } label: { Image(systemName: "chevron.left") }
                    .keyboardShortcut("[").disabled(!editor.canGoBack)
                    .accessibilityLabel("Go back").help("Go back (⌘[)")
                Button { editor.travel(backwards: false) } label: { Image(systemName: "chevron.right") }
                    .keyboardShortcut("]").disabled(!editor.canGoForward)
                    .accessibilityLabel("Go forward").help("Go forward (⌘])")
            }.buttonStyle(.borderless)
            ProjectNavigationButtons(store: store, id: tab.base.id, folder: tab.base.folder,
                                     draftText: { path in editor.tabs.first { $0.path.pathBytes == path.pathBytes && $0.dirty }?.text },
                                     open: editor.open)
            ChangesButton(store: store, id: tab.base.id, folder: tab.base.folder)
                .labelStyle(.iconOnly)
            Divider().frame(height: 18)
            Button { Task { await editor.checkFiles(store) } } label: {
                Image(systemName: "arrow.clockwise")
            }.buttonStyle(.borderless).keyboardShortcut("r")
                .help("Check open files for changes (⌘R)").accessibilityLabel("Check open files")
            Button { editor.toggleSplit() } label: {
                Label(editor.split ? "Join" : "Split", systemImage: editor.split ? "rectangle" : "rectangle.split.2x1")
            }.buttonStyle(.borderless).keyboardShortcut("\\").help(Text(verbatim: "Toggle split editor (⌘\\)"))
            if editor.right != nil {
                Button(action: editor.focusOther) {
                    Image(systemName: "arrow.left.arrow.right")
                }.buttonStyle(.borderless).keyboardShortcut("\\", modifiers: [.command, .shift])
                    .help(Text(verbatim: "Focus other pane (⇧⌘\\)")).accessibilityLabel("Focus other pane")
            }
            Spacer()
            LineJumpButton(text: tab.text, jump: Binding(get: { nil }, set: { jump in
                if let jump { editor.select(tab, jump: jump) }
            }), position: tab.position)
            Toggle("Vim", isOn: $vim).toggleStyle(.button).help("Use the same motions as the document editor")
        }
    }

    private func pane(_ tab: EditorTab, isRight: Bool = false) -> some View {
        let active = editor.active === tab
        return VStack(spacing: 0) {
            Button { editor.select(tab) } label: {
                HStack(spacing: 6) {
                    Image(systemName: tab.base.readOnly ? "lock" : "doc.text")
                    Text(verbatim: tab.path).lineLimit(1).truncationMode(.middle)
                    Spacer(minLength: 2)
                    if tab.recovered { Label("Recovered", systemImage: "clock.arrow.circlepath") }
                    else if tab.dirty { Text("Edited") }
                    else if tab.saved { Label("Saved", systemImage: "checkmark") }
                }
                .font(.callout).foregroundStyle(active ? Color.primary : Color.secondary)
                .padding(.horizontal, 12).frame(height: 30).contentShape(Rectangle())
            }.buttonStyle(.plain).help(tab.base.folder + "/" + tab.path)
            Rectangle().fill(active ? Color.accentColor : Color.secondary.opacity(0.15)).frame(height: 2)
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
            ProjectEditorHost(tab: tab, editor: editor, vim: vim && !tab.base.readOnly, isRight: isRight)
                .frame(maxWidth: .infinity, maxHeight: .infinity)
        }.frame(minWidth: 285, maxWidth: .infinity, maxHeight: .infinity)
            .disabled(editor.saving)
    }

    private func footer(_ tab: EditorTab) -> some View {
        let bytes = tab.bytes
        return HStack(spacing: 12) {
            if tab.base.readOnly { Label("Read only", systemImage: "lock") }
            else if vim {
                Text(tab.mode).font(.system(.caption, design: .monospaced).bold()).foregroundStyle(Color.accentColor)
                    .help("i insert · Esc normal")
            }
            Text(SourceSyntax(path: tab.path)?.language ?? "Plain text").foregroundStyle(.secondary)
            if tab.base.crlf { Text("CRLF").foregroundStyle(.secondary) }
            Text("\(bytes) / 524288 bytes").monospacedDigit()
                .foregroundStyle(bytes > ProjectDraft.limit ? Color.red : Color.secondary)
            Spacer()
            Button("Close Editor") {
                closingAll = true
                discard = editor.tabs.filter(\.dirty)
                if discard.isEmpty { closeEditor() }
            }
            Button("Save All") { Task { await editor.save(store, all: true) } }
                .keyboardShortcut("s", modifiers: [.command, .option])
                .disabled(!editor.tabs.contains(where: { $0.canSave(store) }))
            Button("Save") { Task { await editor.save(store, all: false) } }
                .keyboardShortcut("s").buttonStyle(.borderedProminent).disabled(!tab.canSave(store))
        }.lineLimit(1)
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
