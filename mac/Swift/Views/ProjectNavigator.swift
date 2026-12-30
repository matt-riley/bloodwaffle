import SwiftUI

struct ProjectNavigationButtons: View {
    let store: WorkspaceStore
    let id: UInt64
    let folder: String
    var draftText: ((String) -> String?)? = nil
    let open: (ProjectDraft) -> Void
    @State private var mode: ProjectSearchMode?

    var body: some View {
        HStack(spacing: 12) {
            if store.detail?.supportsProjectSearch == false {
                Label("Search unavailable", systemImage: "info.circle")
                    .font(.caption).foregroundStyle(.secondary)
                    .help("Quick Open and project search require an updated server. The sidebar filter is still available.")
            }
            Button { mode = .files } label: { Image(systemName: "doc.text.magnifyingglass") }
                .accessibilityLabel("Quick Open").keyboardShortcut("p").help("Quick Open (⌘P)")
            Button { mode = .text } label: { Image(systemName: "magnifyingglass") }
                .accessibilityLabel("Search project").keyboardShortcut("f", modifiers: [.command, .shift])
                .help("Search project (⇧⌘F)")
        }
        .buttonStyle(.borderless)
        .disabled(!store.canSearchProject || store.busy || store.detail?.folder != folder)
        .modifier(ProjectNavigationSheet(store: store, id: id, folder: folder,
                                         draftText: draftText, open: open, mode: $mode))
    }
}

struct ProjectNavigationSheet: ViewModifier {
    let store: WorkspaceStore
    let id: UInt64
    let folder: String
    var draftText: ((String) -> String?)? = nil
    let open: (ProjectDraft) -> Void
    @Binding var mode: ProjectSearchMode?
    @State private var destination: ProjectDraft?

    func body(content: Content) -> some View {
        content
        .onChange(of: store.focusComposer) { mode = nil }
        .onChange(of: store.instance) { destination = nil; mode = nil }
        .onChange(of: store.canSearchProject) { if !store.canSearchProject { destination = nil; mode = nil } }
        .sheet(item: $mode, onDismiss: {
            if let destination {
                self.destination = nil
                if store.canSearchProject && store.selection == id && destination.id == id &&
                    destination.folder.pathBytes == folder.pathBytes && store.detail?.folder.pathBytes == folder.pathBytes {
                    open(destination)
                }
            }
        }) { initial in
            ProjectNavigator(store: store, id: id, folder: folder, instance: store.instance, query: ProjectQuery(mode: initial),
                             draftText: draftText) {
                destination = $0
                mode = nil
            }
        }
    }
}

private struct ProjectNavigator: View {
    let store: WorkspaceStore
    let id: UInt64
    let folder: String
    let instance: String
    @State private var panel = UUID().uuidString
    @State private var visible = true
    @State var query: ProjectQuery
    var draftText: ((String) -> String?)? = nil
    let open: (ProjectDraft) -> Void
    @Environment(\.dismiss) private var dismiss
    @State private var catalog: ProjectResults?
    @State private var rows: [Row] = []
    @State private var selection = 0
    @State private var loaded: ProjectQuery?
    @State private var partial = false
    @State private var skipped = ""
    @State private var failure: String?
    @State private var opening = false
    @State private var preview: String?
    @State private var refresh = 0

    private struct SearchKey: Equatable { let query: ProjectQuery; let revision: Int }

    private struct Row {
        let path: String
        var hit: ProjectResults.Hit?

        var label: String {
            guard let hit else { return path }
            return "\(path), line \(hit.line), \(hit.snippet)"
        }
    }

