import SwiftUI
import WaffleCore

struct MarkdownText: View {
    @Environment(\.conversationTextSize) private var textSize
    let source: String
    var streaming = false
    var document = false
    // Agent replies can hold review findings. Other Markdown never does.
    var evidence: ((ReviewFinding.Evidence) -> Void)?
    @ScaledMetric(relativeTo: .body) private var documentSize: CGFloat = 16
    private typealias Paragraph = NativeMarkdown.Paragraph

    var body: some View {
        let blocks = NativeMarkdown(source, streaming: streaming).blocks
        VStack(alignment: .leading, spacing: 12) {
            ForEach(blocks.indices, id: \.self) { index in
                Group {
                    switch blocks[index] {
                    case .paragraph(let value): paragraph(value)
                    case .table(let grid): table(grid)
                    case .plain(let text): prose(Text(verbatim: text))
                    }
                }.fixtureTarget("markdown-\(index)")
            }
        }
        .textSelection(.enabled)
        .foregroundStyle(Reading.text)
        .tint(Reading.link)
        .environment(\.openURL, OpenURLAction { NativeMarkdown.canOpen($0) ? .systemAction : .discarded })
    }

    @ViewBuilder private func prose(_ text: Text) -> some View {
        if document {
            text.font(.system(size: documentSize * textSize.scale))
                .lineSpacing(6 * textSize.scale)
        } else { text.readingProse() }
    }

    // The severity is a word as well as a color. The reference is a button,
    // never a URL, so it can only reach the handler that checks the file.
    private func finding(_ value: ReviewFinding, open: @escaping (ReviewFinding.Evidence) -> Void) -> some View {
        VStack(alignment: .leading, spacing: 2) {
            HStack(alignment: .firstTextBaseline, spacing: 8) {
                Text(value.severity.rawValue).bold().foregroundStyle(
                    value.severity == .high ? Reading.danger : value.severity == .medium ? Reading.attention : Reading.secondary)
                Button { open(value.evidence) } label: {
                    Text(verbatim: value.evidence.text).font(Font.body.monospaced().scaled(by: textSize.scale))
                        .underline().multilineTextAlignment(.leading)
                }
                .buttonStyle(.plain).foregroundStyle(Reading.link)
                .help("Open this line").accessibilityHint("Opens this line in the editor")
                .fixtureTarget("evidence")
            }
            if !value.detail.characters.isEmpty { prose(Text(inline(value.detail))) }
        }
    }

    private func paragraph(_ value: Paragraph) -> some View {
        let report = evidence == nil ? nil : ReviewFinding(value)
        return paragraph(value, report: report)
    }

    private func paragraph(_ value: Paragraph, report: ReviewFinding?) -> some View {
        HStack(alignment: .firstTextBaseline, spacing: 8) {
            if let marker = value.marker { Text(verbatim: marker).monospacedDigit() }
            if let checked = value.checked {
                Image(systemName: checked ? "checkmark.square.fill" : "square")
                    .foregroundStyle(checked ? Reading.pass : Reading.secondary)
                    .accessibilityLabel(checked ? "Completed" : "Unchecked")
            }
            if value.code {
                CodeSection(value)
            } else if let level = value.heading {
                Text(value.text)
                    .font((level == 1 ? Font.title2.bold() : level == 2 ? .title3.bold() : .headline)
                        .scaled(by: textSize.scale))
                    .accessibilityAddTraits(.isHeader)
            } else if let report, let evidence {
                finding(report, open: evidence)
            } else {
                prose(Text(inline(value.text)))
            }
        }
        .fixedSize(horizontal: false, vertical: true)
        .font(Font.body.scaled(by: textSize.scale))
        .padding(.leading, value.quoted ? 11 : 0)
        .overlay(alignment: .topLeading) {
            if value.quoted {
                Capsule().fill(Reading.control).frame(width: 3)
                    .padding(.vertical, 2)
                    .accessibilityHidden(true)
            }
        }
        .padding(.leading, CGFloat(min(value.depth, 20)) * 18)
        .accessibilityElement(children: value.code || report != nil ? .contain : .combine)
    }

    private func inline(_ text: AttributedString) -> AttributedString {
        var result = text
        for run in text.runs where run.inlinePresentationIntent?.contains(.code) == true && run.link == nil {
            result[run.range].foregroundColor = Reading.syntaxName
        }
        return result
    }

    private func table(_ table: NativeMarkdown.Table) -> some View {
        ScrollView(.horizontal) {
            Grid(alignment: .leading, horizontalSpacing: 0, verticalSpacing: 0) {
                ForEach(table.rows.indices, id: \.self) { row in
                    GridRow {
                        ForEach(table.alignments.indices, id: \.self) { column in
                            let text = table.cell(row: row, column: column)
                            let columnAlignment = table.alignments[column]
                            let alignment: Alignment = columnAlignment == .right ? .trailing :
                                columnAlignment == .center ? .center : .leading
                            Group {
                                if text.characters.isEmpty {
                                    // Empty Text has no accessibility element. Keep its place in the row.
                                    Color.clear.frame(height: 18)
                                        .accessibilityElement(children: .ignore)
                                        .accessibilityAddTraits(.isStaticText)
                                } else {
                                    Text(text).readingProse().fontWeight(row == 0 ? .semibold : .regular)
                                }
                            }
                            .padding(.horizontal, 10)
                            .frame(maxWidth: .infinity, minHeight: 18, alignment: alignment)
                            .padding(.vertical, 6)
                            .accessibilityLabel(table.cellLabel(row: row, column: column))
                            .accessibilityAddTraits(row == 0 ? .isHeader : [])
                        }
                    }
                    .background(row == 0 ? Reading.subtle : row.isMultiple(of: 2) ? Reading.surface : Reading.canvas)
                }
            }
            .fixedSize(horizontal: true, vertical: false)
        }.overlay(RoundedRectangle(cornerRadius: 5).stroke(Reading.line))
    }
}
