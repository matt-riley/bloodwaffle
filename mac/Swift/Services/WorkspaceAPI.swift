import Foundation

struct Command: Encodable, Sendable {
    let op: String
    var id: UInt64?
    var subject: UInt64?
    var version: UInt64?
    var name: String?
    var kind: String?
    var text: String?
    var model: String?
    var thinking: String?
    var flag: Bool?
    var token: String?
    var after: UInt64?
    var cursor: String?
    var folder: String?
    var root: String?
    var coding: ToolPolicy?
    var caseSensitive: Bool?
    var wholeWord: Bool?
    var useRegex: Bool?
    var serial: UInt64?
    var requestId: String?
    var role: UInt64?
    var files: [PromptFile]?
    var contextWindow: Int?
    var maxTokens: Int?
}

struct Answer: Decodable {
    let id: UInt64
    let token: String
    let destination: UInt64?
    let version: UInt64?
}

enum ClientError: LocalizedError {
    case expired, malformed, fileChanged, rejected(String)

    var errorDescription: String? {
        switch self {
        case .expired: "Sign-in expired. Quit and reopen Bloodwaffle to sign in again."
        case .fileChanged: "The file changed on disk. Review the latest contents before saving."
        case .malformed: "Unexpected response. Check that the server and app versions match."
        case .rejected(let message): message
        }
    }
}

private final class LocalOnly: NSObject, URLSessionTaskDelegate {
    func urlSession(_ session: URLSession, task: URLSessionTask,
                    willPerformHTTPRedirection response: HTTPURLResponse,
                    newRequest request: URLRequest,
                    completionHandler: @escaping @Sendable (URLRequest?) -> Void) {
        completionHandler(nil)
    }
}

