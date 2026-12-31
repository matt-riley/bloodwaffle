import Foundation

// Only complete unified hunks have reliable file coordinates. Keep the
// original patch available for binary, mode-only and malformed previews.
package struct GitPatch {
    package struct Row: Identifiable {
        package let id: Int
        package let old, new: Int?
        package let source: String
        package var missingNewline = false
        package var emphasis: Range<String.Index>?

        package var sign: String { old == nil ? "+" : new == nil ? "−" : " " }
        package var change: String { old == nil ? "Added" : new == nil ? "Removed" : "Context" }
    }

    package struct Hunk: Identifiable {
        package let id: Int
        package let heading: String
        package var rows: [Row] = []

        // Highlight a single, short replacement. Matching unrelated lines
        // in a larger edit would suggest a correspondence Git never supplied.
        package mutating func markSubstitutions() {
            for index in rows.indices.dropLast() {
                guard rows[index].new == nil, rows[index + 1].old == nil,
                      index == 0 || rows[index - 1].new != nil,
                      index + 2 == rows.count || rows[index + 2].old != nil else { continue }
                let left = rows[index].source, right = rows[index + 1].source
                guard left.utf8.count <= 256, right.utf8.count <= 256 else { continue }
                let prefix = zip(left, right).prefix { $0 == $1 }.count
                let suffix = zip(left.dropFirst(prefix).reversed(), right.dropFirst(prefix).reversed())
                    .prefix { $0 == $1 }.count
                guard prefix + suffix > 0 else { continue }
                for offset in index...index + 1 {
                    let source = rows[offset].source
                    let start = source.index(source.startIndex, offsetBy: prefix)
                    let end = source.index(source.endIndex, offsetBy: -suffix)
                    if start < end { rows[offset].emphasis = start..<end }
                }
            }
        }
    }

    package let hunks: [Hunk]
    package let metadata: String

    private static func range(_ field: Substring) -> Range<Int>? {
        let parts = field.split(separator: ",", omittingEmptySubsequences: false)
        guard parts.count <= 2, let first = parts.first, let start = Int(first), start >= 0,
              let count = parts.count == 1 ? 1 : Int(parts[1]), count >= 0,
              start > 0 || count == 0, start <= Int.max - count else { return nil }
        return start..<start + count
    }

    package init?(_ raw: String, incomplete: Bool = false) {
        guard !incomplete, !raw.contains("\u{fffd}"), !raw.contains("\0") else { return nil }
        var headers = [String]()
        var hunks = [Hunk]()
        var old = 0..<0, new = 0..<0
        // Split on the LF byte, not a Swift grapheme. A CR can be part
        // of a source line and must survive copying.
        for bytes in raw.utf8.split(separator: 10, omittingEmptySubsequences: false).dropLast(raw.hasSuffix("\n") ? 1 : 0) {
            let line = String(decoding: bytes, as: UTF8.self)
            if line.hasPrefix("@@") {
                guard old.isEmpty, new.isEmpty,
                      let match = line.wholeMatch(of: #/@@ -([0-9]+(?:,[0-9]+)?) \+([0-9]+(?:,[0-9]+)?) @@.*/#),
                      let before = Self.range(match.1), let after = Self.range(match.2),
                      !before.isEmpty || !after.isEmpty else { return nil }
                old = before
                new = after
                hunks.append(Hunk(id: hunks.count, heading: line))
            } else if hunks.isEmpty {
                headers.append(line)
            } else {
                let index = hunks.count - 1
                if line == "\\ No newline at end of file" {
                    let last = hunks[index].rows.count - 1
                    guard last >= 0, !hunks[index].rows[last].missingNewline else { return nil }
                    hunks[index].rows[last].missingNewline = true
                    continue
                }
                guard let sign = bytes.first, sign == 32 || sign == 43 || sign == 45 else { return nil }
                let left = sign == 43 ? nil : old.popFirst()
                let right = sign == 45 ? nil : new.popFirst()
                guard (sign == 43 || left != nil), (sign == 45 || right != nil) else { return nil }
                let source = String(decoding: bytes.dropFirst(), as: UTF8.self)
                let row = Row(id: hunks[index].rows.count, old: left, new: right, source: source)
                hunks[index].rows.append(row)
            }
        }
        guard !hunks.isEmpty, old.isEmpty, new.isEmpty else { return nil }
        for index in hunks.indices { hunks[index].markSubstitutions() }
        self.hunks = hunks
        metadata = headers.joined(separator: "\n")
    }
}
