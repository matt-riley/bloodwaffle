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
                    case .paragraph(let value): paragraph(value, at: index)
                    case .table(let grid): table(grid)
                    case .plain(let text): prose(Text(verbatim: text))
                    }
                }.fixtureTarget("markdown-\(index)")
            }
        }
        .textSelection(.enabled)
        .foregroundStyle(Reading.text)
        .tint(Reading.link)
        .environment(\.openURL, OpenURLAction { url in
            // The parser drops every other scheme, so only a label made here
            // can carry this one. It holds a position, never model text.
            if url.scheme == Self.evidenceScheme {
                if let evidence, let index = Int(url.lastPathComponent), blocks.indices.contains(index),
                   case .paragraph(let value) = blocks[index], let finding = ReviewFinding(value) {
                    evidence(finding.evidence)
                }
                return .handled
            }
            return NativeMarkdown.canOpen(url) ? .systemAction : .discarded
        })
    }

    @ViewBuilder private func prose(_ text: Text) -> some View {
        if document {
            text.font(.system(size: documentSize * textSize.scale))
                .lineSpacing(6 * textSize.scale)
        } else { text.readingProse() }
    }

    private static let evidenceScheme = "bloodwaffle-evidence"

    private func paragraph(_ value: Paragraph, at index: Int) -> some View {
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
            } else {
                prose(Text(inline(value, at: index)))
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
        .accessibilityElement(children: value.code ? .contain : .combine)
    }

    private func inline(_ value: Paragraph, at index: Int) -> AttributedString {
        let text = value.text
        var result = text
        for run in text.runs where run.inlinePresentationIntent?.contains(.code) == true && run.link == nil {
            result[run.range].foregroundColor = Reading.syntaxName
        }
        if evidence != nil, let finding = ReviewFinding(value) {
            result[finding.label].foregroundColor = switch finding.severity {
            case .high: Reading.danger
            case .medium: Reading.attention
            case .low: Reading.secondary
            }
            result[finding.reference].foregroundColor = Reading.link
            result[finding.reference].underlineStyle = .single
            result[finding.reference].link = URL(string: Self.evidenceScheme + ":/\(index)")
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
