import Foundation
import Observation

package enum PromptStarter: String, CaseIterable {
    case explore = "Explore code", review = "Review changes", tests = "Find tests"

    package var selectsInspect: Bool { self == .explore || self == .review }

    package var prompt: String {
        switch self {
        case .explore: "Give me a tour of this project. Where does it start, and how do the main pieces fit together?"
        case .review: "Review the uncommitted changes for bugs and missing tests. Point to the relevant files and lines without editing anything."
        case .tests: "Where are the tests for this project? Show me how to run a single test and the full suite."
        }
    }
}

extension WorkspaceStore {
    package var canSuggest: Bool {
        guard let state = detail, let outgoing = draft else { return false }
        return !busy && !closed && !expired && !reviewingClose && offline == nil && state.canReview &&
            !state.models.isEmpty && state.current?.running == false && outgoing.audience.isAgent &&
            outgoing.plan == nil && !outgoing.needsPlanReview
    }

    package var canStartPrompt: Bool {
        canSuggest && detail?.folder.isEmpty == false && detail?.events.isEmpty == true && detail?.current?.pending == 0 &&
            draft?.hasContent == false && draft?.needsAttachmentReview == false
    }

    package func insertStarter(_ starter: PromptStarter) {
        guard canStartPrompt else { return }
        if starter.selectsInspect {
            // Older servers can still inspect, but they cannot read the diff.
            draft?.audience = starter == .review && detail?.supportsReview == true ? .review : .inspect
            draft?.plan = nil
        } else if draft?.audience == .review {
            draft?.audience = .agent
        }
        draft?.text = starter.prompt
        focusComposer += 1
    }
}

package struct PromptQuery: Equatable {
    private struct Document: Equatable {
        let id, version, role: UInt64
        let name: Data
    }

    package let source, instance, marker, term: String
    package let item, who, role: UInt64
    package let range: NSRange
    // The caret ends a token that opens the draft, as a typed command does.
    package let leadingToken: Bool
    package let visit, draft: UUID
    private let connection: ObjectIdentifier
    private let folder, textBytes: Data
    // Trust and other project settings update the project itself.
    private let settings: UInt64
    private let documents: [Document]

    @MainActor package init?(_ store: WorkspaceStore, cursor: NSRange) {
        guard store.canSuggest, let outgoing = store.draft, let state = store.detail,
              let current = state.current, cursor.length == 0,
              let caret = Range(cursor, in: outgoing.text)?.lowerBound else { return nil }
        let text = outgoing.text
        let prefix = text[..<caret]
        let start = prefix.lastIndex(where: \.isWhitespace).map { prefix.index(after: $0) } ?? prefix.startIndex
        let token = prefix[start...]
        guard token.first == "@" || token.first == "/" && token.startIndex == text.startIndex else { return nil }
        marker = String(token.prefix(1))
        term = String(token.dropFirst())
        guard !term.contains(marker), marker != "/" || term != "plan" else { return nil }
        source = text
        instance = store.instance
        folder = Data(state.folder.utf8)
        var space = state.place(state.selected)
        while let place = space, !place.isSpace { space = state.place(place.parent) }
        settings = space?.updated ?? 0
        textBytes = Data(text.utf8)
        item = state.selected
        who = state.who
        role = current.role
        connection = ObjectIdentifier(store.api)
        visit = store.navigation
        draft = outgoing.id
        // Only document mentions depend on other visible items. Session
        // activity and the global revision do not change a template lookup.
        let filter = term
        documents = marker == "@" ? state.rows.compactMap { row in
            guard row.active, row.kind == "document",
                  filter.isEmpty || row.name.localizedCaseInsensitiveContains(filter) else { return nil }
            return Document(id: row.id, version: row.version, role: row.role, name: Data(row.name.utf8))
        } : []
        leadingToken = token.startIndex == text.startIndex &&
            (caret == text.endIndex || text[caret].isWhitespace)
        range = NSRange(token.startIndex..<caret, in: text)
    }

    @MainActor package func current(_ store: WorkspaceStore) -> Bool {
        self == PromptQuery(store, cursor: NSRange(location: NSMaxRange(range), length: 0))
    }
}

package struct PromptSuggestion: Decodable, Equatable {
    package let name, kind, description: String
    package var document: UInt64?
    package var path, version: String?
    // Servers before the description budget omit both fields.
    package var source: String?
    package var capped: Bool?
    // Servers before built-in workflows omit both fields.
    package var mode: String?
    package var command: String?

    package var builtin: Bool { source == "builtin" }

    package var detail: String {
        if document != nil { return description }
        let origin = builtin ? "Built-in" : source == nil || source == "project" ? "Project" : source!
        return description.isEmpty ? origin : origin + " · " + description
    }

    package func matches(_ other: PromptSuggestion) -> Bool {
        name == other.name && kind == other.kind && path == other.path && version == other.version &&
            command == other.command
    }
}

