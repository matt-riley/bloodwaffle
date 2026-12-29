import SwiftUI

struct EditorTabStrip: View {
    let editor: EditorTabs
    let close: (EditorTab) -> Void

    var body: some View {
        HStack(spacing: 8) {
            ScrollViewReader { proxy in
                ScrollView(.horizontal) {
                    HStack(spacing: 2) {
                        ForEach(editor.tabs) { tab in
                            item(tab).id(tab.id)
                        }
                    }.padding(.horizontal, 6)
                }.scrollIndicators(.hidden)
                    .onChange(of: editor.active.id, initial: true) { proxy.scrollTo(editor.active.id) }
            }
            Button { editor.cycle(-1) } label: { Image(systemName: "chevron.left") }
                .keyboardShortcut("[", modifiers: [.command, .shift])
                .help("Previous tab (⇧⌘[)").accessibilityLabel("Previous tab")
                .disabled(editor.tabs.count < 2)
            Button { editor.cycle(1) } label: { Image(systemName: "chevron.right") }
                .keyboardShortcut("]", modifiers: [.command, .shift])
                .help("Next tab (⇧⌘])").accessibilityLabel("Next tab")
                .disabled(editor.tabs.count < 2)
            Menu {
                ForEach(editor.tabs) { tab in
                    Button { editor.select(tab) } label: {
                        Label(tab.path, systemImage: tab.dirty ? "circle.fill" : (tab === editor.active ? "checkmark" : "doc.text"))
                    }
                }
            } label: {
                Image(systemName: "chevron.down")
            }.menuStyle(.borderlessButton).menuIndicator(.hidden).fixedSize()
                .help("Open tabs").accessibilityLabel("Open tabs")
        }.buttonStyle(.borderless).padding(.trailing, 12).frame(height: 36)
    }

    private func changeStatus(_ tab: EditorTab) -> String {
        if tab.diskIssue != nil { return ", unavailable" }
        if tab.latest != nil { return ", changed on disk" }
        return tab.previous != nil ? ", reloaded" : ""
    }

    private func item(_ tab: EditorTab) -> some View {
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
                    Text(verbatim: (tab.path as NSString).lastPathComponent)
                        .lineLimit(1).truncationMode(.middle).frame(maxWidth: 168)
                }.frame(height: 26).contentShape(Rectangle())
            }
            .accessibilityLabel(tab.path)
            .accessibilityValue((selected ? "Active" : (visible ? "Visible" : "Open")) + (tab.dirty ? ", edited" : "")
                + (tab.recovered ? ", recovered" : "") + changeStatus(tab))
            Button { close(tab) } label: {
                Image(systemName: "xmark").font(.caption).frame(width: 16, height: 20).contentShape(Rectangle())
            }.accessibilityLabel("Close \(tab.path)").help("Close tab (⌘W)")
        }
        .buttonStyle(.plain).padding(.horizontal, 8)
        .foregroundStyle(visible ? Color.primary : Color.secondary)
        .background(selected ? Color.accentColor.opacity(0.18) : Color.secondary.opacity(visible ? 0.12 : 0.05),
                    in: RoundedRectangle(cornerRadius: 6))
        .help(tab.path)
        .contextMenu {
            if !selected { Button("Open Beside") { editor.openBeside(tab) } }
            Button("Close Tab") { close(tab) }
        }
    }
}