// One ephemeral connection per app. Only the launch exchange uses the owner link.
actor WorkspaceAPI {
    private let url: URL
    nonisolated let localOwner: Bool
    private let session = URLSession(configuration: .ephemeral, delegate: LocalOnly(), delegateQueue: nil)
    private var token = ""

    init?(link: String) {
        guard let parts = URLComponents(string: link), let port = parts.port,
              (1...65535).contains(port),
              let fragment = parts.fragment, fragment.hasPrefix("owner="),
              link == "http://127.0.0.1:\(port)/#\(fragment)",
              fragment.dropFirst(6).wholeMatch(of: /[a-f0-9]{64}/) != nil,
              let endpoint = URL(string: "http://127.0.0.1:\(port)/api") else { return nil }
        url = endpoint
        localOwner = true
        token = String(fragment.dropFirst(6))
    }

    private init(endpoint: URL) {
        url = endpoint
        localOwner = false
    }

    // Joining creates an independent device without sending the owner's
    // bearer credential or inheriting the launcher's local permissions.
    func joinInvitation(_ invitation: String, name: String) async throws -> WorkspaceAPI {
        let guest = WorkspaceAPI(endpoint: url)
        try await guest.redeem(invitation, name: name)
        return guest
    }

    private func redeem(_ invitation: String, name: String) async throws {
        let result = try await perform(Command(op: "join", name: name, kind: "invite",
                                               text: "Bloodwaffle · macOS", token: invitation))
        guard !result.token.isEmpty else { throw ClientError.malformed }
        token = result.token
    }

    func signIn() async throws {
        let key = token
        token = ""
        let result = try await perform(Command(op: "join", kind: "owner", text: "Bloodwaffle · macOS", token: key))
        guard !result.token.isEmpty else { throw ClientError.malformed }
        token = result.token
    }

    private func request(_ command: Command) async throws -> (Data, HTTPURLResponse) {
        var req = URLRequest(url: url, timeoutInterval: 12)
        req.httpMethod = "POST"
        req.setValue("application/json", forHTTPHeaderField: "Content-Type")
        if !token.isEmpty { req.setValue("Bearer " + token, forHTTPHeaderField: "Authorization") }
        // Keep retries byte-identical, including nested attachment fields.
        // Escaping slash-heavy base64 can double a 4 MiB transfer past the
        // server’s 6 MiB HTTP limit.
        let encoder = JSONEncoder()
        encoder.outputFormatting = [.withoutEscapingSlashes, .sortedKeys]
        req.httpBody = try encoder.encode(command)
        let (data, response) = try await session.data(for: req)
        guard let http = response as? HTTPURLResponse else { throw ClientError.malformed }
        if http.statusCode == 401 { throw ClientError.expired }
        if http.statusCode == 409 && command.op == "save-file" { throw ClientError.fileChanged }
        guard http.statusCode == 200 || http.statusCode == 204 ||
              (["changes", "project-search"].contains(command.op) && http.statusCode == 202) else {
            struct Failure: Decodable { let error: String }
            let failure = try? JSONDecoder().decode(Failure.self, from: data)
            throw ClientError.rejected(failure?.error ?? "Server returned HTTP \(http.statusCode).")
        }
        return (data, http)
    }

    func perform(_ command: Command) async throws -> Answer {
        let (data, _) = try await request(command)
        return try JSONDecoder().decode(Answer.self, from: data)
    }

    func search(_ text: String) async throws -> [WorkspaceHit] {
        let (data, _) = try await request(Command(op: "search", text: text))
        return try JSONDecoder().decode([WorkspaceHit].self, from: data)
    }

    func suggestions(id: UInt64) async throws -> [PromptSuggestion] {
        let (data, _) = try await request(Command(op: "suggestions", id: id))
        return try JSONDecoder().decode([PromptSuggestion].self, from: data)
    }

    func history(id: UInt64, version: UInt64) async throws -> DocumentHistory {
        let (data, _) = try await request(Command(op: "history", id: id, version: version))
        return try JSONDecoder().decode(DocumentHistory.self, from: data)
    }

    func searchProject(id: UInt64, folder: String, query: ProjectQuery, panel: String = "",
                       instance: String? = nil) async throws -> ProjectResults {
        let data = try await projectResult(Command(op: "project-search", id: id, name: panel, kind: query.mode.rawValue,
            text: query.text, folder: folder, root: instance, caseSensitive: query.caseSensitive,
            wholeWord: query.wholeWord, useRegex: query.useRegex))
        return try JSONDecoder().decode(ProjectResults.self, from: data)
    }

    func files(id: UInt64, path: String, folder: String? = nil, token: String? = nil) async throws -> ProjectFiles {
        let (data, _) = try await request(Command(op: "files", id: id, text: path, token: token, folder: folder))
        return try JSONDecoder().decode(ProjectFiles.self, from: data)
    }

    func upload(id: UInt64, directory: String, root: String, name: String, data: Data) async throws {
        guard !root.isEmpty, data.count <= LocalImport.limit else {
            throw ClientError.rejected("Choose a file up to 4 MiB and a current folder.")
        }
        let (reply, _) = try await request(Command(op: "upload", id: id, name: name,
                                                   text: data.base64EncodedString(), folder: directory, root: root))
        _ = try JSONDecoder().decode(ShellOutput.self, from: reply)
    }

    func download(id: UInt64, path: String, root: String?) async throws -> Data {
        guard root?.isEmpty == false else { throw ClientError.rejected("Reopen Files on a server with transfer support.") }
        let (data, _) = try await request(Command(op: "download", id: id, folder: path, root: root))
        return try JSONDecoder().decode(ShellOutput.self, from: data).data
    }

    func terminal(_ command: Command) async throws -> ShellOutput {
        let (data, _) = try await request(command)
        return try JSONDecoder().decode(ShellOutput.self, from: data)
    }

    private func projectResult(_ command: Command) async throws -> Data {
        struct Ticket: Decodable { let pending: String }
        var (data, response) = try await request(command)
        if response.statusCode == 202 {
            let ticket = try JSONDecoder().decode(Ticket.self, from: data).pending
            guard !ticket.isEmpty else { throw ClientError.malformed }
            let poll = Command(op: command.op, id: command.id, token: ticket)
            do {
                repeat {
                    try await Task.sleep(for: .milliseconds(50))
                    (data, response) = try await request(poll)
                } while response.statusCode == 202
            } catch {
                // A cancelled selection must release its slot in the review queue.
                Task { _ = try? await request(Command(op: command.op, id: command.id, kind: "cancel", token: ticket)) }
                throw error
            }
        }
        try Task.checkCancellation()
        return data
    }

    private func reviewPage(_ command: Command) async throws -> RepositoryReview {
        let data = try await projectResult(command)
        return try JSONDecoder().decode(RepositoryReview.self, from: data)
    }

    func changes(id: UInt64, commit: String = "", path: String = "",
                 folder: String? = nil, kind: String? = nil) async throws -> RepositoryReview {
        var query = Command(op: "changes", id: id, name: commit, kind: kind, text: path, folder: folder)
        var page = try await reviewPage(query)
        var patch = page.patch
        while page.patchTruncated == true {
            guard let cursor = page.patchCursor, !cursor.isEmpty,
                  let offset = page.nextOffset, offset == patch.utf8.count,
                  offset > (query.after ?? 0) else { throw ClientError.malformed }
            query.cursor = cursor
            query.after = offset
            let next = try await reviewPage(query)
            guard !next.patch.isEmpty, let current = next.repository,
                  page.repository?.matches(current) == true
            else { throw GitRequest.stale }
            patch += next.patch
            page = next
        }
        page.patch = patch
        return page
    }

    func providers() async throws -> [ProviderCard] {
        let (data, _) = try await request(Command(op: "providers"))
        return try JSONDecoder().decode([ProviderCard].self, from: data)
    }

    func settings(for place: Place) async throws -> AgentSettings {
        let (data, _) = try await request(Command(op: "share", id: place.id))
        var settings = try JSONDecoder().decode(AgentSettings.self, from: data)
        if !settings.coding.own {
            settings.coding = settings.effective
            settings.coding.own = place.id == 1
        }
        return settings
    }

    func read(id: UInt64, frame: String, revision: UInt64, instance: String,
              previous: Snapshot? = nil) async throws -> (Snapshot, String)? {
        let matching = previous?.selected == id && !instance.isEmpty
        let cursor = matching ? previous?.cursor : nil
        let (data, response) = try await request(Command(op: "state", id: id, name: frame,
            token: instance, after: revision, cursor: cursor))
        guard response.statusCode != 204 else { return nil }
        let server = response.value(forHTTPHeaderField: "X-Instance") ?? ""
        var snapshot = try JSONDecoder().decode(Snapshot.self, from: data)
        try snapshot.applyTranscript(previous: previous, instanceMatches: matching && instance == server)
        return (snapshot, server)
    }

    func browserLogin(who: UInt64) async throws -> URL {
        let ticket = try await perform(Command(op: "pair", subject: who))
        guard ticket.token.wholeMatch(of: /[a-f0-9]{64}/) != nil,
              let link = URL(string: "/#login=" + ticket.token, relativeTo: url) else { throw ClientError.malformed }
        return link.absoluteURL
    }
}
