import Foundation

package enum ProjectSearchMode: String, Identifiable {
    case files, text
    package var id: Self { self }
}

package struct ProjectQuery: Equatable {
    package var mode: ProjectSearchMode
    package var text = ""
    package var caseSensitive = false
    package var wholeWord = false
    package var useRegex = false
    package init(mode: ProjectSearchMode, text: String = "", caseSensitive: Bool = false, wholeWord: Bool = false, useRegex: Bool = false) {
        self.mode = mode
        self.text = text
        self.caseSensitive = caseSensitive
        self.wholeWord = wholeWord
        self.useRegex = useRegex
    }
}

package struct ProjectResults: Decodable {
    package struct Hit: Decodable {
        package let path, snippet, token: String
        package let line, start, end: Int
    }
    package let files: [String]
    package let hits: [Hit]
    package let partial: Bool
    package let skipped: String?
}

package struct QuickFile {
    package let query: String
    package var line: Int?
    package var column = 1

    package init(_ input: String) {
        let raw = input.trimmingCharacters(in: .whitespacesAndNewlines)
        var parts = raw.split(separator: ":", omittingEmptySubsequences: false)
        if parts.count > 1, let suffix = parts.last, let last = Int(suffix) {
            parts.removeLast()
            line = last
            if parts.count > 1, let suffix = parts.last, let number = Int(suffix) {
                parts.removeLast()
                column = last
                line = number
            }
        }
        query = parts.joined(separator: ":").lowercased()
    }

    package func ranked(_ paths: [String]) -> [String] {
        guard !query.isEmpty else { return paths }
        let matches: [(String, Int)] = paths.compactMap { path in
            let value = path.lowercased()
            let name = (value as NSString).lastPathComponent
            if value == query || name == query { return (path, 0) }
            if name.hasPrefix(query) { return (path, 1) }
            if name.contains(query) { return (path, 2) }
            if value.contains(query) { return (path, 3) }
            // Allow abbreviated paths like "srcnav" for Sources/Navigation.swift.
            var rest = query[...]
            for character in value where character == rest.first {
                rest = rest.dropFirst()
                if rest.isEmpty { return (path, 4) }
            }
            return nil
        }
        return matches.sorted {
            if $0.1 != $1.1 { return $0.1 < $1.1 }
            return $0.0.utf8.count < $1.0.utf8.count
        }.map(\.0)
    }
}

// A new identity lets repeated jumps to the same place refocus the editor
// without resetting the cursor on every SwiftUI update.
package struct SourceJump {
    package let id: UUID
    package let range: NSRange

    package init(range: NSRange, id: UUID = UUID()) {
        self.range = range
        self.id = id
    }

    private static func row(_ line: Int, in text: String) -> NSRange? {
        guard line > 0 else { return nil }
        let source = text as NSString
        var start = 0, end = 0, after = 0
        for i in 1...line {
            source.getLineStart(&start, end: &after, contentsEnd: &end, for: NSRange(location: start, length: 0))
            if i == line { return NSRange(location: start, length: end - start) }
            guard after > end else { return nil }
            start = after
        }
        return nil
    }

    // Compare code units literally, then select whole lines so an emoji or
    // combining mark can never leave either view with a split character.
    package static func firstDifference(disk: String, draft: String) -> (disk: SourceJump, draft: SourceJump) {
        var offset = 0
        for (a, b) in zip(disk.utf16, draft.utf16) {
            if a != b { break }
            offset += 1
        }
        let point = NSRange(location: offset, length: 0)
        let line = (disk as NSString).lineRange(for: point)
        let start = (draft as NSString).lineRange(for: point).location
        return (SourceJump(range: line), SourceJump(range: NSRange(location: start, length: 0)))
    }

    package static func sameLine(_ line: Int, in draft: String, and saved: String) -> Bool {
        guard let a = row(line, in: draft), let b = row(line, in: saved) else { return false }
        return (draft as NSString).substring(with: a).utf8.elementsEqual((saved as NSString).substring(with: b).utf8)
    }

    package static func label(offset: Int, in text: String) -> String {
        let source = text as NSString
        let end = min(source.length, max(0, offset))
        let start = source.lineRange(for: NSRange(location: end, length: 0)).location
        let column = source.substring(with: NSRange(location: start, length: end - start)).count + 1
        let line = 1 + source.substring(to: start).utf8.count { $0 == 10 }
        return "Ln \(line), Col \(column)"
    }

    package static func position(line: Int, column: Int = 1, in text: String) -> SourceJump? {
        guard column > 0, let range = row(line, in: text), column <= range.length + 1 else { return nil }
        let content = (text as NSString).substring(with: range)
        guard let index = content.index(content.startIndex, offsetBy: column - 1, limitedBy: content.endIndex) else { return nil }
        return SourceJump(range: NSRange(location: range.location + index.utf16Offset(in: content), length: 0))
    }

    package static func match(_ hit: ProjectResults.Hit, in text: String) -> SourceJump? {
        guard let range = row(hit.line, in: text) else { return nil }
        let content = (text as NSString).substring(with: range)
        let bytes = content.utf8
        guard hit.start >= 0, hit.start <= hit.end, hit.end <= bytes.count else { return nil }
        let lo = bytes.index(bytes.startIndex, offsetBy: hit.start)
        let hi = bytes.index(bytes.startIndex, offsetBy: hit.end)
        guard let first = lo.samePosition(in: content.utf16), let last = hi.samePosition(in: content.utf16) else { return nil }
        let location = content.utf16.distance(from: content.utf16.startIndex, to: first)
        return SourceJump(range: NSRange(location: range.location + location,
                                         length: content.utf16.distance(from: first, to: last)))
    }
}
