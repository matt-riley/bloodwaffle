import Foundation

// Keep the evidence shown when the person opened the review. An updated
// snapshot may retire that evidence but cannot replace it under the buttons.
struct ToolDecisionReview: Identifiable {
    let session, who: UInt64
    let folder, tool: String
    let turn: String?
    let decision: Decision
    let input: ToolInput?
    var id: String { decision.id }

    init?(_ state: Snapshot) {
        guard let decision = state.pendingDecision else { return nil }
        session = state.selected
        who = state.who
        folder = state.folder
        tool = state.live.tool
        turn = state.live.turn
        self.decision = decision
        input = ToolInput.parse(decision.message)
    }

    func matches(_ state: Snapshot?) -> Bool {
        guard let state, let pending = state.pendingDecision else { return false }
        return state.selected == session && state.who == who && state.live.turn == turn &&
            state.live.tool == tool && state.folder.utf8.elementsEqual(folder.utf8) &&
            pending == decision && pending.message.utf8.elementsEqual(decision.message.utf8) &&
            state.live.approvalSeconds != 0
    }

    var canSubmit: Bool {
        guard decision.method == "confirm" else { return true }
        guard let input else { return false }
        switch tool {
        case "bash": return input.command?.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty == false
        case "write": return input.path?.isEmpty == false && input.content != nil
        case "edit": return input.path?.isEmpty == false && !input.replacements.isEmpty
        default: return false
        }
    }

    var canExpandInline: Bool {
        decision.method == "confirm" && canSubmit && !decision.message.contains("[redacted]")
    }

    var question: String {
        switch tool {
        case "bash": return "Run this command?"
        case "write": return "Write this file?"
        case "edit": return "Edit this file?"
        default: return decision.title.isEmpty ? "Approval required" : decision.title
        }
    }

    var summary: String {
        input?.path ?? input?.command ?? tool
    }
}

// Parse only the server's review text. Never read local files or reconstruct
// redacted values from conversation history to generate an edit preview.
struct ToolInput: Decodable {
    struct Edit: Decodable {
        let oldText, newText: String
    }
    let path, command, content, query, symbol, file: String?
    let timeout: Int?
    let edits: [Edit]?
    private let oldText, newText: String?

    var replacements: [Edit] {
        if let edits { return edits }
        if let oldText, let newText { return [Edit(oldText: oldText, newText: newText)] }
        return []
    }

    static func parse(_ text: String) -> Self? {
        guard !isWithheld(text) else { return nil }
        return try? JSONDecoder().decode(Self.self, from: Data(text.utf8))
    }

    static func isWithheld(_ text: String) -> Bool {
        guard text.contains("withheld") || text.contains(#"\u"#) else { return false }
        if let object = try? JSONSerialization.jsonObject(with: Data(text.utf8)) as? [String: Any] {
            return object["withheld"] != nil
        }
        // A projected record may end before the JSON closes.
        return text.range(of: #""withheld"\s*:"#, options: .regularExpression) != nil
    }

    // Keep each exact replacement separate. These are snippets and can start
    // mid-line, so assigning file line numbers would be misleading.
    var editPatch: String {
        replacements.enumerated().map { index, edit in
            "@@ Replacement \(index + 1) @@\n" +
                Self.lines(edit.oldText, prefix: "-") + Self.lines(edit.newText, prefix: "+")
        }.joined()
    }

    private static func lines(_ text: String, prefix: String) -> String {
        guard !text.isEmpty else { return "" }
        let normalized = text.replacingOccurrences(of: "\r\n", with: "\n")
        var result = prefix + normalized.replacingOccurrences(of: "\n", with: "\n" + prefix)
        if normalized.hasSuffix("\n") { result.removeLast() }
        else { result += "\n\\ No newline at end of snippet\n" }
        return result
    }
}

struct DiffBlock: Identifiable {
    enum Style { case metadata, context, added, removed, hunk }
    let id: Int
    let style: Style
    var text: String

    // Group adjacent lines so large patches don't need a separate view per line.
    static func blocks(_ patch: String) -> [Self] {
        var result: [Self] = []
        var inHunk = false
        var count = 0
        for line in patch.replacingOccurrences(of: "\r\n", with: "\n").split(
            separator: "\n", omittingEmptySubsequences: false
        ) {
            let style: Style
            if line.hasPrefix("@@") { inHunk = true; style = .hunk }
            else if line.hasPrefix("diff --git ") { inHunk = false; style = .metadata }
            else if !inHunk { style = .metadata }
            else if line.hasPrefix("+") { style = .added }
            else if line.hasPrefix("-") { style = .removed }
            else { style = .context }

            if style == result.last?.style && count < 64 {
                result[result.count - 1].text += "\n" + line
                count += 1
            } else {
                result.append(Self(id: result.count, style: style, text: String(line)))
                count = 1
            }
        }
        return result
    }
}
