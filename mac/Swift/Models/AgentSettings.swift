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
    var id: String { name }
}

struct NewProvider {
    var name = ""
    var format = ProviderFormat.chat
    var baseURL = ProviderFormat.chat.baseURL
    var models = ""
    var reasoning = false
    var limits = ProviderLimits()

    func command(key: String) throws -> Command {
        let provider = name.trimmingCharacters(in: .whitespacesAndNewlines)
        guard (1...60).contains(provider.utf8.count), !provider.contains("/") else {
            throw ClientError.rejected("Enter a provider name of up to 60 bytes without a slash.")
        }
        let url = baseURL.trimmingCharacters(in: .whitespacesAndNewlines)
        guard let parts = URLComponents(string: url), let host = parts.host, !host.isEmpty,
              parts.user == nil, parts.password == nil, parts.query == nil, parts.fragment == nil,
              !url.contains("\\"), !url.contains(where: \.isWhitespace),
              parts.port.map({ (1...65535).contains($0) }) ?? true,
              parts.scheme == "https" || (parts.scheme == "http" && parts.port != nil &&
                ["localhost", "127.0.0.1", "[::1]", "host.docker.internal"].contains(host)) else {
            throw ClientError.rejected("Use an HTTPS base URL or a local HTTP address with a port. Omit credentials, queries and fragments.")
        }
        let ids = models.components(separatedBy: ",").map { $0.trimmingCharacters(in: .whitespacesAndNewlines) }
        guard (1...64).contains(ids.count), ids.allSatisfy({ !$0.isEmpty }) else {
            throw ClientError.rejected("Enter one to 64 model IDs separated by commas.")
        }
        let values = try limits.validated()
        return Command(op: "add-provider", name: provider, kind: format.rawValue, text: key,
                       model: ids.joined(separator: ","), flag: reasoning, folder: url,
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

    func command(provider: String) throws -> Command {
        let values = try validated()
        return Command(op: "provider-limits", name: provider, contextWindow: values.context, maxTokens: values.output)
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

struct ModelUsage: Decodable {
    let inputTokens, outputTokens, cachedTokens, contextWindow, outputLimit: UInt64
    let estimatedInput, omitted, shortened: UInt64

    var summary: String {
        var parts = [inputTokens == 0 ? "\(estimatedInput) estimated input" : "\(inputTokens) input (provider)"]
        if outputTokens != 0 { parts.append("\(outputTokens) output (provider)") }
        if cachedTokens != 0 { parts.append("\(cachedTokens) cached") }
        if omitted != 0 { parts.append("\(omitted) messages omitted") }
        if shortened != 0 { parts.append("\(shortened) results shortened") }
        parts.append("\(contextWindow) context · \(outputLimit) output limit")
        return parts.joined(separator: " · ")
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
