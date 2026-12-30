import Foundation

// Foundation supplies the CommonMark/GFM structure, including the actual
// ordinal of the first list item. Rebuild only the safe inline attributes;
// image URLs, HTML instructions and unsupported link schemes never reach UI.
package struct NativeMarkdown {
    package struct Paragraph {
        package var text = AttributedString()
        package var heading: Int?
        package var marker: String?
        package var checked: Bool?
        package var depth = 0
        package var quoted = false
        package var code = false
        package var syntax: SourceSyntax?
        fileprivate var originalCode: String?

        package var codeText: String { originalCode ?? String(displayText.characters) }

        package var highlight: [SourceSyntax.Span] {
            guard let syntax else { return [] }
            let source = codeText
            guard source.utf8.count <= 64 * 1024 else { return [] }
            return syntax.spans(source)
        }

        package var displayText: AttributedString {
            // Foundation terminates each code block with a newline, even for an open fence.
            guard code, text.characters.last == "\n" else { return text }
            return AttributedString(text[text.startIndex..<text.characters.index(before: text.endIndex)])
        }

        package mutating func recognizeTask() {
            guard marker != nil, !code else { return }
            let prefix = String(text.characters.prefix(4)).lowercased()
            guard prefix == "[x] " || prefix == "[ ] " else { return }
            checked = prefix == "[x] "
            if marker == "•" { marker = nil }
            text.removeSubrange(text.startIndex..<text.characters.index(text.startIndex, offsetBy: 4))
        }
    }

    package struct Table {
        package var rows: [[AttributedString]] = []
        package let alignments: [PresentationIntent.TableColumn.Alignment]

        package func cell(row: Int, column: Int) -> AttributedString {
            let cells = rows[row]
            return column < cells.count ? cells[column] : AttributedString()
        }

        package func cellLabel(row: Int, column: Int) -> String {
            let heading = String(cell(row: 0, column: column).characters)
            let name = heading.isEmpty ? "Column \(column + 1)" : heading
            guard row != 0 else { return name }
            let value = String(cell(row: row, column: column).characters)
            return name + ", " + (value.isEmpty ? "Empty" : value)
        }

        package mutating func add(_ text: AttributedString, row: Int, column: Int) {
            guard column >= 0, column < alignments.count, row >= 0 else { return }
            while rows.count <= row { rows.append([]) }
            while rows[row].count <= column { rows[row].append(AttributedString()) }
            rows[row][column] += text
        }
    }

    package enum Block {
        case paragraph(Paragraph)
        case table(Table)
        case plain(String)
    }
    package let blocks: [Block]

    package static func canOpen(_ url: URL) -> Bool {
        switch url.scheme?.lowercased() {
        case "http", "https": url.host?.isEmpty == false && url.user == nil && url.password == nil
        case "mailto": !url.path.isEmpty
        default: false
        }
    }

    // Foundation omits empty fences and normalizes line endings. Recover
    // empty blocks only in gaps between parsed runs and reuse original line
    // separators when the literal body matches the parsed code.
    private struct Fence {
        let marker: Character
        let count: Int
        let info: Substring

        init?(_ line: Substring) {
            let trimmed = line.drop(while: { $0 == " " })
            guard line.count - trimmed.count <= 3, let first = trimmed.first, first == "`" || first == "~"
            else { return nil }
            marker = first
            count = trimmed.prefix(while: { $0 == first }).count
            info = trimmed.dropFirst(count)
            guard count >= 3, first != "`" || !info.contains("`") else { return nil }
        }

        func closes(_ opening: Fence) -> Bool {
            marker == opening.marker && count >= opening.count && info.allSatisfy(\.isWhitespace)
        }
    }

    // Keep an unfinished paragraph or fence literal. Blank lines inside a
    // fence do not close it, and an opening marker is part of the live text.
    private static func completedPrefix(_ source: String) -> String.Index {
        var boundary = source.startIndex
        var opening: Fence?
        for line in source.split(omittingEmptySubsequences: false, whereSeparator: \.isNewline) {
            if let current = opening {
                if Fence(line)?.closes(current) == true {
                    opening = nil
                    boundary = line.endIndex < source.endIndex ? source.index(after: line.endIndex) : line.endIndex
                }
            } else if let fence = Fence(line) {
                opening = fence
            } else if line.allSatisfy(\.isWhitespace), line.endIndex < source.endIndex {
                boundary = source.index(after: line.endIndex)
            }
        }
        return boundary
    }

    package init(_ source: String, streaming: Bool = false) {
        if streaming {
            let boundary = Self.completedPrefix(source)
            var completed = NativeMarkdown(String(source[..<boundary])).blocks
            let tail = source[boundary...]
            if !tail.isEmpty { completed.append(.plain(String(tail))) }
            blocks = completed
            return
        }
        let fenced = source.contains("```") || source.contains("~~~")
        let options = AttributedString.MarkdownParsingOptions(interpretedSyntax: .full,
                                                             appliesSourcePositionAttributes: fenced)
        guard let document = try? AttributedString(markdown: source, options: options) else {
            blocks = [.paragraph(Paragraph(text: AttributedString(source)))]
            return
        }
        let lines = fenced ? source.split(omittingEmptySubsequences: false, whereSeparator: \.isNewline) : []
        var consumed = 0
        var result: [Block] = []
        var previous: Int?
        var lastListItem: Int?
        var paragraph = Paragraph()
        var table: Table?
        func emptyFences(before end: Int) {
            while consumed + 1 < min(end, lines.count) {
                if let opening = Fence(lines[consumed]), let closing = Fence(lines[consumed + 1]),
                   closing.closes(opening) {
                    let language = opening.info.split(whereSeparator: \.isWhitespace).first.map(String.init)
                    result.append(.paragraph(Paragraph(code: true, syntax: language.flatMap(SourceSyntax.init(language:)))))
                    consumed += 1
                }
                consumed += 1
            }
        }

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
            let position = run.markdownSourcePosition
            if previous != key {
                flush()
                if let position { emptyFences(before: position.startLine - 1) }
                previous = key
                if let tableIntent, case .table(let columns) = tableIntent.kind {
                    table = Table(alignments: columns.map(\.alignment))
                }
                var item: (Int, Int)?
                for part in components {
                    switch part.kind {
                    case .blockQuote: paragraph.quoted = true
                    case .header(let level): paragraph.heading = level
                    case .codeBlock(let language):
                        paragraph.code = true
                        paragraph.syntax = language.flatMap(SourceSyntax.init(language:))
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

            if let position { consumed = max(consumed, position.endLine) }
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
                if paragraph.code, let position, position.startLine > 0, position.endLine <= lines.count,
                   position.startLine + 1 < position.endLine,
                   let opening = Fence(lines[position.startLine - 1]),
                   Fence(lines[position.endLine - 1])?.closes(opening) == true {
                    let original = source[lines[position.startLine].startIndex..<lines[position.endLine - 2].endIndex]
                    if original.replacingOccurrences(of: "\r\n", with: "\n") == String(paragraph.displayText.characters) {
                        paragraph.originalCode = String(original)
                    }
                }
            }
        }
        flush()
        emptyFences(before: lines.count)
        blocks = result
    }
}
