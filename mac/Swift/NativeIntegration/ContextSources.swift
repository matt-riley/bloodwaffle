import Foundation
import WaffleCore

extension NativeIntegration {
    private static func contextUsage(_ fields: String) throws -> ModelUsage {
        try JSONDecoder().decode(ModelUsage.self, from: Data("""
        {"inputTokens":1,"outputTokens":1,"cachedTokens":0,"contextWindow":8192,"outputLimit":1024,
         "estimatedInput":7000,\(fields)}
        """.utf8))
    }

    static func verifyContextSources(api: WorkspaceAPI) async throws {
        // A short request, an older server and the current record.
        let short = try contextUsage("\"omitted\":0,\"shortened\":0,\"recall\":{\"tokens\":0,\"unclear\":false,\"dropped\":0,\"sources\":[]}")
        precondition(!short.contextShortened)
        let old = try contextUsage("\"omitted\":3,\"shortened\":1")
        precondition(old.recall == nil && old.contextShortened)
        precondition(old.contextNotes() == ["3 older messages omitted", "1 tool result shortened"])

        let parent = try await api.perform(Command(op: "create", id: 2, name: "Sources", kind: "session"))
        _ = try await api.perform(Command(op: "message", id: parent.id, text: "Keep the\nold name."))
        _ = try await api.perform(Command(op: "message", id: parent.id, text: "Something newer."))
        let store = WorkspaceStore(api: api)
        defer { store.close() }
        store.select(parent.id)
        try await eventually("context session") { store.detail?.selected == parent.id }
        let state = store.detail!
        let entry = state.events.first { $0.text == "Keep the\nold name." }!

        let usage = try contextUsage("""
        "omitted":2,"shortened":0,"recall":{"tokens":90,"unclear":true,"dropped":1,"sources":[
         {"event":\(entry.id),"kind":"correction","state":"included"},
         {"event":999999,"kind":"task","state":"unavailable"},
         {"event":\(entry.id),"kind":"constraint","state":"excluded"},
         {"event":1,"kind":"later-kind","state":"later-state"},
         {"event":0,"kind":"check","state":"included"}]}
        """)
        let notes = usage.contextNotes()
        precondition(notes.contains("Earlier messages quoted · about 90 tokens"))
        precondition(notes.contains("The start of this task is unclear") && notes.contains("1 earlier instruction no longer tracked"))
        let sources = usage.recall!.sources
        precondition(sources.map(\.title) == ["Correction", "Task as first requested", "Instruction", "Earlier message", "Failed check"])
        precondition(sources.map(\.status) == ["Included for the model", "No longer stored", "Left out after an access change", "Not included", "Included for the model"])

        // A source without a message offers neither action.
        precondition(sources[4].entry(in: state.events) == nil && !sources[4].canQuote)
        precondition(sources[4].missing == "No message records this" && sources[1].missing == "Original message unavailable")

        // Quoting keeps the draft, its audience and every earlier event.
        store.chooseMode(.team)
        store.draft?.text = "My note"
        store.quoteSource(sources[0], displayed: state)
        let draft = store.draft!
        precondition(draft.audience == .team && draft.text.hasPrefix("My note\n\nQuoted from "))
        precondition(draft.text.contains(" · message \(entry.id) · ") && draft.text.hasSuffix("\n> Keep the\n> old name.\n\n"))
        store.quoteSource(sources[1], displayed: state)
        precondition(store.error == "This message is no longer available." && store.draft == draft)
        store.error = nil
        store.quoteSource(sources[2], displayed: state)
        precondition(store.error == nil && store.draft == draft)
        store.quoteSource(sources[4], displayed: state)
        precondition(store.error == nil && store.draft == draft)
        let current = try await api.read(id: parent.id, frame: "context", revision: 0, instance: "")!.0
        precondition(current.events.map(\.id) == state.events.map(\.id))

        store.openSource(999_999, displayed: state)
        precondition(store.error == "This message is no longer available." && !store.navigating)
        store.openSource(entry.id, displayed: state)
        try await eventually("source message") { store.detail?.selected == parent.id && store.revealedEvent == entry.id }
        precondition(store.draft == draft)

        store.draft?.text = String(repeating: "x", count: 65530)
        store.quoteSource(sources[0], displayed: store.detail!)
        precondition(store.draft?.text.utf8.count == 65530 && store.error == "This quote does not fit in the draft.")
        store.discardComposer()
    }
}
