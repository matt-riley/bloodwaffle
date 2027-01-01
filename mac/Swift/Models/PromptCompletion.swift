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
        if starter.selectsInspect && detail?.supportsInspect == true {
            draft?.audience = .inspect
            draft?.plan = nil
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
    package let visit, draft: UUID
    private let connection: ObjectIdentifier
    private let folder, textBytes: Data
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
}

@MainActor @Observable
package final class PromptSuggestions {
    package private(set) var items: [PromptSuggestion] = []
    package private(set) var index = 0
    package private(set) var query: PromptQuery?
    private var generation = UUID()
    package private(set) var choosing = false

    package func cancel() {
        query = nil
        generation = UUID()
        choosing = false
        items = []
        index = 0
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
            items = Array(choices.filter {
                input.term.isEmpty || $0.name.localizedCaseInsensitiveContains(input.term)
            }.prefix(12))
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
        case 36, 76, 48: if !choosing { selected(index) }; return true
        default: return false
        }
    }

    package func move(_ step: Int) -> Bool {
        guard !items.isEmpty else { return false }
        index = (index + step + items.count) % items.count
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
            guard query.current(store), latest.contains(item) else {
                throw ClientError.rejected("The available suggestions changed. Choose again.")
            }
        }
        let insertion = query.marker + item.name + " "
        store.draft?.text = (query.source as NSString).replacingCharacters(in: query.range, with: insertion)
        return query.range.location + insertion.utf16.count
    }
    package init() {}
}
