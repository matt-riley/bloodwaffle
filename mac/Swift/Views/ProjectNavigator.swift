import SwiftUI
import WaffleCore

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
    @State private var selection = SearchSelection<ProjectSearchID>()
    @State private var loaded: ProjectQuery?
    @State private var partial = false
    @State private var skipped = ""
    @State private var failure: String?
    @State private var opening = false
    @State private var preview: String?
    @State private var refresh = 0

    private struct SearchKey: Equatable { let query: ProjectQuery; let revision: Int }

    private struct Row: Identifiable {
        let path: String
        var hit: ProjectResults.Hit?

        var id: ProjectSearchID { ProjectSearchID(path: path, line: hit?.line) }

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
                                move: move, submit: choose, cancel: { dismiss() })
                    .frame(height: 26).id(query.mode)
                if query.mode == .text {
                    Toggle("Aa", isOn: $query.caseSensitive).help("Match case").accessibilityLabel("Match case")
                    Toggle("Whole word", isOn: $query.wholeWord).help("Whole word").accessibilityLabel("Whole word")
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
                Text(loaded == query ? resultCount : "Searching…")
                Spacer()
                Text("↑ ↓ Select    ↩ Open    Esc Close")
            }.font(.caption).foregroundStyle(.secondary)
        }
        .padding(18).frame(width: 600, height: 420)
        .disabled(opening)
        .onChange(of: active) { if !active { dismiss() } }
        .task(id: SearchKey(query: query, revision: refresh)) {
            let input = query
            await load(input)
            try? await Task.sleep(for: .milliseconds(400))
            guard !Task.isCancelled, active, loaded == input, failure == nil,
                  preview == nil, !opening else { return }
            AccessibilityNotification.Announcement(resultCount + (partial ? ", partial results" : "")).post()
        }
        .onDisappear { visible = false }
    }

    private var resultCount: String {
        if query.mode == .files { return rows.count == 1 ? "1 file" : "\(rows.count) files" }
        return rows.count == 1 ? "1 matching line" : "\(rows.count) matching lines"
    }

    private var results: some View {
        let ids = rows.map(\.id)
        let current = selection.current(in: ids)
        return ScrollViewReader { proxy in
            ScrollView {
                LazyVStack(spacing: 2) {
                    ForEach(rows) { row in
                        Button { choose(row.id) } label: {
                            SearchResultRow(icon: row.hit == nil ? "doc.text" : "text.magnifyingglass",
                                            title: (row.path as NSString).lastPathComponent,
                                            subtitle: row.id.subtitle, snippet: row.hit?.snippet,
                                            match: query.mode == .files ? QuickFile(query.text).query : (query.useRegex ? "" : query.text),
                                            selected: current == row.id)
                        }
                        .buttonStyle(.plain).id(row.id).help(row.label)
                        .accessibilityLabel(Text(verbatim: row.label))
                        .accessibilityAddTraits(current == row.id ? .isSelected : [])
                    }
                }
            }
            .onChange(of: current) { if let current { proxy.scrollTo(current) } }
            .onChange(of: ids, initial: true) {
                selection.markInitial(in: ids)
                if let current { proxy.scrollTo(current) }
            }
        }
    }

    private func load(_ input: ProjectQuery) async {
        guard active else { return }
        if loaded != input { selection = SearchSelection() }
        loaded = nil
        failure = nil
        preview = nil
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
        let ids = rows.map(\.id)
        selection.move(delta, in: ids)
        guard let current = selection.current(in: ids), let index = ids.firstIndex(of: current) else { return }
        // The text field keeps keyboard focus during arrow-key navigation.
        AccessibilityNotification.Announcement("\(index + 1) of \(rows.count), \(rows[index].label)").post()
    }

    private func choose() {
        choose(selection.current(in: rows.map(\.id)))
    }

    private func choose(_ target: ProjectSearchID?) {
        guard !opening, active, query == loaded, let row = rows.first(where: { $0.id == target }) else { return }
        let quick = QuickFile(query.text)
        failure = nil
        opening = true
        Task {
            defer { opening = false }
            do {
                let file = try await store.api.files(id: id, path: row.path, folder: folder, token: row.hit?.token)
                guard active, loaded == query else { return }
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
                guard active, loaded == query else { return }
                failure = error.localizedDescription
                if case ClientError.expired = error { store.refresh() }
            }
        }
    }
}

