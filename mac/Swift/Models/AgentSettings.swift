import Foundation

enum SettingsPage: String, Identifiable {
    case providers = "Providers"
    case add = "Add provider"
    case defaults = "Agent"
    case tools = "Coding tools"
    case recovery = "Drafts"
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
    var id: String { name }
}

struct NewProvider {
    var name = ""
    var format = ProviderFormat.chat
    var baseURL = ProviderFormat.chat.baseURL
    var models = ""
    var reasoning = false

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
        return Command(op: "add-provider", name: provider, kind: format.rawValue, text: key,
                       model: ids.joined(separator: ","), flag: reasoning, folder: url)
    }
}

struct ToolPolicy: Codable, Equatable {
    var own, read, write, edit, bash, confirm: Bool
    var maxBytes, maxLines: Int
}

struct AgentSettings: Decodable, Equatable {
    var folder, model, thinking, instructions: String
    var trusted: Bool
    var coding: ToolPolicy
    let effective: ToolPolicy

    static let levels = ["", "off", "minimal", "low", "medium", "high", "xhigh"]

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
