import Foundation

// The server records each turn's prompt or approval before its tools. IDs
// increase across the whole site, so gaps can belong to another session.
// A retained suffix without a start cannot establish that relationship.
package struct TranscriptRow: Identifiable {
    package let entries: ArraySlice<Entry>
    package var id: UInt64 { entries[entries.startIndex].id }

    package var summary: String? {
        guard entries.count > 1 else { return nil }
        let count = entries.count
        let name = entries[entries.startIndex].name
        switch name {
        case "read":
            let paths = Set(entries.compactMap { ToolInput.parse($0.detail)?.path })
            return paths.count == count ? "Read \(count) files" : "\(count) reads"
        case "code_search": return "\(count) searches"
        case "repo_map": return "\(count) project maps"
        case "file_outline": return "\(count) file outlines"
        case "find_definition": return "\(count) definition searches"
        default: return "\(count) reference searches"
        }
    }

    package static func rows(_ events: [Entry]) -> [Self] {
        var result: [Self] = []
        var inTurn = false
        var previous: UInt64 = 0
        var routine: String?
        for (index, entry) in events.enumerated() {
            if entry.id <= previous {
                inTurn = false
            } else if entry.startsTurn {
                inTurn = true
            } else if !entry.withinTurn {
                inTurn = false
            }
            previous = entry.id
            let next = inTurn && entry.routineSuccess ? entry.name : nil
            if next != nil, next == routine {
                let start = result.removeLast().entries.startIndex
                result.append(Self(entries: events[start...index]))
            } else {
                result.append(Self(entries: events[index...index]))
            }
            routine = next
        }
        return result
    }
}

extension Entry {
    package var isTool: Bool { kind == "tool" || kind == "tool-error" }
    // Patch lines start with a number, so this can only be the server's label.
    package var reviewGap: String? {
        guard name == "review_changes", kind == "tool" else { return nil }
        return text.split(separator: "\n").first {
            $0.hasPrefix("Incomplete patch.") || $0.hasPrefix("Incomplete listing.")
        }.map(String.init)
    }
    package var isPrompt: Bool { ["prompt", "steer", "follow_up"].contains(kind) && author != 0 }

    package var transcriptRole: String? {
        let label = switch kind {
        case "assistant": "Agent"
        case "message": "Team message"
        case "follow_up": "Follow-up"
        case "request": "Run request"
        case "notice" where author != 0 && text.hasPrefix("Approved "): "Approval"
        case "notice" where author != 0 && text.hasPrefix("Declined "): "Declined"
        default: kind.replacingOccurrences(of: "_", with: " ").capitalized
        }
        return author == 0 && name == label ? nil : label
    }

    package var canFold: Bool {
        isPrompt && (text.count > 600 || text.split(maxSplits: 8, omittingEmptySubsequences: false,
                                                  whereSeparator: \.isNewline).count > 8)
    }

    package var startsTurn: Bool {
        guard author != 0 else { return false }
        if kind == "prompt" { return true }
        guard kind == "notice" else { return false }
        if text == "Approved the request to run the agent." { return true }
        let prefix = "Approved plan version ", suffix = " for implementation."
        return text.hasPrefix(prefix) && text.hasSuffix(suffix) &&
            UInt64(text.dropFirst(prefix.count).dropLast(suffix.count)) != nil
    }

    fileprivate var withinTurn: Bool {
        if isTool { return author == 0 }
        if kind == "verification" || kind == "drift" { return author == 0 }
        guard author != 0 else { return false }
        if kind == "notice" { return text.hasPrefix("Approved ") || text.hasPrefix("Declined ") }
        return ["message", "request", "approved", "dismissed", "steer", "follow_up"].contains(kind)
    }

    fileprivate var routineSuccess: Bool {
        guard kind == "tool", author == 0, !detail.contains("[redacted]"), !text.contains("[redacted]"),
              let input = ToolInput.parse(detail) else { return false }
        switch name {
        case "read", "file_outline": return input.path?.isEmpty == false
        case "code_search": return input.query?.isEmpty == false
        case "find_definition": return input.symbol?.isEmpty == false
        case "find_references": return input.symbol?.isEmpty == false || input.file?.isEmpty == false
        case "repo_map": return true
        default: return false
        }
    }
}
