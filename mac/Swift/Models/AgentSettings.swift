import Foundation

package enum SettingsPage: String, Identifiable {
    case providers = "Providers"
    case add = "Add provider"
    case defaults = "Agent"
    case tools = "Coding tools"
    case runLimits = "Run limits"
    case recovery = "Drafts"
    case account = "Account"
    case people = "People and groups"
    package var id: Self { self }
}

package enum ProviderFormat: String, CaseIterable, Codable {
    case chat = "openai-completions"
    case responses = "openai-responses"
    case messages = "anthropic-messages"

    package var title: String {
        switch self {
        case .chat: "OpenAI-compatible chat"
        case .responses: "OpenAI Responses"
        case .messages: "Anthropic Messages"
        }
    }

    package var baseURL: String {
        self == .messages ? "https://api.anthropic.com" : "https://api.openai.com/v1"
    }
}

// The server returns only a credential indicator. Never fetch or prefill keys.
package struct ProviderCard: Decodable, Identifiable {
    package let name, api, baseUrl: String
    package let models: [String]
    package let credential: Bool
    package let contextWindow, maxTokens: Int?
    package let reasoning: Bool?
    package let thinkingMode: String?
    package var id: String { name }
}

package struct ProviderTarget: Decodable, Identifiable {
    package let name, endpoint, catalog: String
    package var id: String { name }
}

