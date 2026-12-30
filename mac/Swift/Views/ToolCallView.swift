import SwiftUI

struct ToolCallView: View {
    @Environment(\.conversationTextSize) private var textSize
    let entry: Entry
    @State private var expanded = false

    private var status: (String, String, Color) {
        if entry.kind != "tool-error" { return ("Completed", "checkmark.circle", Reading.pass) }
        if entry.text.hasPrefix("A person declined") { return ("Declined", "xmark.circle", Reading.secondary) }
        if entry.text.hasPrefix("Blocked.") { return ("Blocked", "hand.raised", Reading.attention) }
        return ("Failed", "exclamationmark.triangle", Reading.danger)
    }

    var body: some View {
        let input = ToolInput.parse(entry.detail)
        let summary = input?.path ?? input?.command ?? input?.query ?? input?.symbol
        VStack(alignment: .leading, spacing: 12) {
            Button {
                expanded.toggle()
            } label: {
                HStack(spacing: 8) {
                    Image(systemName: expanded ? "chevron.down" : "chevron.right")
                        .font(textSize.metadata.bold()).foregroundStyle(Reading.secondary).frame(width: 10)
                    Label(entry.name, systemImage: icon).font(textSize.label)
                    if let summary {
                        Text(verbatim: summary).readingCode()
                            .foregroundStyle(Reading.secondary).lineLimit(1).truncationMode(.middle)
                    }
                    Spacer(minLength: 0)
                    Label(status.0, systemImage: status.1).font(textSize.metadata.weight(.medium))
                        .foregroundStyle(status.2).fixedSize()
                }
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain).accessibilityValue(expanded ? "Expanded" : "Collapsed")
            if expanded {
                if entry.detail.isEmpty && entry.text.isEmpty {
                    Label("Details require machine access.", systemImage: "lock")
                } else {
                    ToolArguments(name: entry.name, raw: entry.detail, input: input)
                    if !entry.text.isEmpty {
                        CodeSection(title: entry.kind == "tool-error" ? "Error" : "Result", text: entry.text)
                        if entry.text.utf8.count >= 51197 {
                            Text("The server may have shortened this result.").font(textSize.metadata)
                        }
                    }
                }
            } else if entry.kind == "tool-error" && !entry.text.isEmpty {
                Text(verbatim: entry.text).readingProse().lineLimit(2).foregroundStyle(Reading.secondary)
            }
        }
        .padding(12).background(Reading.surface, in: RoundedRectangle(cornerRadius: 10))
    }

    private var icon: String {
        switch entry.name {
        case "bash": "terminal"
        case "edit": "pencil"
        case "write": "doc.badge.plus"
        case "read": "doc.text"
        default: "magnifyingglass"
        }
    }
}

struct ToolArguments: View {
    @Environment(\.conversationTextSize) private var textSize
    let name, raw: String
    let input: ToolInput?

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            if let path = input?.path {
                Label(path, systemImage: "doc").readingCode().textSelection(.enabled)
            }
            if let input, name == "edit", !input.replacements.isEmpty {
                DiffView(title: "Requested edits", patch: input.editPatch)
            } else if name == "write", let content = input?.content {
                CodeSection(title: "Full file contents · creates or replaces the file", text: content)
                if content.isEmpty { Text("Empty file").foregroundStyle(Reading.secondary) }
                else if !content.hasSuffix("\n") { Text("No trailing newline").font(textSize.metadata) }
            } else if name == "bash", let command = input?.command {
                CodeSection(title: "Shell command", text: command)
                if let timeout = input?.timeout { Text("Timeout · \(timeout) seconds") }
            } else if !raw.isEmpty {
                CodeSection(title: input == nil ? "Arguments · incomplete or unavailable" : "Arguments", text: raw)
            }
            if input != nil && ["edit", "write", "bash"].contains(name) {
                DisclosureGroup("Raw arguments") {
                    CodeSection(title: "JSON", text: raw)
                }
            }
        }
    }
}

struct CodeSection: View {
    let title, text: String

    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            CodeHeader(title: title, text: text)
            Text(verbatim: text).readingCode().textSelection(.enabled)
                .fixedSize(horizontal: false, vertical: true).frame(maxWidth: .infinity, alignment: .leading)
                .padding(10).background(Reading.subtle, in: RoundedRectangle(cornerRadius: 6))
        }
    }
}

private struct CodeHeader: View {
    @Environment(\.conversationTextSize) private var textSize
    let title, text: String

    var body: some View {
        HStack {
            Text(title).font(textSize.label).foregroundStyle(Reading.secondary)
            Spacer()
            Button {
                NSPasteboard.general.clearContents()
                NSPasteboard.general.setString(text, forType: .string)
            } label: { Image(systemName: "doc.on.doc") }
            .buttonStyle(.borderless).help("Copy \(title)").accessibilityLabel("Copy \(title)")
        }
    }
}

struct DiffView: View {
    let title, patch: String

    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            CodeHeader(title: title, text: patch)
            LazyVStack(alignment: .leading, spacing: 0) {
                ForEach(DiffBlock.blocks(patch)) { block in
                    Text(verbatim: block.text)
                        .readingCode()
                        .textSelection(.enabled).fixedSize(horizontal: false, vertical: true)
                        .foregroundStyle(block.style == .metadata ? Reading.secondary : Reading.text)
                        .padding(.horizontal, 9).padding(.vertical, 2)
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .background(tint(block.style))
                }
            }.background(Reading.subtle).clipShape(RoundedRectangle(cornerRadius: 6))
        }
    }

    private func tint(_ style: DiffBlock.Style) -> Color {
        switch style {
        case .added: Reading.addBg
        case .removed: Reading.removeBg
        case .hunk: Reading.subtle
        default: .clear
        }
    }
}
