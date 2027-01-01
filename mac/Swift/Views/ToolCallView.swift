import SwiftUI
import WaffleCore

struct ToolDisclosure: View {
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.conversationTextSize) private var textSize
    let title: String
    var target: String?
    var status: (String, String, Color) = ("Completed", "checkmark.circle", Reading.pass)
    @Binding var expanded: Bool

    var body: some View {
        Button {
            expanded.toggle()
        } label: {
            HStack(spacing: 8) {
                Image(systemName: "chevron.right")
                    .font(textSize.metadata.bold()).foregroundStyle(Reading.secondary).frame(width: 10)
                    .rotationEffect(.degrees(expanded ? 90 : 0))
                    .animation(reduceMotion ? nil : .timingCurve(0.2, 0, 0, 1, duration: 0.16), value: expanded)
                Text(verbatim: title).font(textSize.label).lineLimit(1)
                if let target {
                    Text(verbatim: target).readingCode()
                        .foregroundStyle(Reading.secondary).lineLimit(1).truncationMode(.middle)
                }
                Spacer(minLength: 0)
                Label(status.0, systemImage: status.1).font(textSize.metadata.weight(.medium))
                    .foregroundStyle(status.2).fixedSize()
            }
            .padding(.vertical, 4)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityValue(expanded ? "Expanded" : "Collapsed")
    }
}

struct ToolCallView: View {
    @Environment(\.conversationTextSize) private var textSize
    let entry: Entry
    @Binding var expanded: Bool

    private var status: (String, String, Color) {
        if entry.kind != "tool-error" { return ("Completed", "checkmark.circle", Reading.pass) }
        if entry.name == "review_changes" && entry.text.contains(" unavailable · ") {
            return ("Unavailable", "minus.circle", Reading.attention)
        }
        if entry.text.hasPrefix("A person declined") { return ("Declined", "xmark.circle", Reading.secondary) }
        if entry.text.hasPrefix("Blocked.") { return ("Blocked", "hand.raised", Reading.attention) }
        return ("Failed", "exclamationmark.triangle", Reading.danger)
    }

    var body: some View {
        let input = ToolInput.parse(entry.detail)
        let target = input?.path ?? input?.command ?? input?.query ?? input?.symbol ?? input?.file
        VStack(alignment: .leading, spacing: 8) {
            ToolDisclosure(title: entry.name == "review_changes" ? "Review changes" : entry.name, target: target, status: status, expanded: $expanded)
                .fixtureTarget("tool-\(entry.id)")
            if expanded {
                if entry.detail.isEmpty && entry.text.isEmpty {
                    Label("Details require machine access.", systemImage: "lock")
                } else {
                    if input == nil && ToolInput.isWithheld(entry.detail) {
                        Label("Arguments withheld", systemImage: "lock")
                    } else {
                        ToolArguments(name: entry.name, raw: entry.detail, input: input)
                    }
                    if entry.text.isEmpty {
                        Text("Empty result").font(textSize.metadata).foregroundStyle(Reading.secondary)
                    } else {
                        CodeSection(title: entry.kind == "tool-error" ? "Error" : "Result", text: entry.text)
                            .fixtureTarget("result-\(entry.id)")
                        if entry.text.utf8.count >= 51197 {
                            Text("The server may have shortened this result.").font(textSize.metadata)
                        }
                    }
                }
            } else {
                if entry.kind == "tool-error" && !entry.text.isEmpty {
                    Text(verbatim: entry.text).readingProse().lineLimit(3).foregroundStyle(Reading.secondary)
                        .textSelection(.enabled)
                }
                if let gap = entry.reviewGap {
                    Text(verbatim: gap).readingProse().lineLimit(2).foregroundStyle(Reading.secondary)
                }
                if entry.name == "edit", let input, !input.replacements.isEmpty {
                    Text(verbatim: input.editPatch).readingCode().lineLimit(4)
                        .foregroundStyle(Reading.secondary).textSelection(.enabled)
                }
            }
        }
        .padding(.bottom, 4)
        .overlay(alignment: .bottom) { Reading.line.frame(height: 1) }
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
    private let spans: [SourceSyntax.Span]
    @State private var wrap = false

    init(title: String, text: String) {
        self.title = title
        self.text = text
        spans = []
    }

    init(_ paragraph: NativeMarkdown.Paragraph) {
        title = paragraph.syntax?.language ?? "Code"
        text = paragraph.codeText
        spans = paragraph.highlight
    }

    private var source: AttributedString {
        var result = AttributedString(text)
        for span in spans {
            guard let range = Range(span.range, in: text),
                  let from = AttributedString.Index(range.lowerBound, within: result),
                  let to = AttributedString.Index(range.upperBound, within: result) else { continue }
            result[from..<to].foregroundColor = switch span.style {
            case .keyword: Reading.running
            case .string: Reading.pass
            case .comment: Reading.muted
            case .number: Reading.attention
            case .type, .function, .key: Reading.syntaxName
            }
        }
        return result
    }

    var body: some View {
        let content = Text(source).readingCode().textSelection(.enabled).padding(12)
            .fixtureTarget("codeSource-\(title)")
        VStack(alignment: .leading, spacing: 4) {
            CodeHeader(title: title, text: text, wrap: $wrap)
            Group {
                if wrap {
                    content.fixedSize(horizontal: false, vertical: true)
                } else {
                    ScrollView(.horizontal) { content.fixedSize() }
                        .accessibilityLabel(title)
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(Reading.subtle, in: RoundedRectangle(cornerRadius: 6))
            .fixtureTarget("code-\(title)")
        }
    }
}

private struct CodeHeader: View {
    @Environment(\.conversationTextSize) private var textSize
    let title, text: String
    var wrap: Binding<Bool>?

    var body: some View {
        HStack {
            Text(title).font(textSize.label).foregroundStyle(Reading.secondary)
            Spacer()
            if let wrap {
                Toggle("Wrap", isOn: wrap)
                    .toggleStyle(.button)
                    .accessibilityLabel("Wrap \(title)")
                    .fixtureTarget("wrap-\(title)")
            }
            CopyButton(title: "Copy " + title, text: text, label: "Copy")
                .buttonStyle(.borderless)
                .help("Copy " + title)
                .fixtureTarget("copy-" + title)
        }
        .controlSize(.small)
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
