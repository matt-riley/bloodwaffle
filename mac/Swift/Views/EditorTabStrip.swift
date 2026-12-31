import SwiftUI
import WaffleCore

struct EditorTabStrip: View {
    let editor: EditorTabs
    let close: (EditorTab) -> Void
    @State private var showing = false
    @FocusState private var queryFocused: Bool
    @State private var query = ""

    var body: some View {
        let labels = editor.labels
        HStack(spacing: 8) {
            ScrollViewReader { proxy in
                ScrollView(.horizontal) {
                    HStack(spacing: 2) {
                        ForEach(editor.tabs) { tab in
                            item(tab, title: labels[tab.id] ?? tab.path).id(tab.id)
                        }
                    }.padding(.horizontal, 6)
                }.scrollIndicators(.hidden)
                    .onChange(of: editor.active.id, initial: true) { proxy.scrollTo(editor.active.id) }
                    .onGeometryChange(for: CGFloat.self) { $0.size.width } action: { _ in
                        proxy.scrollTo(editor.active.id)
                    }
            }
            Button { editor.cycle(-1) } label: { Image(systemName: "chevron.left") }
                .keyboardShortcut("[", modifiers: [.command, .shift])
                .help("Previous tab (⇧⌘[)").accessibilityLabel("Previous tab")
                .disabled(editor.tabs.count < 2)
            Button { editor.cycle(1) } label: { Image(systemName: "chevron.right") }
                .keyboardShortcut("]", modifiers: [.command, .shift])
                .help("Next tab (⇧⌘])").accessibilityLabel("Next tab")
                .disabled(editor.tabs.count < 2)
            Button {
                query = ""
                showing = true
            } label: {
                Image(systemName: "chevron.down")
            }
            .help("Open tabs").accessibilityLabel("Open tabs")
            .popover(isPresented: $showing) { overflow }
        }.buttonStyle(.borderless).padding(.trailing, 12).frame(height: 36)
    }

    private var overflow: some View {
        let matches = editor.tabs.filter { query.isEmpty || $0.path.localizedStandardContains(query) }
        return VStack(spacing: 6) {
            TextField("Filter open files", text: $query).textFieldStyle(.roundedBorder)
                .focused($queryFocused).onAppear { queryFocused = true }
                .onSubmit {
                    if let first = matches.first { showing = false; editor.select(first) }
                }
            if matches.isEmpty { Text("No matches").foregroundStyle(.secondary) }
            List(matches) { tab in
                HStack {
                    Button {
                        showing = false
                        editor.select(tab)
                    } label: {
                        HStack(spacing: 6) {
                            if editor.active === tab { Image(systemName: "checkmark") }
                            if tab.dirty { Image(systemName: "circle.fill").font(.caption2) }
                            Text(verbatim: tab.path).lineLimit(1).truncationMode(.middle)
                            Spacer(minLength: 0)
                        }.contentShape(Rectangle())
                    }
                    .accessibilityLabel(tab.path).accessibilityValue(status(tab))
                    Menu {
                        if editor.active !== tab {
                            Button("Open Beside") { showing = false; editor.openBeside(tab) }
                        }
                        Button("Close Tab") { showing = false; close(tab) }
                    } label: { Image(systemName: "ellipsis") }
                    .menuStyle(.borderlessButton).menuIndicator(.hidden).fixedSize()
                    .accessibilityLabel("Actions for " + tab.path)
                }.buttonStyle(.plain).help(tab.path)
            }
            .listStyle(.plain)
        }.padding(10).frame(width: 350, height: 300)
    }

    private func status(_ tab: EditorTab) -> String {
        let side = editor.left === tab ? "Left pane" : (editor.right === tab ? "Right pane" : "Open")
        let visible = editor.split ? side : "Open"
        let selected = editor.active === tab ? "Active, " : ""
        return selected + visible + (tab.dirty ? ", edited" : "") + (tab.recovered ? ", recovered" : "") + changeStatus(tab)
    }

    private func changeStatus(_ tab: EditorTab) -> String {
        if tab.recoveryError != nil { return ", recovery error" }
        if tab.copyOnly { return ", copy only" }
        if tab.diskIssue != nil { return ", unavailable" }
        if tab.latest != nil { return ", changed on disk" }
        return tab.previous != nil ? ", reloaded" : ""
    }

    private func item(_ tab: EditorTab, title: String) -> some View {
        let selected = editor.active === tab
        let visible = editor.left === tab || editor.right === tab
        return HStack(spacing: 6) {
            Button { editor.select(tab) } label: {
                HStack(spacing: 6) {
                    if tab.dirty { Circle().fill(Color.accentColor).frame(width: 7, height: 7) }
                    if tab.latest != nil || tab.diskIssue != nil || tab.recoveryError != nil || tab.copyOnly {
                        Image(systemName: "exclamationmark.triangle").foregroundStyle(.orange)
                    } else if tab.previous != nil {
                        Image(systemName: "arrow.clockwise").foregroundStyle(Color.accentColor)
                    }
                    Text(verbatim: title).fontWeight(selected ? .semibold : .regular)
                        .lineLimit(1).truncationMode(.middle).frame(maxWidth: 168)
                }.frame(height: 26).contentShape(Rectangle())
            }
            .accessibilityLabel(tab.path)
            .accessibilityValue(status(tab))
            Button { close(tab) } label: {
                Image(systemName: "xmark").font(.caption).frame(width: 24, height: 24).contentShape(Rectangle())
            }.accessibilityLabel("Close \(tab.path)").help("Close tab (⌘W)")
        }
        .buttonStyle(.plain).padding(.leading, 8).padding(.trailing, 4)
        .foregroundStyle(visible ? Color.primary : Color.secondary)
        .background(selected ? Reading.subtle : .clear)
        .overlay(alignment: .bottom) {
            if selected { Rectangle().fill(Reading.brand).frame(height: 2) }
        }
        .help(tab.path)
        .contextMenu {
            if !selected { Button("Open Beside") { editor.openBeside(tab) } }
            Button("Close Tab") { close(tab) }
        }
    }
}
