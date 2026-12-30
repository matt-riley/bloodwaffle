import Foundation

// Foundation supplies the CommonMark/GFM structure, including the actual
// ordinal of the first list item. Rebuild only the safe inline attributes;
// image URLs, HTML instructions and unsupported link schemes never reach UI.
struct NativeMarkdown {
    struct Paragraph {
        var text = AttributedString()
        var heading: Int?
        var marker: String?
        var checked: Bool?
        var depth = 0
        var quoted = false
        var code = false

        var displayText: AttributedString {
            // Foundation terminates each code block with a newline, even for an open fence.
            guard code, text.characters.last == "\n" else { return text }
            return AttributedString(text[text.startIndex..<text.characters.index(before: text.endIndex)])
        }

        mutating func recognizeTask() {
            guard marker != nil else { return }
            let prefix = String(text.characters.prefix(4)).lowercased()
            guard prefix == "[x] " || prefix == "[ ] " else { return }
            checked = prefix == "[x] "
            if marker == "•" { marker = nil }
            text.removeSubrange(text.startIndex..<text.characters.index(text.startIndex, offsetBy: 4))
        }
    }

    struct Table {
        var rows: [[AttributedString]] = []
        let alignments: [PresentationIntent.TableColumn.Alignment]

        func cell(row: Int, column: Int) -> AttributedString {
            let cells = rows[row]
            return column < cells.count ? cells[column] : AttributedString()
        }

        func cellLabel(row: Int, column: Int) -> String {
            let heading = String(cell(row: 0, column: column).characters)
            let name = heading.isEmpty ? "Column \(column + 1)" : heading
            guard row != 0 else { return name }
            let value = String(cell(row: row, column: column).characters)
            return name + ", " + (value.isEmpty ? "Empty" : value)
        }

        mutating func add(_ text: AttributedString, row: Int, column: Int) {
            guard column >= 0, column < alignments.count, row >= 0 else { return }
            while rows.count <= row { rows.append([]) }
            while rows[row].count <= column { rows[row].append(AttributedString()) }
            rows[row][column] += text
        }
    }

    enum Block {
        case paragraph(Paragraph)
        case table(Table)
    }
    let blocks: [Block]

    static func canOpen(_ url: URL) -> Bool {
        switch url.scheme?.lowercased() {
        case "http", "https": url.host?.isEmpty == false && url.user == nil && url.password == nil
        case "mailto": !url.path.isEmpty
        default: false
        }
    }

    init(_ source: String) {
        guard let document = try? AttributedString(markdown: source, options: .init(interpretedSyntax: .full)) else {
            blocks = [.paragraph(Paragraph(text: AttributedString(source)))]
            return
        }
        var result: [Block] = []
        var previous: Int?
        var lastListItem: Int?
        var paragraph = Paragraph()
        var table: Table?
        func flush() {
            if let table { result.append(.table(table)) }
            else if !paragraph.text.characters.isEmpty {
                paragraph.recognizeTask()
                result.append(.paragraph(paragraph))
            }
            paragraph = Paragraph()
            table = nil
        }

        for run in document.runs {
            let components = run.presentationIntent?.components ?? []
            let tableIntent = components.first { if case .table = $0.kind { true } else { false } }
            let key = tableIntent?.identity ?? components.first?.identity ?? -1
            if previous != key {
                flush()
                previous = key
                if let tableIntent, case .table(let columns) = tableIntent.kind {
                    table = Table(alignments: columns.map(\.alignment))
                }
                var item: (Int, Int)?
                for part in components {
                    switch part.kind {
                    case .blockQuote: paragraph.quoted = true
                    case .header(let level): paragraph.heading = level
                    case .codeBlock: paragraph.code = true
                    case .listItem(let ordinal):
                        if item == nil { item = (part.identity, ordinal) }
                        else { paragraph.depth += 1 }
                    case .orderedList, .unorderedList:
                        if let (identity, ordinal) = item, identity != lastListItem {
                            if case .orderedList = part.kind { paragraph.marker = "\(ordinal)." }
                            else { paragraph.marker = "•" }
                            lastListItem = identity
                        }
                    default: break
                    }
                }
            }

            let inline = run.inlinePresentationIntent ?? []
            let lineBreak = inline.contains(.softBreak) || inline.contains(.lineBreak)
            let raw = String(document[run.range].characters)
            var text = AttributedString(lineBreak ? "\n" : raw)
            text.inlinePresentationIntent = inline.intersection([.code, .stronglyEmphasized, .emphasized, .strikethrough])
            if run.imageURL == nil, let url = run.link, Self.canOpen(url) { text.link = url }
            if table != nil {
                var row = 0, column = 0
                for part in components {
                    switch part.kind {
                    case .tableRow(let index): row = index
                    case .tableCell(let index): column = index
                    default: break
                    }
                }
                table?.add(text, row: row, column: column)
            } else {
                paragraph.text += text
            }
        }
        flush()
        blocks = result
    }
}