package struct NewProvider: Equatable {
    package var name = ""
    package var format = ProviderFormat.chat
    package var baseURL = ProviderFormat.chat.baseURL
    package var models = ""
    package var reasoning = false
    package var thinkingMode = ""
    package var limits = ProviderLimits()

    package init(name: String = "", format: ProviderFormat = .chat, baseURL: String = ProviderFormat.chat.baseURL,
                 models: String = "", reasoning: Bool = false, thinkingMode: String = "",
                 limits: ProviderLimits = ProviderLimits()) {
        self.name = name
        self.format = format
        self.baseURL = baseURL
        self.models = models
        self.reasoning = reasoning
        self.thinkingMode = thinkingMode
        self.limits = limits
    }

    package mutating func selectFormat(_ next: ProviderFormat) {
        if baseURL == format.baseURL { baseURL = next.baseURL }
        format = next
    }

    package func command(key: String) throws -> Command {
        let provider = name.trimmingCharacters(in: .whitespacesAndNewlines)
        guard (1...60).contains(provider.utf8.count), !provider.contains("/") else {
            throw ClientError.rejected("Enter a provider name of up to 60 bytes without a slash.")
        }
        let raw = baseURL.trimmingCharacters(in: .whitespacesAndNewlines)
        guard let parts = URLComponents(string: raw), let host = parts.host?.lowercased(), !host.isEmpty,
              let scheme = parts.scheme?.lowercased(),
              let address = raw.wholeMatch(of: #/[a-zA-Z]+://([^/]+)(/.*)?/#),
              !address.1.hasSuffix(":"), !address.1.contains("%"), !raw.contains("@"),
              parts.user == nil, parts.password == nil, parts.query == nil, parts.fragment == nil,
              !raw.contains("\\"), !raw.contains("\0"), !raw.contains(where: \.isWhitespace),
              parts.port.map({ (1...65535).contains($0) }) ?? true,
              scheme == "https" || (scheme == "http" && parts.port != nil &&
                ["localhost", "127.0.0.1", "[::1]", "host.docker.internal"].contains(host)) else {
            throw ClientError.rejected("Use an HTTPS base URL or a local HTTP address with a port. Omit credentials, queries and fragments.")
        }
        // Only scheme and host spelling are interchangeable. Keep a custom
        // provider path, including case and percent escapes, byte for byte.
        let url = scheme + "://" + address.1.lowercased() + String(address.2 ?? "")
        let ids = models.components(separatedBy: ",").map { $0.trimmingCharacters(in: .whitespacesAndNewlines) }
        guard (1...64).contains(ids.count), ids.allSatisfy({ !$0.isEmpty }) else {
            throw ClientError.rejected("Enter one to 64 model IDs separated by commas.")
        }
        guard Set(ids).count == ids.count else {
            throw ClientError.rejected("Choose unique model IDs for each provider.")
        }
        let values = try limits.validated()
        return Command(op: "add-provider", name: provider, kind: format.rawValue, text: key,
                       model: ids.joined(separator: ","), thinking: reasoning && format == .messages ? thinkingMode : nil,
                       flag: reasoning, folder: url,
                       contextWindow: values.context, maxTokens: values.output)
    }
}

package struct ToolPolicy: Codable, Equatable {
    package var own, read, write, edit, bash, confirm: Bool
    package var maxBytes, maxLines: Int
}

package struct RunLimits: Codable, Equatable, Sendable {
    package let requests, minutes, tokens: UInt64

    package var summary: String {
        let threshold = tokens > 0 ? quantity(tokens, "token", locale: .current) : "No token threshold"
        return [quantity(requests, "request", locale: .current), quantity(minutes, "active minute", locale: .current), threshold]
            .joined(separator: " · ")
    }
}

package struct RunLimitFields: Equatable {
    package var requests, minutes, tokens: String

    package init(_ limits: RunLimits?) {
        requests = String(limits?.requests ?? 80)
        minutes = String(limits?.minutes ?? 60)
        tokens = limits.flatMap { $0.tokens == 0 ? nil : String($0.tokens) } ?? ""
    }

    package func command(for place: Place) throws -> Command {
        guard let requests = UInt64(requests), (1...80).contains(requests),
              let minutes = UInt64(minutes), (1...60).contains(minutes),
              let tokens = tokens.isEmpty ? 0 : UInt64(tokens),
              self.tokens.isEmpty || (1...9_007_199_254_740_991).contains(tokens) else {
            throw ClientError.rejected("Enter 1–80 requests, 1–60 active minutes and an optional positive token threshold up to 9,007,199,254,740,991.")
        }
        var command = Command(op: "run-limits", id: place.id)
        command.limits = RunLimits(requests: requests, minutes: minutes, tokens: tokens)
        return command
    }
}

package struct CheckRecipe: Codable, Equatable {
    package var command: String
    package var directory: String
    package var prefix: String
    package var kind: String
    package var repeatable: Bool?

    package init(command: String = "", directory: String = "", prefix: String = "", kind: String = "test") {
        self.command = command
        self.directory = directory
        self.prefix = prefix
        self.kind = kind
    }
}

package struct CheckListing: Decodable, Equatable {
    package let command, directory, prefix, kind, source, identity: String
    package let reason: String?
}

package struct AgentSettings: Decodable, Equatable {
    package private(set) var limits, effectiveLimits: RunLimits?
    package let inheritedLimits: RunLimits?

    package mutating func commitRunLimits(_ saved: RunLimits?) {
        limits = saved
        // Only a new server snapshot can confirm the effective inherited policy.
        effectiveLimits = nil
    }
    package var folder, model, thinking, instructions: String
    package let inheritedModel, inheritedThinking: String?
    package var trusted: Bool
    package var coding: ToolPolicy
    package let effective: ToolPolicy
    package var checks: [CheckRecipe]
    package let effectiveChecks: [CheckListing]
    package let checksActive: Bool
    package let checksError: String

    package static func label(_ level: String) -> String {
        switch level {
        case "": "Inherit"
        case "default": "Provider default"
        default: level.capitalized
        }
    }

    package func choiceError(in state: Snapshot) -> String? {
        if let name = state.effectiveModel(model, inherited: inheritedModel ?? ""), !state.models.contains(name) {
            return "This model is unavailable. Choose another model or inherit a default."
        }
        let current = state.effectiveThinking(thinking, inherited: inheritedThinking ?? "")
        if state.modelOptions != nil && !state.levels(model: model, inherited: inheritedModel ?? "").contains(current) {
            return "This thinking level isn’t available for the model. Choose Provider default or a supported level."
        }
        return nil
    }

    package func defaultsCommand(for place: Place) -> Command {
        let project = place.kind == "project"
        let trust = project && !folder.isEmpty && trusted
        return Command(op: "defaults", id: place.id, text: instructions, model: model, thinking: thinking,
                       flag: trust, folder: project ? folder : "")
    }

    package func toolsCommand(for place: Place) -> Command {
        var policy = coding
        if place.id == 1 { policy.own = true }
        if !policy.own {
            policy = effective
            policy.own = false
        }
        return Command(op: "coding", id: place.id, coding: policy)
    }

    package func canOfferRepeatApproval(saved: AgentSettings?) -> Bool {
        trusted && !folder.isEmpty && saved?.trusted == true && saved?.folder == folder
    }

    package func checksCommand(for place: Place) -> Command {
        Command(op: "checks", id: place.id, checks: checks)
    }
}

package struct ProviderLimits: Equatable {
    package static let compact = ProviderLimits(context: "8192", output: "2048")
    package var context = "32768"
    package var output = "8192"

    package func validated() throws -> (context: Int, output: Int) {
        guard let context = Int(context), (2048...2_000_000).contains(context) else {
            throw ClientError.rejected("Choose a context window from 2,048 to 2,000,000 tokens.")
        }
        guard let output = Int(output), (64...128_000).contains(output), output < context else {
            throw ClientError.rejected("Choose 64–128,000 output tokens, below the context window.")
        }
        return (context, output)
    }

    package func command(provider: String, thinking: String? = nil) throws -> Command {
        let values = try validated()
        return Command(op: "provider-limits", name: provider, thinking: thinking,
                       contextWindow: values.context, maxTokens: values.output)
    }
    package init(context: String = "32768", output: String = "8192") {
        self.context = context
        self.output = output
    }
}

package struct ModelOptions: Decodable {
    package let name: String
    package let levels: [String]
    package let contextWindow, maxTokens: Int?
}

extension ModelOptions {
    package var limits: String? {
        guard let contextWindow, let maxTokens else { return nil }
        return "\(contextWindow.formatted()) context · \(maxTokens.formatted()) output tokens"
    }
}

func quantity(_ count: UInt64, _ unit: String, locale: Locale) -> String {
    count.formatted(.number.locale(locale)) + " " + unit + (count == 1 ? "" : "s")
}

package struct UsageTotals: Decodable {
    package let requests, inputReports, outputReports, cachedReports, creationReports: UInt64
    package let inputTokens, outputTokens, cachedTokens, creationTokens: UInt64

    package func details(_ title: String, last: Bool = false, locale: Locale) -> UsageDetails {
        var items: [String] = []
        if !last { items.append(quantity(requests, "request", locale: locale)) }
        func add(_ name: String, _ count: UInt64, _ reports: UInt64, required: Bool = false) {
            if reports == 0 {
                if required { items.append("unknown " + name + " tokens") }
                return
            }
            let format = IntegerFormatStyle<UInt64>().locale(locale)
            let coverage = reports < requests ? " (\(reports.formatted(format))/\(requests.formatted(format)) reported)" : ""
            items.append(quantity(count, name + " token", locale: locale) + coverage)
        }
        add("input", inputTokens, inputReports, required: true)
        add("output", outputTokens, outputReports, required: true)
        add("cached", cachedTokens, cachedReports)
        add("cache creation", creationTokens, creationReports)
        return UsageDetails(title: title, items: items)
    }
}

package struct UsageDetails {
    package let title: String
    package let items: [String]
}

package struct RunStatus: Decodable {
    package let limits: RunLimits
    package let elapsedMs: UInt64
    package let reason: String
}

package struct ModelUsage: Decodable {
    package let run: RunStatus?
    package let jev: UsageTotals?
    package var available: Bool { contextWindow > 0 || run != nil }
    package let inputTokens, outputTokens, cachedTokens, contextWindow, outputLimit: UInt64
    package let estimatedInput, omitted, shortened: UInt64
    package let creationTokens: UInt64?
    package let inputKnown, outputKnown, cachedKnown, creationKnown: Bool?
    package let turn, session: UsageTotals?
    package let recall: ContextRecall?

    package func details(locale: Locale = .current) -> [UsageDetails] {
        let latest = UsageTotals(requests: 1,
                                 inputReports: inputKnown == true || inputTokens > 0 ? 1 : 0,
                                 outputReports: outputKnown == true || outputTokens > 0 ? 1 : 0,
                                 cachedReports: cachedKnown == true || cachedTokens > 0 ? 1 : 0,
                                 creationReports: creationKnown == true || (creationTokens ?? 0) > 0 ? 1 : 0,
                                 inputTokens: inputTokens, outputTokens: outputTokens,
                                 cachedTokens: cachedTokens, creationTokens: creationTokens ?? 0)
        var lines: [UsageDetails] = []
        if let run {
            let attempts = (turn?.requests ?? 0) + (jev?.requests ?? 0)
            var items = ["\(attempts) of " + quantity(run.limits.requests, "request", locale: locale),
                         quantity(run.elapsedMs / 1000, "active second", locale: locale) + " of " +
                         quantity(run.limits.minutes, "minute", locale: locale)]
            if run.limits.tokens > 0 { items.append(quantity(run.limits.tokens, "token", locale: locale) + " threshold") }
            if !run.reason.isEmpty { items.append(run.reason) }
            lines.append(UsageDetails(title: "Run", items: items))
        }
        if contextWindow > 0 { lines.append(latest.details("Last request", last: true, locale: locale)) }
        if let jev, jev.requests > 0 { lines.append(jev.details("Jev · Advisory", locale: locale)) }
        if let turn, turn.requests > 0 { lines.append(turn.details("Turn", locale: locale)) }
        if let session, session.requests > 0 { lines.append(session.details("Session", locale: locale)) }
        guard contextWindow > 0 || estimatedInput > 0 else { return lines }
        let output = outputLimit > 0 ? quantity(outputLimit, "token", locale: locale) : "unknown"
        var budget = [quantity(estimatedInput, "token", locale: locale),
                      contextWindow > 0 ? "Context window " + quantity(contextWindow, "token", locale: locale) : "Context window unknown",
                      "Output limit " + output]
        if omitted != 0 { budget.append(quantity(omitted, "older message", locale: locale) + " omitted") }
        if shortened != 0 { budget.append(quantity(shortened, "tool result", locale: locale) + " shortened") }
        lines.append(UsageDetails(title: "Estimated input", items: budget))
        return lines
    }

    package var summary: String {
        details().map { ([$0.title] + $0.items).joined(separator: " · ") }.joined(separator: "\n")
    }
}

extension Snapshot {
    package func effectiveModel(_ model: String, inherited: String? = nil) -> String? {
        if !model.isEmpty { return model }
        let parent = inherited ?? inheritedModel ?? ""
        if !parent.isEmpty { return parent }
        return missingDefault == true ? nil : models.first
    }

    package func effectiveThinking(_ level: String, inherited: String? = nil) -> String {
        level.isEmpty ? (inherited ?? inheritedThinking ?? "") : level
    }

    package func options(model: String, inherited: String? = nil) -> ModelOptions? {
        let current = effectiveModel(model, inherited: inherited)
        return modelOptions?.first { $0.name == current }
    }

    package func levels(model: String, inherited: String? = nil) -> [String] {
        options(model: model, inherited: inherited)?.levels ?? ["", "default"]
    }
}
