import Foundation

enum SettingsPage: String, Identifiable {
    case providers = "Providers"
    case add = "Add provider"
    case defaults = "Agent"
    case tools = "Coding tools"
    case recovery = "Drafts"
    case account = "Account"
    case people = "People"
    var id: Self { self }
}

enum ProviderFormat: String, CaseIterable, Codable {
    case chat = "openai-completions"
    case responses = "openai-responses"
    case messages = "anthropic-messages"

    var title: String {
        switch self {
        case .chat: "OpenAI-compatible chat"
        case .responses: "OpenAI Responses"
        case .messages: "Anthropic Messages"
        }
    }

    var baseURL: String {
        self == .messages ? "https://api.anthropic.com" : "https://api.openai.com/v1"
    }
}

// The server returns only a credential indicator. Never fetch or prefill keys.
struct ProviderCard: Decodable, Identifiable {
    let name, api, baseUrl: String
    let models: [String]
    let credential: Bool
    let contextWindow, maxTokens: Int?
    let reasoning: Bool?
    let thinkingMode: String?
    var id: String { name }
}

struct ProviderTarget: Decodable, Identifiable {
    let name, endpoint, catalog: String
    var id: String { name }
}

struct NewProvider {
    var name = ""
    var format = ProviderFormat.chat
    var baseURL = ProviderFormat.chat.baseURL
    var models = ""
    var reasoning = false
    var thinkingMode = ""
    var limits = ProviderLimits()

    mutating func selectFormat(_ next: ProviderFormat) {
        if baseURL == format.baseURL { baseURL = next.baseURL }
        format = next
    }

