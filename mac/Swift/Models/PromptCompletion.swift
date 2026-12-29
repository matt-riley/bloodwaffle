import Foundation
import Observation

enum PromptStarter: String, CaseIterable {
    case explore = "Explore code", review = "Review changes", tests = "Find tests"

    var prompt: String {
        switch self {
        case .explore: "Give me a tour of this project. Where does it start, and how do the main pieces fit together?"
        case .review: "Review the uncommitted changes for bugs and missing tests. Point to the relevant files and lines without editing anything."
        case .tests: "Where are the tests for this project? Show me how to run a single test and the full suite."
        }
    }
}

extension WorkspaceStore {
    var canSuggest: Bool {
        guard let state = detail, let outgoing = draft else { return false }
        return !busy && !closed && !expired && !reviewingClose && offline == nil && state.canReview &&
            !state.models.isEmpty && state.current?.running == false && outgoing.audience == .agent &&
            outgoing.plan == nil && !outgoing.needsPlanReview
    }

    func insertStarter(_ starter: PromptStarter) {
        guard canSuggest, draft?.hasContent == false else { return }
        draft?.text = starter.prompt
        focusComposer += 1
    }
}

struct PromptQuery: Equatable {
    let source, instance, folder, marker, term: String
    let item, revision: UInt64
    let range: NSRange
    let visit: UUID

    @MainActor init?(_ store: WorkspaceStore, cursor: NSRange) {
        guard store.canSuggest, let text = store.draft?.text, let state = store.detail,
              cursor.length == 0, let caret = Range(cursor, in: text)?.lowerBound else { return nil }
        let prefix = text[..<caret]
        let start = prefix.lastIndex(where: \.isWhitespace).map { prefix.index(after: $0) } ?? prefix.startIndex
        let token = prefix[start...]
        guard token.first == "@" || token.first == "/" && token.startIndex == text.startIndex else { return nil }
        marker = String(token.prefix(1))
        term = String(token.dropFirst())
        guard !term.contains(marker), marker != "/" || term != "plan" else { return nil }
        source = text
        instance = store.instance
        folder = state.folder
        item = state.selected
        revision = state.revision
        visit = store.navigation
        range = NSRange(token.startIndex..<caret, in: text)
    }

    @MainActor func current(_ store: WorkspaceStore) -> Bool {
        store.canSuggest && store.navigation == visit && store.instance == instance &&
            store.detail?.selected == item && store.detail?.revision == revision &&
            store.detail?.folder.utf8.elementsEqual(folder.utf8) == true &&
            store.draft?.text.utf8.elementsEqual(source.utf8) == true
    }
}

struct PromptSuggestion: Decodable, Equatable {
    let name, kind, description: String
    var document: UInt64?
}

@MainActor @Observable
final class PromptSuggestions {
    private(set) var items: [PromptSuggestion] = []
    private(set) var index = 0
    private(set) var query: PromptQuery?
    private var generation = UUID()

    func cancel() {
        query = nil
        generation = UUID()
        items = []
        index = 0
    }

    func update(_ input: PromptQuery?, store: WorkspaceStore) async {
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
            items = Array(choices.filter {
                input.term.isEmpty || $0.name.localizedCaseInsensitiveContains(input.term)
            }.prefix(12))
            query = input
        } catch ClientError.expired { store.refresh() }
        catch { /* Ordinary text and plan commands stay editable when offline. */ }
    }

    func key(_ key: UInt16, store: WorkspaceStore, selected: (Int) -> Void) throws -> Bool {
        guard !items.isEmpty else { return false }
        switch key {
        case 125: return move(1)
        case 126: return move(-1)
        case 36, 76, 48: selected(try choose(index, store: store)); return true
        case 53: cancel(); return true
        default: return false
        }
    }

    func move(_ step: Int) -> Bool {
        guard !items.isEmpty else { return false }
        index = (index + step + items.count) % items.count
        return true
    }

    @discardableResult
    func choose(_ position: Int, store: WorkspaceStore) throws -> Int {
        defer { cancel() }
        guard let query, query.current(store), items.indices.contains(position) else {
            throw ClientError.rejected("The available suggestions changed. Choose again.")
        }
        let item = items[position]
        if let document = item.document { try store.attachDocument(document) }
        let insertion = query.marker + item.name + " "
        store.draft?.text = (query.source as NSString).replacingCharacters(in: query.range, with: insertion)
        return query.range.location + insertion.utf16.count
    }
}
