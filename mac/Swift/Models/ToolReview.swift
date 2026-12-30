import Foundation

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
        try? JSONDecoder().decode(Self.self, from: Data(text.utf8))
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
