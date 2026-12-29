import Foundation

extension NativeIntegration {
    static func verifyModels(api: WorkspaceAPI, server: String) async throws {
        let bounds = ProviderLimits(context: "4096", output: "4096")
        precondition((try? bounds.command(provider: "localtest")) == nil)
        for limits in [("2047","99"),("2000001","2048"),("24000","63"),("200000","128001"),("2.5","256")] {
            precondition((try? ProviderLimits(context: limits.0, output: limits.1).validated()) == nil)
        }
        let other = NewProvider(name: "plain", baseURL: server, models: "fast", reasoning: false,
                                limits: ProviderLimits(context: "8192", output: "2048"))
        _ = try await api.perform(other.command(key: "$BW_TEST_PROVIDER_KEY"))
        let saved = try await api.providers().first { $0.name == "plain" }
        precondition(saved?.contextWindow == 8192 && saved?.maxTokens == 2048)
        _ = try await api.perform(ProviderLimits(context: "16384", output: "4096").command(provider: "plain"))
        _ = try await api.perform(Command(op: "models"))
        let edited = try await api.providers().first { $0.name == "plain" }
        precondition(edited?.contextWindow == 16384 && edited?.maxTokens == 4096)
        let parent = try await api.perform(Command(op: "create", id: 2, name: "Defaults", kind: "project"))
        let session = try await api.perform(Command(op: "create", id: parent.id, name: "Inherited", kind: "session"))
        let store = WorkspaceStore(api: api)
        defer { store.close() }
        store.select(session.id)
        try await eventually("inherited settings") { store.detail?.selected == session.id }
        let state = store.detail!
        precondition(state.effectiveModel("") == "localtest/alternate")
        precondition(state.levels(model: "plain/fast") == ["", "default"])
        precondition(state.levels(model: "").contains("medium"))
        store.draft?.text = "Do not send unsupported"
        store.draft?.model = "plain/fast"
        precondition(store.draft?.problem(in: state) != nil)
        await store.send()
        precondition(store.error != nil && store.draft?.text == "Do not send unsupported")
        store.error = nil
        store.draft?.thinking = "default"
        _ = try await api.perform(Command(op: "defaults", id: parent.id, model: "localtest/test-model"))
        store.refresh()
        try await eventually("changed parent defaults") { store.detail?.effectiveModel("") == "localtest/test-model" }
        precondition(store.draft?.model == "plain/fast" && store.draft?.thinking == "default")
        precondition(store.draft?.problem(in: store.detail!) == nil)
        store.discardComposer()
        store.draft?.text = "Retain unsent"
        _ = try await api.perform(Command(op: "defaults", id: session.id, model: "plain/fast", thinking: "default"))
        store.refresh()
        try await eventually("adopt unmodified settings") { store.draft?.model == "plain/fast" }
        precondition(store.draft?.text == "Retain unsent")
        let missing = try await api.read(id: 2, frame: "missing-default", revision: 0, instance: "")!.0
        var draft = Draft(missing)
        precondition(draft.problem(in: missing) != nil)
        draft.model = "localtest/test-model"
        precondition(draft.problem(in: missing) == nil)
        let usage = missing.usage!
        precondition(usage.summary.contains("cached") && usage.summary.contains("omitted") && usage.summary.contains("shortened"))
        _ = try await api.perform(Command(op: "remove-provider", name: "plain"))
    }
}
