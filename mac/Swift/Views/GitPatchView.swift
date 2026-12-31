import SwiftUI
import WaffleCore

struct GitPatchView: View {
    let store: WorkspaceStore
    let file: GitChange
    let comparison: GitComparison
    let patch: GitPatch?
    let raw: String
    let visit: UUID
    let canReference: Bool
    @Environment(\.codePasteboard) private var pasteboard
    @Environment(\.conversationTextSize) private var textSize
    @ScaledMetric(relativeTo: .callout) private var codeSize: CGFloat = 13
    @State private var hunk: Int?
    @State private var line: GitPatch.Row.ID?
    @State private var lineHunk: GitPatch.Hunk.ID?
    @State private var showRaw = false
    @State private var showDetails = false
    @State private var message: String?

    private var current: GitPatch.Hunk? {
        guard let patch, patch.hunks.indices.contains(hunk ?? 0) else { return nil }
        return patch.hunks[hunk ?? 0]
    }

    private var selected: GitPatch.Row? {
        guard let current else { return nil }
        if lineHunk == current.id, let line, current.rows.indices.contains(line) { return current.rows[line] }
        return current.rows.first { $0.old == nil || $0.new == nil }
    }

    private var reference: GitReference? {
        guard canReference, let selected else { return nil }
        return GitReference(file: file, comparison: comparison, line: selected, visit: visit)
    }

    var body: some View {
        VStack(spacing: 0) {
            if let patch, !showRaw {
                controls(patch)
                if showDetails {
                    DisclosureGroup("File details", isExpanded: $showDetails) {
                        ScrollView {
                            Text(verbatim: patch.metadata).readingCode().textSelection(.enabled)
                        }.frame(maxHeight: 72)
                    }.padding(8)
                }
                Divider()
                ScrollView {
                    LazyVStack(alignment: .leading, spacing: 0) {
                        ForEach(patch.hunks) { part in
                            section(part)
                        }
                    }.scrollTargetLayout()
                }
                .scrollPosition(id: $hunk, anchor: .top)
                .onChange(of: hunk) {
                    if lineHunk != hunk { line = nil }
                    message = nil
                }
                .onChange(of: raw) {
                    if current == nil { hunk = 0 }
                    line = nil
                    message = nil
                }
            } else {
                if patch != nil {
                    Button("Numbered patch") { showRaw = false }.padding(8)
                }
                ScrollView([.horizontal, .vertical]) {
                    Text(verbatim: raw).readingCode().textSelection(.enabled).padding(12)
                }
            }
        }
        .foregroundStyle(Reading.text)
        .background(Reading.canvas)
    }

    private func controls(_ patch: GitPatch) -> some View {
        HStack(spacing: 8) {
            Button("Previous hunk", systemImage: "chevron.up") { hunk = (hunk ?? 0) - 1 }
                .keyboardShortcut(.upArrow, modifiers: [.command, .option])
                .disabled((hunk ?? 0) == 0).help("Previous hunk (⌥⌘↑)")
            Text("Hunk \((hunk ?? 0) + 1) of \(patch.hunks.count)").monospacedDigit()
                .accessibilityAddTraits(.isHeader)
            Button("Next hunk", systemImage: "chevron.down") { hunk = (hunk ?? 0) + 1 }
                .keyboardShortcut(.downArrow, modifiers: [.command, .option])
                .disabled((hunk ?? 0) >= patch.hunks.count - 1).help("Next hunk (⌥⌘↓)")
            Spacer(minLength: 0)
            if let message { Text(message).foregroundStyle(Reading.secondary).font(.callout) }
            if let selected {
                Button("Copy source line", systemImage: "doc.on.doc") {
                    let board = NSPasteboard(name: pasteboard)
                    board.clearContents()
                    board.setString(selected.source, forType: .string)
                    message = "Copied"
                }.help("Copy selected source line").fixtureTarget("copyPatchLine")
            }
            if let reference {
                Button("Insert reference", systemImage: "text.badge.plus") {
                    if !store.insertReference(reference) { message = "Check your draft" }
                }
                .fixtureTarget("insertReference")
                .accessibilityLabel("Insert reference to \(reference.text) into the prompt")
                .help("Insert \(reference.text) into the current prompt")
            }
            Menu {
                Button("Raw patch") { showRaw = true }
                if !patch.metadata.isEmpty {
                    Button("File details") { showDetails = true }
                }
            } label: { Label("File details", systemImage: "ellipsis.circle") }
            .menuStyle(.borderlessButton).fixedSize()
        }.labelStyle(.iconOnly).buttonStyle(.borderless).padding(8)
    }

    private func section(_ part: GitPatch.Hunk) -> some View {
        let active = current?.id == part.id
        let selectedLine = active ? selected?.id : nil
        return VStack(alignment: .leading, spacing: 0) {
            HStack(spacing: 8) {
                if active { Image(systemName: "arrow.right").accessibilityHidden(true) }
                Text(verbatim: part.heading).readingCode().textSelection(.enabled)
            }
            .foregroundStyle(Reading.link).padding(8)
            .frame(maxWidth: .infinity, alignment: .leading).background(Reading.subtle)
            .accessibilityAddTraits(.isHeader)
            .accessibilityLabel("Hunk \(part.id + 1)\(active ? ", current" : ""), \(part.heading)")
            ScrollView(.horizontal) {
                VStack(alignment: .leading, spacing: 0) {
                    ForEach(part.rows) { row in
                        source(row, active: selectedLine == row.id) {
                            hunk = part.id
                            lineHunk = part.id
                            line = row.id
                            message = nil
                        }
                    }
                }
            }
        }
    }

    private func source(_ row: GitPatch.Row, active: Bool, select: @escaping () -> Void) -> some View {
        let background = row.old == nil ? Reading.addBg : row.new == nil ? Reading.removeBg : Reading.canvas
        return HStack(spacing: 8) {
            Button(action: select) {
                HStack(spacing: 8) {
                    gutter(row.old)
                    gutter(row.new)
                    Text(row.sign).foregroundStyle(row.old == nil ? Reading.pass : Reading.danger)
                }
                .foregroundStyle(Reading.secondary)
            }
            .buttonStyle(.plain)
            .accessibilityLabel("\(row.change), old line \(row.old.map(String.init) ?? "none"), new line \(row.new.map(String.init) ?? "none")")
            .accessibilityAddTraits(active ? .isSelected : [])
            Text(emphasized(row)).textSelection(.enabled).fixedSize()
            if row.missingNewline {
                Image(systemName: "return.left").foregroundStyle(Reading.secondary)
                    .help("No newline at end of file").accessibilityLabel("No newline at end of file")
            }
        }
        .readingCode().padding(.horizontal, 8)
        .frame(maxWidth: .infinity, minHeight: 19 * textSize.scale, alignment: .leading)
        .background(background)
        .overlay(alignment: .leading) {
            if active { Rectangle().fill(Reading.link).frame(width: 3).accessibilityHidden(true) }
        }
    }

    private func gutter(_ number: Int?) -> some View {
        Text(number.map(String.init) ?? "").monospacedDigit()
            .frame(minWidth: 42, alignment: .trailing)
    }

    private func emphasized(_ row: GitPatch.Row) -> AttributedString {
        var result = AttributedString(row.source)
        if let range = row.emphasis, let emphasis = Range(range, in: result) {
            result[emphasis].font = .system(size: codeSize * textSize.scale, weight: .semibold, design: .monospaced)
        }
        return result
    }
}
