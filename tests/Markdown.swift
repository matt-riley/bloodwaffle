import Foundation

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
    }
}
