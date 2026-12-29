import SwiftUI

struct MarkdownText: View {
    let source: String
    private typealias Paragraph = NativeMarkdown.Paragraph

    var body: some View {
        let blocks = NativeMarkdown(source).blocks
        VStack(alignment: .leading, spacing: 9) {
            ForEach(blocks.indices, id: \.self) { index in
                switch blocks[index] {
                case .paragraph(let value): paragraph(value)
                case .table(let grid): table(grid)
                }
            }
        }
        .textSelection(.enabled)
        .environment(\.openURL, OpenURLAction { NativeMarkdown.canOpen($0) ? .systemAction : .discarded })
    }

    private func paragraph(_ value: Paragraph) -> some View {
        HStack(alignment: .firstTextBaseline, spacing: 7) {
            if value.quoted {
                Capsule().fill(.secondary.opacity(0.5)).frame(width: 3)
                    .accessibilityHidden(true)
            }
            if let marker = value.marker { Text(verbatim: marker).monospacedDigit() }
            if let checked = value.checked {
                Image(systemName: checked ? "checkmark.square.fill" : "square")
                    .foregroundStyle(checked ? Color.accentColor : Color.secondary)
                    .accessibilityLabel(checked ? "Completed" : "Unchecked")
            }
            if value.code {
                ScrollView(.horizontal) {
                    Text(value.text).font(.system(.callout, design: .monospaced)).fixedSize().padding(10)
                }
                .background(.secondary.opacity(0.08), in: RoundedRectangle(cornerRadius: 6))
            } else if let level = value.heading {
                Text(value.text).font(level == 1 ? .title2.bold() : level == 2 ? .title3.bold() : .headline)
                    .accessibilityAddTraits(.isHeader)
            } else {
                Text(value.text).lineSpacing(3)
            }
        }
        .padding(.leading, CGFloat(min(value.depth, 20)) * 18)
        .fixedSize(horizontal: false, vertical: true)
        .accessibilityElement(children: .combine)
    }

    private func table(_ table: NativeMarkdown.Table) -> some View {
        ScrollView(.horizontal) {
            Grid(alignment: .leading, horizontalSpacing: 0, verticalSpacing: 0) {
                ForEach(table.rows.indices, id: \.self) { row in
                    GridRow {
                        ForEach(table.alignments.indices, id: \.self) { column in
                            let text = column < table.rows[row].count ? table.rows[row][column] : AttributedString()
                            let alignment = table.alignments[column]
                            Text(text).fontWeight(row == 0 ? .semibold : .regular)
                                .padding(.horizontal, 10).padding(.vertical, 6)
                                .gridColumnAlignment(alignment == .right ? .trailing : alignment == .center ? .center : .leading)
                        }
                    }
                    .background(.secondary.opacity(row == 0 ? 0.13 : row.isMultiple(of: 2) ? 0.05 : 0))
                    .accessibilityElement(children: .combine)
                }
            }
        }.overlay(RoundedRectangle(cornerRadius: 5).stroke(.quaternary))
    }
}
