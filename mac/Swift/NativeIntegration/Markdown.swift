import Foundation
import WaffleCore

extension NativeIntegration {
    static func verifyRichMarkdown() {
        let fixture = """
# Heading

8. First **strong**
   - [x] Completed
   - [ ] Still pending
9. Next

> Quote
> break

| Lang | Count |
|:---|---:|
| Swift | 42 |
| Blood | 10 |

~~~swift
let a = "md"
~~~

a\u{20}\u{20}
b
c ![waffle](https://bad.invalid/pixel)
<script>alert(1)</script> [unsafe](javascript:alert)

[Visible](https://example.com)
[unsafe](javascript:alert)
[file](file:///private/secret)
<em>literal</em>
"""
        let rendered = NativeMarkdown(fixture)
        let paragraphs = rendered.blocks.compactMap { block -> NativeMarkdown.Paragraph? in
            if case .paragraph(let value) = block { return value }
            return nil
        }
        precondition(paragraphs.first?.heading == 1)
        precondition(paragraphs.compactMap(\.marker) == ["8.", "9."])
        precondition(paragraphs.compactMap(\.checked) == [true, false])
        precondition(paragraphs.filter { $0.checked != nil }.allSatisfy { $0.depth == 1 })
        precondition(paragraphs.contains { $0.quoted && String($0.text.characters) == "Quote\nbreak" })
        precondition(paragraphs.contains { $0.code && String($0.text.characters).contains("let a =") })
        precondition(paragraphs.contains { String($0.text.characters).contains("a\nb\nc waffle") })
        precondition(paragraphs.contains { String($0.text.characters).contains("<script>") })
        let attributes = paragraphs.flatMap { Array($0.text.runs) }
        precondition(attributes.allSatisfy { $0.imageURL == nil })
        precondition(attributes.compactMap { $0.link?.absoluteString } == ["https://example.com"])
        let table = rendered.blocks.compactMap { block -> NativeMarkdown.Table? in
            if case .table(let result) = block { return result }
            return nil
        }
        precondition(table.count == 1 && table[0].rows.count == 3)
        precondition(table[0].rows.map { $0.map { String($0.characters) } } ==
                     [["Lang", "Count"], ["Swift", "42"], ["Blood", "10"]])

        let mixed = NativeMarkdown("""
        > > Nested
        > > quote

        - [x] Checked

        A paragraph

        | A | B | C |
        |---|---|---|
        | one || three |
        | short |
        | two | four | six |

        ~~~
        line

        ~~~
        """)
        guard mixed.blocks.count == 5,
              case .paragraph(let quote) = mixed.blocks[0],
              case .paragraph(let task) = mixed.blocks[1],
              case .paragraph(let prose) = mixed.blocks[2],
              case .table(let grid) = mixed.blocks[3],
              case .paragraph(let fence) = mixed.blocks[4] else {
            preconditionFailure("Unexpected mixed reply structure")
        }
        precondition(quote.quoted && String(quote.displayText.characters) == "Nested\nquote")
        precondition(task.checked == true && String(task.displayText.characters) == "Checked")
        precondition(String(prose.displayText.characters) == "A paragraph")
        precondition(grid.rows.count == 4 && grid.alignments.count == 3)
        precondition(grid.cell(row: 1, column: 1).characters.isEmpty)
        precondition(String(grid.cell(row: 1, column: 2).characters) == "three")
        precondition(grid.cell(row: 2, column: 2).characters.isEmpty)
        precondition(String(grid.cell(row: 3, column: 2).characters) == "six")
        precondition(grid.cellLabel(row: 0, column: 1) == "B")
        precondition(grid.cellLabel(row: 1, column: 1) == "B, Empty")
        precondition(grid.cellLabel(row: 2, column: 2) == "C, Empty")
        precondition(grid.cellLabel(row: 3, column: 2) == "C, six")
        var noHeader = grid
        noHeader.rows[0][1] = AttributedString()
        precondition(noHeader.cellLabel(row: 0, column: 1) == "Column 2")
        precondition(noHeader.cellLabel(row: 3, column: 1) == "Column 2, four")
        precondition(fence.code && String(fence.displayText.characters) == "line\n")
        for source in ["~~~\nline\n~~~", "~~~\nline", "~~~\nline\n"] {
            guard case .paragraph(let code) = NativeMarkdown(source).blocks.first else {
                preconditionFailure("Missing code block")
            }
            precondition(code.code && String(code.displayText.characters) == "line")
        }

        let literal = "\tlet name = \"λ🧇\"  \r\n\r\n\tprint(name)\r\n"
        let source = "Before\n\n```swift\r\n" + literal + "\r\n```\n\n~~~unknown\n<em>Text</em>\n~~~\n\n```swift\n```\nAfter"
        let blocks = NativeMarkdown(source).blocks
        let code = blocks.compactMap { block -> NativeMarkdown.Paragraph? in
            if case .paragraph(let value) = block, value.code { return value }
            return nil
        }
        precondition(blocks.count == 5 && code.count == 3)
        precondition(code[0].syntax?.language == "Swift" && code[0].codeText.utf8.elementsEqual(literal.utf8))
        precondition(code[1].syntax == nil && code[1].codeText == "<em>Text</em>")
        precondition(code[2].syntax?.language == "Swift" && code[2].codeText.isEmpty)
        for (fence, expected) in [
            ("  ~~~swift\n  \tindented\n    next\n  ~~~", "\tindented\n  next"),
            ("    indented\n    source", "indented\nsource"),
            ("~~~~\n```\n```\n~~~~", "```\n```"),
            ("~~~swift\nlet value =", "let value =")
        ] {
            guard case .paragraph(let value) = NativeMarkdown(fence).blocks.first else {
                preconditionFailure("Missing source")
            }
            precondition(value.code && value.codeText == expected)
        }
        let large = String(repeating: "let x = 1\n", count: 10000)
        guard case .paragraph(let value) = NativeMarkdown("```swift\n" + large + "```").blocks.first else {
            preconditionFailure("Missing large source")
        }
        precondition(value.syntax?.language == "Swift" && value.codeText == String(large.dropLast()))
        precondition(value.highlight.isEmpty)
        guard case .paragraph(let inline) = NativeMarkdown("Use `value`, [link](https://example.com).").blocks.first else {
            preconditionFailure("Missing inline code")
        }
        precondition(String(inline.text.characters) == "Use value, link.")
        precondition(inline.text.runs.contains { $0.inlinePresentationIntent?.contains(.code) == true })
        precondition(inline.text.runs.compactMap { $0.link?.absoluteString } == ["https://example.com"])

        let unfinished = "```swift\nlet name = \"λ"
        let prefix = "# Result\n\n```swift\nprint(1)\n```\n\n"
        let streaming = NativeMarkdown(prefix + unfinished, streaming: true).blocks
        guard streaming.count == 3, case .paragraph(let heading) = streaming[0],
              case .paragraph(let complete) = streaming[1], case .plain(let text) = streaming[2] else {
            preconditionFailure("An open fence should stay literal after complete blocks")
        }
        precondition(heading.heading == 1 && complete.codeText == "print(1)" && text == unfinished)
        let pending = "[Partial link](https://example.com"
        guard case .plain(let link) = NativeMarkdown(pending, streaming: true).blocks.first else {
            preconditionFailure("The unfinished paragraph must be selectable source")
        }
        precondition(link == pending)
        let settled = NativeMarkdown(prefix + unfinished + "\"\n```", streaming: true).blocks
        guard settled.count == 3, case .paragraph(let closed) = settled[2] else {
            preconditionFailure("The final fence was not recognized")
        }
        precondition(closed.codeText == "let name = \"λ\"")
    }
}