package enum CommandSpelling {
    private static let commands: Set = ["plan", "inspect"]
    // A lone first path segment looks like a command. Never correct common roots.
    private static let roots: Set = ["applications", "bin", "boot", "dev", "etc", "home", "lib", "library", "media",
        "mnt", "opt", "private", "proc", "root", "run", "sbin", "srv", "sys", "system", "tmp", "users", "usr", "var",
        "volumes"]

    // One insertion, deletion, substitution or adjacent swap, ignoring case.
    static func near(_ first: String, _ second: String) -> Bool {
        let a = Array(first.lowercased().utf8), b = Array(second.lowercased().utf8)
        guard abs(a.count - b.count) <= 1 else { return false }
        var i = 0
        while i < a.count, i < b.count, a[i] == b[i] { i += 1 }
        let left = a.dropFirst(i), right = b.dropFirst(i)
        return left.dropFirst().elementsEqual(right.dropFirst()) || left.elementsEqual(right.dropFirst()) ||
            left.dropFirst().elementsEqual(right) ||
            (left.count > 1 && right.count > 1 && a[i] == b[i + 1] && a[i + 1] == b[i] &&
                left.dropFirst(2).elementsEqual(right.dropFirst(2)))
    }

    package static func hints(marker: String, term: String, names: [String]) -> [String] {
        guard term.wholeMatch(of: /[A-Za-z0-9][A-Za-z0-9_.\-]{2,119}/) != nil,
              marker != "/" || !commands.contains(term) && !roots.contains(term.lowercased()) else { return [] }
        return Array(names.filter { near(term, $0) }.prefix(3))
    }
}

@MainActor @Observable
package final class PromptSuggestions {
    package private(set) var items: [PromptSuggestion] = []
    package private(set) var index = 0
    package private(set) var query: PromptQuery?
    private var generation = UUID()
    package private(set) var choosing = false
    package private(set) var capped = false
    // Spelling hints start unselected, so Return and Tab keep their meaning.
    package private(set) var guessing = false

    package func cancel() {
        query = nil
        generation = UUID()
        choosing = false
        items = []
        index = 0
        capped = false
        guessing = false
    }

    package func update(_ input: PromptQuery?, store: WorkspaceStore) async {
        cancel()
        guard let input, input.current(store) else { return }
        let session = generation
        do {
            try await Task.sleep(for: .milliseconds(130))
            let commands = try await store.api.suggestions(id: input.item)
            guard !Task.isCancelled, session == generation, input.current(store), let state = store.detail else { return }
            let kind = input.marker == "/" ? "template" : "skill"
            var choices = commands.filter { $0.kind == kind && $0.document == nil && input.range.location == 0 }
            if input.marker == "@" {
                let docs = state.rows.filter { $0.active && $0.kind == "document" }.map {
                    PromptSuggestion(name: $0.name, kind: "document", description: "Attach document", document: $0.id)
                }
                choices = docs + choices
            }
            items = choices.filter {
                input.term.isEmpty || $0.name.localizedCaseInsensitiveContains(input.term)
            }
            capped = commands.contains { $0.capped == true }
            if items.isEmpty && input.leadingToken {
                let named = choices.filter { $0.document == nil }
                let near = CommandSpelling.hints(marker: input.marker, term: input.term, names: named.map(\.name))
                items = named.filter { near.contains($0.name) }
                guessing = !items.isEmpty
                if guessing { index = -1 }
            }
            query = input
        } catch ClientError.expired { store.refresh() }
        catch { /* Ordinary text and plan commands stay editable when offline. */ }
    }

    package func key(_ key: UInt16, selected: (Int) -> Void) -> Bool {
        if key == 53 && query != nil { cancel(); return true }
        guard !items.isEmpty else { return false }
        switch key {
        case 125: return move(1)
        case 126: return move(-1)
        case 36, 76, 48:
            guard index >= 0 else { return false }
            if !choosing { selected(index) }; return true
        default: return false
        }
    }

    package func move(_ step: Int) -> Bool {
        guard !items.isEmpty else { return false }
        index = index < 0 ? (step > 0 ? 0 : items.count - 1) : (index + step + items.count) % items.count
        return true
    }

    @discardableResult
    package func choose(_ position: Int, store: WorkspaceStore) async throws -> Int {
        guard !choosing else { throw CancellationError() }
        choosing = true
        let session = generation
        defer { if session == generation { cancel() } }
        guard let query, query.current(store), items.indices.contains(position) else {
            throw ClientError.rejected("The available suggestions changed. Choose again.")
        }
        let item = items[position]
        if let document = item.document {
            try store.attachDocument(document)
        } else {
            // Project files can change without a workspace revision. Confirm
            // the selected source, including its body, just before insertion.
            let latest = try await store.api.suggestions(id: query.item)
            guard !Task.isCancelled, session == generation else { throw CancellationError() }
            guard query.current(store), latest.contains(where: item.matches) else {
                throw ClientError.rejected("The available suggestions changed. Choose again.")
            }
        }
        let insertion = query.marker + item.name + " "
        store.draft?.text = (query.source as NSString).replacingCharacters(in: query.range, with: insertion)
        if item.kind == "template", let state = store.detail { store.draft?.choose(item, in: state) }
        return query.range.location + insertion.utf16.count
    }
    package init() {}
}
