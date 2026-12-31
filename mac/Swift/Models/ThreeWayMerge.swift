import Foundation

// Line ranges on both sides are expressed in the same, unmodified base.
// Lines keep their terminators. Compare UTF-8 bytes even for canonically
// equivalent Unicode, and never put conflict markers in the user's buffer.
package struct ThreeWayMerge: Sendable {
    package enum Choice: String, CaseIterable, Sendable {
        case mine = "Use Mine", disk = "Use Disk", both = "Keep Both", base = "Use Original"
    }

    package struct Change: Identifiable, Sendable {
        package let id: Int
        package let jumpID = UUID()
        package let line: Int
        package let original, mine, disk: String
        // UTF-16 ranges in the three complete source views.
        package let originalRange, mineRange, diskRange: NSRange
        package let automatic: Choice?
        fileprivate let preceding: String
        fileprivate let separator: String

        package func resolved(_ choice: Choice) -> String {
            switch choice {
            case .base: original
            case .mine: mine
            case .disk: disk
            case .both:
                mine + (mine.isEmpty || disk.isEmpty || mine.utf8.last == 10 ? "" : separator) + disk
            }
        }
    }

    package let changes: [Change]
    private let tail: String

    package func unresolved(_ choices: [Int: Choice]) -> [Int] {
        changes.compactMap { $0.automatic == nil && choices[$0.id] == nil ? $0.id : nil }
    }

    // Change numbers and on-disk positions can shift when an agent writes
    // again. Only carry a choice over for the same three inputs at the same
    // original location. Swift String equality would hide Unicode changes.
    package func retained(_ choices: [Int: Choice], from old: ThreeWayMerge) -> [Int: Choice] {
        guard !choices.isEmpty else { return [:] }
        var selected: [NSRange: (Change, Choice)] = [:]
        for (id, choice) in choices where old.changes.indices.contains(id) {
            let change = old.changes[id]
            selected[change.originalRange] = (change, choice)
        }
        var result: [Int: Choice] = [:]
        for change in changes {
            guard let (before, choice) = selected[change.originalRange],
                  before.original.utf8.elementsEqual(change.original.utf8),
                  before.mine.utf8.elementsEqual(change.mine.utf8),
                  before.disk.utf8.elementsEqual(change.disk.utf8) else { continue }
            result[change.id] = choice
        }
        return result
    }

    // The partial preview shows the local text for any unresolved change.
    // Only result() is suitable for applying to the live editor.
    package func preview(_ choices: [Int: Choice], at index: Int) -> (text: String, range: NSRange) {
        var result = ""
        var range = NSRange(location: 0, length: 0)
        for change in changes {
            result += change.preceding
            let replacement = change.resolved(choices[change.id] ?? change.automatic ?? .mine)
            if change.id == index {
                range = NSRange(location: result.utf16.count, length: replacement.utf16.count)
            }
            result += replacement
        }
        result += tail
        return (result, range)
    }

    package func result(_ choices: [Int: Choice]) -> String? {
        guard unresolved(choices).isEmpty else { return nil }
        return preview(choices, at: -1).text
    }

    package init(base: String, mine: String, disk: String) {
        // Only an unterminated final local line needs a separator. Match
        // its nearest line break, including in buffers with mixed endings.
        func lastBreak(_ text: String) -> String? {
            let bytes = text.utf8
            guard let lf = bytes.lastIndex(of: 10) else { return nil }
            return lf != bytes.startIndex && bytes[bytes.index(before: lf)] == 13 ? "\r\n" : "\n"
        }
        let separator = lastBreak(mine) ?? lastBreak(base) ?? lastBreak(disk) ?? "\n"
        let source = Self.lines(base)
        let local = Self.edits(source, Self.lines(mine))
        let incoming = Self.edits(source, Self.lines(disk))
        var chunks = [Change]()
        var cursor = 0, i = 0, j = 0
        var baseOffset = 0, mineOffset = 0, diskOffset = 0
        while i < local.count || j < incoming.count {
            let a = i, b = j
            let start: Int
            var end: Int
            if j == incoming.count || (i < local.count && local[i].precedes(incoming[j])) {
                start = local[i].range.lowerBound
                end = local[i].range.upperBound
                i += 1
            } else if i == local.count || incoming[j].precedes(local[i]) {
                start = incoming[j].range.lowerBound
                end = incoming[j].range.upperBound
                j += 1
            } else {
                // Grow one connected region. A deletion on one side can
                // overlap several edits on the other, with unchanged gaps.
                start = min(local[i].range.lowerBound, incoming[j].range.lowerBound)
                end = max(local[i].range.upperBound, incoming[j].range.upperBound)
                i += 1
                j += 1
                while true {
                    if i < local.count && !incoming[j - 1].precedes(local[i]) {
                        end = max(end, local[i].range.upperBound)
                        i += 1
                    } else if j < incoming.count && !local[i - 1].precedes(incoming[j]) {
                        end = max(end, incoming[j].range.upperBound)
                        j += 1
                    } else { break }
                }
            }
            let original = Self.string(source[start..<end])
            let ours = Self.render(local[a..<i], in: source[start..<end])
            let theirs = Self.render(incoming[b..<j], in: source[start..<end])
            let automatic: Choice? = ours.utf8.elementsEqual(theirs.utf8) || theirs.utf8.elementsEqual(original.utf8)
                ? .mine : (ours.utf8.elementsEqual(original.utf8) ? .disk : nil)
            let preceding = Self.string(source[cursor..<start])
            let gap = preceding.utf16.count
            func nextRange(_ text: String, _ offset: inout Int) -> NSRange {
                let range = NSRange(location: offset + gap, length: text.utf16.count)
                offset = NSMaxRange(range)
                return range
            }
            chunks.append(Change(id: chunks.count, line: start + 1, original: original, mine: ours, disk: theirs,
                                 originalRange: nextRange(original, &baseOffset), mineRange: nextRange(ours, &mineOffset),
                                 diskRange: nextRange(theirs, &diskOffset), automatic: automatic,
                                 preceding: preceding, separator: separator))
            cursor = end
        }
        changes = chunks
        tail = Self.string(source[cursor...])
    }

    private struct Edit {
        let range: Range<Int>
        let replacement: String

        // Adjacent edits are independent only if the line boundary survives.
        // Removing the final newline competes with an append. Otherwise two
        // complete edits could silently turn into a single concatenated line.
        func precedes(_ other: Self) -> Bool {
            if range.upperBound != other.range.lowerBound { return range.upperBound < other.range.lowerBound }
            return range != other.range && (replacement.isEmpty || replacement.utf8.last == 10)
        }
    }

    private static func lines(_ text: String) -> [Data] {
        let bytes = Data(text.utf8)
        var result = [Data]()
        var start = 0
        for index in bytes.indices where bytes[index] == 10 {
            result.append(bytes[start...index])
            start = index + 1
        }
        if start < bytes.count { result.append(bytes[start...]) }
        return result
    }

    private static func string(_ lines: ArraySlice<Data>) -> String {
        String(decoding: lines.joined(), as: UTF8.self)
    }

    private static func render(_ edits: ArraySlice<Edit>, in lines: ArraySlice<Data>) -> String {
        var result = ""
        var cursor = lines.startIndex
        for edit in edits {
            result += string(lines[cursor..<edit.range.lowerBound]) + edit.replacement
            cursor = edit.range.upperBound
        }
        return result + string(lines[cursor...])
    }

    private static func edits(_ old: [Data], _ new: [Data]) -> [Edit] {
        var result = [Edit]()
        func compare(_ oldRange: Range<Int>, _ newRange: Range<Int>, depth: Int) {
            var i = oldRange.lowerBound, j = newRange.lowerBound
            var end = oldRange.upperBound, last = newRange.upperBound
            while i < end, j < last, old[i] == new[j] { i += 1; j += 1 }
            while i < end, j < last, old[end - 1] == new[last - 1] { end -= 1; last -= 1 }
            guard i < end || j < last else { return }
            // Bound the work of CollectionDifference on big rewrites. Split
            // on an unambiguous shared line or conservatively review a block.
            if i == end || j == last || end - i + last - j > 2_048 {
                if i < end, j < last, depth < 12, let (x, y) = anchor(old[i..<end], new[j..<last]) {
                    compare(i..<x, j..<y, depth: depth + 1)
                    compare((x + 1)..<end, (y + 1)..<last, depth: depth + 1)
                } else {
                    result.append(Edit(range: i..<end, replacement: string(new[j..<last])))
                }
                return
            }
            var removed = Set<Int>(), added = Set<Int>()
            for change in new[j..<last].difference(from: old[i..<end]) {
                switch change {
                case .remove(let offset, _, _): removed.insert(i + offset)
                case .insert(let offset, _, _): added.insert(j + offset)
                }
            }
            while i < end || j < last {
                let x = i, y = j
                while removed.contains(i) { i += 1 }
                while added.contains(j) { j += 1 }
                if x != i || y != j {
                    result.append(Edit(range: x..<i, replacement: string(new[y..<j])))
                } else { i += 1; j += 1 }
            }
        }
        compare(old.indices, new.indices, depth: 0)
        return result
    }

    private static func anchor(_ old: ArraySlice<Data>, _ new: ArraySlice<Data>) -> (Int, Int)? {
        func unique(_ lines: ArraySlice<Data>) -> [Data: Int] {
            var indices: [Data: Int] = [:]
            for i in lines.indices { indices[lines[i]] = indices[lines[i]] == nil ? i : -1 }
            return indices
        }
        let a = unique(old), b = unique(new)
        let middle = old.startIndex + old.count / 2
        var best: (Int, Int)?
        for i in old.indices where a[old[i]] == i {
            guard let j = b[old[i]], j >= 0 else { continue }
            if let best, abs(i - middle) >= abs(best.0 - middle) { continue }
            best = (i, j)
        }
        return best
    }
}