    private var active: Bool {
        visible && store.canSearchProject && store.selection == id && store.instance == instance &&
            store.detail?.folder.utf8.elementsEqual(folder.utf8) == true
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            HStack {
                Picker("Search in", selection: $query.mode) {
                    Text("Quick Open").tag(ProjectSearchMode.files)
                    Text("Search project").tag(ProjectSearchMode.text)
                }.labelsHidden().pickerStyle(.segmented).fixedSize()
                Spacer()
                Button { catalog = nil; refresh += 1 } label: { Image(systemName: "arrow.clockwise") }
                    .buttonStyle(.borderless).accessibilityLabel("Refresh results").keyboardShortcut("r")
                Button("Cancel") { dismiss() }.keyboardShortcut(.cancelAction)
            }
            HStack {
                NavigationField(text: $query.text,
                                placeholder: query.mode == .files ? "File name or path, optionally :line:column" : "Search project text",
                                move: move, submit: choose)
                    .frame(height: 26).id(query.mode)
                if query.mode == .text {
                    Toggle("Aa", isOn: $query.caseSensitive).help("Match case").accessibilityLabel("Match case")
                    Toggle("Word", isOn: $query.wholeWord).help("Whole word").accessibilityLabel("Whole word")
                    Toggle(".*", isOn: $query.useRegex).help("Regular expression").accessibilityLabel("Regular expression")
                }
            }.toggleStyle(.button)
            Divider()
            if let preview {
                Button("Back to results") { self.preview = nil }
                FilePreview(store: store, id: id, folder: folder, path: preview)
            } else if loaded != query {
                ProgressView().frame(maxWidth: .infinity, maxHeight: .infinity)
            } else if rows.isEmpty {
                let waiting = query.mode == .text && query.text.isEmpty
                ContentUnavailableView(waiting ? "Find text in project files" : "No matches",
                                       systemImage: "magnifyingglass")
            } else {
                results
            }
            if let failure {
                Label(failure, systemImage: "exclamationmark.triangle").foregroundStyle(.orange)
            }
            if partial || !skipped.isEmpty {
                let limit = query.mode == .text && rows.count == 300
                let notice = limit ? "Partial results. Showing the first 300 matching lines. " : "Partial results. "
                Text((partial ? notice : "") + skipped)
                    .foregroundStyle(.secondary).font(.callout)
            }
            HStack {
                if opening { ProgressView().controlSize(.small) }
                if query.mode == .files {
                    Text(rows.count == 1 ? "1 file" : "\(rows.count) files")
                } else {
                    Text(rows.count == 1 ? "1 matching line" : "\(rows.count) matching lines")
                }
                Spacer()
                Text("↑ ↓ Select    ↩ Open    Esc Close")
            }.font(.caption).foregroundStyle(.secondary)
        }
        .padding(18).frame(width: 660, height: 470)
        .disabled(opening)
        .onChange(of: active) { if !active { dismiss() } }
        .task(id: SearchKey(query: query, revision: refresh)) { await load(query) }
        .onDisappear { visible = false }
    }

    private var results: some View {
        ScrollViewReader { proxy in
            ScrollView {
                LazyVStack(spacing: 2) {
                    ForEach(rows.indices, id: \.self) { index in
                        let row = rows[index]
                        Button {
                            selection = index
                            choose()
                        } label: {
                            HStack {
                                Image(systemName: row.hit == nil ? "doc.text" : "text.magnifyingglass")
                                VStack(alignment: .leading, spacing: 3) {
                                    if let hit = row.hit {
                                        Text(verbatim: hit.snippet).font(.system(.body, design: .monospaced))
                                        Text(verbatim: "\(row.path):\(hit.line)").font(.caption).opacity(0.8)
                                    } else {
                                        Text(verbatim: (row.path as NSString).lastPathComponent).fontWeight(.medium)
                                        Text(verbatim: row.path).font(.caption).opacity(0.8)
                                    }
                                }.lineLimit(1).truncationMode(.middle)
                                Spacer(minLength: 0)
                            }
                            .padding(.horizontal, 10).padding(.vertical, 6)
                            .foregroundStyle(selection == index ? Color.white : .primary)
                            .background(selection == index ? Color.accentColor : Color.clear, in: RoundedRectangle(cornerRadius: 6))
                            .contentShape(Rectangle())
                        }.buttonStyle(.plain).id(index).help(row.path)
                            .accessibilityLabel(Text(verbatim: row.label))
                            .accessibilityValue("\(index + 1) of \(rows.count)")
                            .accessibilityAddTraits(selection == index ? .isSelected : [])
                    }
                }
            }
            .onChange(of: selection) { proxy.scrollTo(selection) }
            .onChange(of: loaded) { if !rows.isEmpty { proxy.scrollTo(0, anchor: .top) } }
        }
    }

    private func load(_ input: ProjectQuery) async {
        guard active else { return }
        loaded = nil
        failure = nil
        preview = nil
        selection = 0
        rows = []
        partial = false
        skipped = ""
        do {
            if input.mode == .files {
                if catalog == nil {
                    let result = try await store.api.searchProject(id: id, folder: folder, query: ProjectQuery(mode: .files),
                                                                   panel: panel, instance: instance, activity: store.activity)
                    guard !Task.isCancelled, active, query == input else { return }
                    catalog = result
                }
                if let catalog {
                    rows = QuickFile(input.text).ranked(catalog.files).map { Row(path: $0) }
                    partial = catalog.partial
                }
            } else if !input.text.isEmpty {
                try await Task.sleep(for: .milliseconds(250))
                let result = try await store.api.searchProject(id: id, folder: folder, query: input,
                                                               panel: panel, instance: instance, activity: store.activity)
                guard !Task.isCancelled, active, query == input else { return }
                rows = result.hits.map { Row(path: $0.path, hit: $0) }
                partial = result.partial
                skipped = result.skipped ?? ""
            }
            loaded = input
        } catch {
            guard !Task.isCancelled, active, query == input else { return }
            loaded = input
            failure = error.localizedDescription
            if case ClientError.expired = error { store.refresh() }
        }
    }

    private func move(_ delta: Int) {
        guard active, loaded == query, !rows.isEmpty else { return }
        selection = min(rows.count - 1, max(0, selection + delta))
        // The text field keeps keyboard focus during arrow-key navigation.
        AccessibilityNotification.Announcement("\(selection + 1) of \(rows.count), \(rows[selection].label)").post()
    }

    private func choose() {
        guard !opening, active, query == loaded, rows.indices.contains(selection) else { return }
        let row = rows[selection]
        let quick = QuickFile(query.text)
        failure = nil
        opening = true
        Task {
            defer { opening = false }
            do {
                let file = try await store.api.files(id: id, path: row.path, folder: folder, token: row.hit?.token)
                guard active else { return }
                guard var draft = ProjectDraft(id: id, folder: folder, path: row.path, file: file, allowReadOnly: true) else {
                    preview = row.path
                    return
                }
                let buffer = draftText?(row.path) ?? draft.text
                if let hit = row.hit {
                    guard SourceJump.sameLine(hit.line, in: buffer, and: draft.text) else {
                        throw ClientError.rejected("This line differs in your open draft. Save and refresh, or use Quick Open.")
                    }
                    draft.jump = SourceJump.match(hit, in: buffer)
                    if draft.jump == nil { throw ClientError.rejected("Refresh the search to locate this match.") }
                } else if let line = quick.line {
                    draft.jump = SourceJump.position(line: line, column: quick.column, in: buffer)
                    if draft.jump == nil { throw ClientError.rejected("Line or column outside the file.") }
                }
                open(draft)
            } catch {
                failure = error.localizedDescription
                if case ClientError.expired = error { store.refresh() }
            }
        }
    }
}