extension EnvironmentValues {
    @Entry var fixtureHighlight: Color?
}

struct SearchResultRow: View {
    let icon: String
    let title: String
    let subtitle: String
    var snippet: String?
    var shortcut = ""
    var match = ""
    let selected: Bool
    @Environment(\.appearsActive) private var appearsActive
    @Environment(\.fixtureHighlight) private var fixtureHighlight
    @Environment(\.colorScheme) private var scheme

    private var foreground: Color {
        guard selected else { return .primary }
        return Color(nsColor: appearsActive || fixtureHighlight != nil ? .selectedTextColor : .unemphasizedSelectedTextColor)
    }

    private var background: Color {
        guard selected else { return .clear }
        guard appearsActive || fixtureHighlight != nil else { return Color(nsColor: .unemphasizedSelectedTextBackgroundColor) }
        // A custom pale highlight can resolve to mid-grey behind white text in Dark Mode.
        let highlight = fixtureHighlight ?? Color(nsColor: .selectedTextBackgroundColor)
        return highlight.mix(with: Color(nsColor: .textBackgroundColor), by: scheme == .dark ? 0.65 : 0.35)
    }

    private func highlighted(_ content: String) -> Text {
        var literal = AttributedString(content)
        if !match.isEmpty, let range = literal.range(of: match, options: .caseInsensitive) {
            literal[range].inlinePresentationIntent = .stronglyEmphasized
            literal[range].underlineStyle = .single
        }
        return Text(literal)
    }

    var body: some View {
        HStack(spacing: 10) {
            Image(systemName: icon).frame(width: 18).accessibilityHidden(true)
            VStack(alignment: .leading, spacing: 3) {
                highlighted(title).fontWeight(.medium)
                if !subtitle.isEmpty { highlighted(subtitle).font(.caption) }
                if let snippet { highlighted(snippet).font(.system(.body, design: .monospaced)) }
            }.lineLimit(1).truncationMode(.middle)
            Spacer(minLength: 0)
            if !shortcut.isEmpty { Text(verbatim: shortcut).font(.callout) }
        }
        .padding(.horizontal, 10).padding(.vertical, 6)
        .foregroundStyle(foreground)
        .background(background, in: RoundedRectangle(cornerRadius: 6))
        .overlay(alignment: .leading) {
            if selected {
                Capsule().fill(foreground).frame(width: 2)
                    .fixtureTarget(shortcut.isEmpty ? "searchSelection" : "commandSelection")
                    .padding(.vertical, 6).padding(.leading, 3)
                    .accessibilityHidden(true).allowsHitTesting(false)
            }
        }
        .contentShape(Rectangle())
        .help([title, subtitle, snippet ?? ""].filter { !$0.isEmpty }.joined(separator: "\n"))
    }
}

// Route navigation keys through the field editor so arrows move the result
// highlight while text input and composition keep their normal AppKit behavior.
struct NavigationField: NSViewRepresentable {
    @Binding var text: String
    let placeholder: String
    let move: (Int) -> Void
    let submit: () -> Void
    let cancel: () -> Void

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
        if (field.currentEditor() as? NSTextView)?.hasMarkedText() != true && field.stringValue != text {
            field.stringValue = text
        }
    }

    final class Coordinator: NSObject, NSSearchFieldDelegate {
        var parent: NavigationField
        init(_ parent: NavigationField) { self.parent = parent }

        func controlTextDidChange(_ note: Notification) {
            guard let field = note.object as? NSSearchField,
                  (field.currentEditor() as? NSTextView)?.hasMarkedText() != true else { return }
            parent.text = field.stringValue
        }

        func control(_ control: NSControl, textView: NSTextView, doCommandBy selector: Selector) -> Bool {
            guard !textView.hasMarkedText() else { return false }
            switch selector {
            case #selector(NSResponder.moveDown(_:)): parent.move(1)
            case #selector(NSResponder.moveUp(_:)): parent.move(-1)
            case #selector(NSResponder.insertNewline(_:)): parent.submit()
            case #selector(NSResponder.cancelOperation(_:)): parent.cancel()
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