    func command(key: String) throws -> Command {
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

struct ToolPolicy: Codable, Equatable {
    var own, read, write, edit, bash, confirm: Bool
    var maxBytes, maxLines: Int
}

struct AgentSettings: Decodable, Equatable {
    var folder, model, thinking, instructions: String
    let inheritedModel, inheritedThinking: String?
    var trusted: Bool
    var coding: ToolPolicy
    let effective: ToolPolicy

    static func label(_ level: String) -> String {
        switch level {
        case "": "Inherit"
        case "default": "Provider default"
        default: level.capitalized
        }
    }

    func choiceError(in state: Snapshot) -> String? {
        if let name = state.effectiveModel(model, inherited: inheritedModel ?? ""), !state.models.contains(name) {
            return "This model is unavailable. Choose another model or inherit a default."
        }
        let current = state.effectiveThinking(thinking, inherited: inheritedThinking ?? "")
        if state.modelOptions != nil && !state.levels(model: model, inherited: inheritedModel ?? "").contains(current) {
            return "This thinking level isn’t available for the model. Choose Provider default or a supported level."
        }
        return nil
    }

    func defaultsCommand(for place: Place) -> Command {
        let project = place.kind == "project"
        return Command(op: "defaults", id: place.id, text: instructions, model: model, thinking: thinking,
                       flag: project && !folder.isEmpty && trusted, folder: project ? folder : "")
    }

    func toolsCommand(for place: Place) -> Command {
        var policy = coding
        if place.id == 1 { policy.own = true }
        if !policy.own {
            policy = effective
            policy.own = false
        }
        return Command(op: "coding", id: place.id, coding: policy)
    }
}

struct ProviderLimits: Equatable {
    static let compact = ProviderLimits(context: "8192", output: "2048")
    var context = "32768"
    var output = "8192"

    func validated() throws -> (context: Int, output: Int) {
        guard let context = Int(context), (2048...2_000_000).contains(context) else {
            throw ClientError.rejected("Choose a context window from 2,048 to 2,000,000 tokens.")
        }
        guard let output = Int(output), (64...128_000).contains(output), output < context else {
            throw ClientError.rejected("Choose 64–128,000 output tokens, below the context window.")
        }
        return (context, output)
    }

    func command(provider: String, thinking: String? = nil) throws -> Command {
        let values = try validated()
        return Command(op: "provider-limits", name: provider, thinking: thinking,
                       contextWindow: values.context, maxTokens: values.output)
    }
}

struct ModelOptions: Decodable {
    let name: String
    let levels: [String]
    let contextWindow, maxTokens: Int?
}

extension ModelOptions {
    var limits: String? {
        guard let contextWindow, let maxTokens else { return nil }
        return "\(contextWindow.formatted()) context · \(maxTokens.formatted()) output tokens"
    }
}

struct UsageTotals: Decodable {
    let requests, inputReports, outputReports, cachedReports, creationReports: UInt64
    let inputTokens, outputTokens, cachedTokens, creationTokens: UInt64

    func details(_ title: String, last: Bool = false) -> UsageDetails {
        var items: [String] = []
        if !last { items.append("\(requests) " + (requests == 1 ? "request" : "requests")) }
        func add(_ name: String, _ count: UInt64, _ reports: UInt64, required: Bool = false) {
            if reports == 0 {
                if required { items.append("unknown " + name) }
                return
            }
            let coverage = reports < requests ? " (\(reports)/\(requests) reported)" : ""
            items.append("\(count) \(name)" + coverage)
        }
        add("input", inputTokens, inputReports, required: true)
        add("output", outputTokens, outputReports, required: true)
        add("cached", cachedTokens, cachedReports)
        add("cache creation", creationTokens, creationReports)
        return UsageDetails(title: title, items: items)
    }
}

struct UsageDetails {
    let title: String
    let items: [String]
}

struct ModelUsage: Decodable {
    let inputTokens, outputTokens, cachedTokens, contextWindow, outputLimit: UInt64
    let estimatedInput, omitted, shortened: UInt64
    let creationTokens: UInt64?
    let inputKnown, outputKnown, cachedKnown, creationKnown: Bool?
    let turn, session: UsageTotals?

    var details: [UsageDetails] {
        let latest = UsageTotals(requests: 1,
                                 inputReports: inputKnown == true || inputTokens > 0 ? 1 : 0,
                                 outputReports: outputKnown == true || outputTokens > 0 ? 1 : 0,
                                 cachedReports: cachedKnown == true || cachedTokens > 0 ? 1 : 0,
                                 creationReports: creationKnown == true || (creationTokens ?? 0) > 0 ? 1 : 0,
                                 inputTokens: inputTokens, outputTokens: outputTokens,
                                 cachedTokens: cachedTokens, creationTokens: creationTokens ?? 0)
        var lines = [latest.details("Last request", last: true)]
        if let turn, turn.requests > 0 { lines.append(turn.details("Turn")) }
        if let session, session.requests > 0 { lines.append(session.details("Session")) }
        var budget = ["\(estimatedInput)", "\(contextWindow) context", "\(outputLimit) output limit"]
        if omitted != 0 { budget.append("\(omitted) older messages omitted") }
        if shortened != 0 { budget.append("\(shortened) tool results shortened") }
        lines.append(UsageDetails(title: "Estimated input", items: budget))
        return lines
    }

    var summary: String {
        details.map { ([$0.title] + $0.items).joined(separator: " · ") }.joined(separator: "\n")
    }
}

extension Snapshot {
    func effectiveModel(_ model: String, inherited: String? = nil) -> String? {
        if !model.isEmpty { return model }
        let parent = inherited ?? inheritedModel ?? ""
        if !parent.isEmpty { return parent }
        return missingDefault == true ? nil : models.first
    }

    func effectiveThinking(_ level: String, inherited: String? = nil) -> String {
        level.isEmpty ? (inherited ?? inheritedThinking ?? "") : level
    }

    func options(model: String, inherited: String? = nil) -> ModelOptions? {
        let current = effectiveModel(model, inherited: inherited)
        return modelOptions?.first { $0.name == current }
    }

    func levels(model: String, inherited: String? = nil) -> [String] {
        options(model: model, inherited: inherited)?.levels ?? ["", "default"]
    }
}