// Route navigation keys through the field editor so arrows move the result
// highlight while text input and composition keep their normal AppKit behavior.
private struct NavigationField: NSViewRepresentable {
    @Binding var text: String
    let placeholder: String
    let move: (Int) -> Void
    let submit: () -> Void

    func makeCoordinator() -> Coordinator { Coordinator(self) }

    func makeNSView(context: Context) -> NSSearchField {
        let field = NSSearchField()
        field.delegate = context.coordinator
        field.placeholderString = placeholder
        field.setAccessibilityLabel(placeholder)
        DispatchQueue.main.async { field.window?.makeFirstResponder(field) }
        return field
    }

    func updateNSView(_ field: NSSearchField, context: Context) {
        context.coordinator.parent = self
        if field.stringValue != text { field.stringValue = text }
    }

    final class Coordinator: NSObject, NSSearchFieldDelegate {
        var parent: NavigationField
        init(_ parent: NavigationField) { self.parent = parent }

        func controlTextDidChange(_ note: Notification) {
            if let field = note.object as? NSSearchField { parent.text = field.stringValue }
        }

        func control(_ control: NSControl, textView: NSTextView, doCommandBy selector: Selector) -> Bool {
            guard !textView.hasMarkedText() else { return false }
            switch selector {
            case #selector(NSResponder.moveDown(_:)): parent.move(1)
            case #selector(NSResponder.moveUp(_:)): parent.move(-1)
            case #selector(NSResponder.insertNewline(_:)): parent.submit()
            default: return false
            }
            return true
        }
    }
}

struct LineJumpButton: View {
    let text: String
    @Binding var jump: SourceJump?
    var position: String?
    @State private var showing = false
    @State private var input = ""
    @FocusState private var focused: Bool

    private var target: SourceJump? {
        let parts = input.split(separator: ":", omittingEmptySubsequences: false)
        guard let first = parts.first, let line = Int(first), parts.count <= 2 else { return nil }
        let column = parts.count == 1 ? 1 : Int(parts[1]) ?? 0
        return SourceJump.position(line: line, column: column, in: text)
    }

    private func go() {
        guard let target else { return }
        showing = false
        jump = target
    }

    var body: some View {
        Button {
            input = ""
            showing = true
        } label: {
            if let position { Text(position).monospacedDigit() }
            else { Image(systemName: "number") }
        }
        .keyboardShortcut("g", modifiers: .control).help("Go to line (⌃G)").accessibilityLabel("Go to line")
        .accessibilityValue(position ?? "")
        .popover(isPresented: $showing) {
            VStack(alignment: .leading, spacing: 10) {
                Text("Go to line").font(.headline)
                TextField("Line or line:column", text: $input).focused($focused)
                    .onSubmit { go() }
                let valid = target != nil
                HStack {
                    if !input.isEmpty && !valid { Text("Invalid position").foregroundStyle(.secondary) }
                    Spacer()
                    Button("Go", action: go).disabled(!valid)
                }
            }.padding(14).frame(width: 230).onAppear { focused = true }
        }
    }
}
