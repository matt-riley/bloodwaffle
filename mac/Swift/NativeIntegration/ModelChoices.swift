import Foundation
import WaffleCore

extension NativeIntegration {
    static func verifyModels(api: WorkspaceAPI, server: String) async throws {
        let bounds = ProviderLimits(context: "4096", output: "4096")
        precondition((try? bounds.command(provider: "localtest")) == nil)
        for limits in [("2047","99"),("2000001","2048"),("24000","63"),("200000","128001"),("2.5","256")] {
            precondition((try? ProviderLimits(context: limits.0, output: limits.1).validated()) == nil)
        }
        var alias = NewProvider(name: "alias", baseURL: server, models: "custom", reasoning: true)
        alias.selectFormat(.messages)
        precondition(alias.baseURL == server)
        alias.thinkingMode = "manual"
        alias.limits = .compact
        let manual = try alias.command(key: "$BW_TEST_PROVIDER_KEY")
        precondition(manual.thinking == "manual" && manual.contextWindow == 8192 && manual.maxTokens == 2048)
        alias.selectFormat(.responses)
        let otherFormat = try alias.command(key: "")
        precondition(otherFormat.thinking == nil && alias.baseURL == server && alias.limits == .compact)
        let other = NewProvider(name: "plain", baseURL: server, models: "fast,reject", reasoning: false,
                                limits: ProviderLimits(context: "8192", output: "2048"))
        _ = try await api.perform(other.command(key: "$BW_TEST_PROVIDER_KEY"))
        let saved = try await api.providers().first { $0.name == "plain" }
        precondition(saved?.contextWindow == 8192 && saved?.maxTokens == 2048)
        _ = try await api.perform(ProviderLimits(context: "16384", output: "4096").command(provider: "plain"))
        _ = try await api.perform(Command(op: "models"))
        let edited = try await api.providers().first { $0.name == "plain" }
        precondition(edited?.contextWindow == 16384 && edited?.maxTokens == 4096)
        let targets = try await api.providerTargets()
        let checked = targets.first { $0.name == "plain/fast" }!
        precondition(checked.endpoint == server + "/chat/completions")
        try await api.checkProvider(checked)
        do {
            try await api.checkProvider(targets.first { $0.name == "plain/reject" }!)
            preconditionFailure("An HTTP rejection must fail the check")
        } catch ClientError.rejected(let message) {
            precondition(message == "The provider returned HTTP 401. Check the credentials and model ID.")
        }
        let parent = try await api.perform(Command(op: "create", id: 2, name: "Defaults", kind: "project"))
        let session = try await api.perform(Command(op: "create", id: parent.id, name: "Inherited", kind: "session"))
        let store = WorkspaceStore(api: api)
        defer { store.close() }
        store.select(session.id)
        try await eventually("inherited settings") { store.detail?.selected == session.id }
        let state = store.detail!
        var restored = Draft(state)
        restored.text = "Review this plan"
        restored.needsPlanReview = true
        precondition(restored.deliveryProblem(in: state) != nil)
        restored.needsPlanReview = false
        restored.attachments = [PromptAttachment(name: "report.md", size: 12, source: .pending)]
        precondition(restored.deliveryProblem(in: state) != nil)
        restored.audience = .team
        precondition(restored.deliveryProblem(in: state) == nil)
        restored.attachments = []
        restored.audience = .agent
        restored.model = "removed/unavailable"
        precondition(restored.deliveryProblem(in: state) != nil && restored.text == "Review this plan")
        restored.model = "localtest/test-model"
        precondition(restored.deliveryProblem(in: state) == nil)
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
        precondition(usage.summary.contains("300 input · unknown output · 45 cached"))
        let report = Data("""
        {"inputTokens":0,"outputTokens":0,"cachedTokens":0,"contextWindow":8192,"outputLimit":2048,
         "estimatedInput":540,"omitted":0,"shortened":0,
         "turn":{"requests":1,"inputReports":0,"outputReports":0,"cachedReports":0,"creationReports":0,
                 "inputTokens":0,"outputTokens":0,"cachedTokens":0,"creationTokens":0},
         "session":{"requests":2,"inputReports":1,"outputReports":1,"cachedReports":0,"creationReports":0,
                    "inputTokens":220,"outputTokens":11,"cachedTokens":0,"creationTokens":0}}
        """.utf8)
        let partial = try JSONDecoder().decode(ModelUsage.self, from: report)
        precondition(partial.summary.contains("Last request · unknown input · unknown output"))
        precondition(partial.summary.contains("Estimated input · 540"))
        precondition(partial.summary.contains("Turn · 1 request · unknown input · unknown output"))
        precondition(partial.summary.contains("Session · 2 requests · 220 input (1/2 reported) · 11 output (1/2 reported)"))
        _ = try await api.perform(Command(op: "remove-provider", name: "plain"))
    }
}
