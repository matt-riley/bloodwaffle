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

    static func encoder() -> JSONEncoder {
        // Keep retries byte-identical and avoid doubling slash-heavy base64
        // in a 4 MiB transfer past the server’s 6 MiB HTTP limit.
        let encoder = JSONEncoder()
        encoder.outputFormatting = [.withoutEscapingSlashes, .sortedKeys]
        return encoder
    }
}

struct Answer: Decodable {
    let id: UInt64
    let token: String
    let destination: UInt64?
    let version: UInt64?
}

enum ClientError: LocalizedError {
    case expired, malformed, fileChanged, widgetChanged, rejected(String)

    var errorDescription: String? {
        switch self {
        case .expired: "Sign-in expired. Quit and reopen Bloodwaffle to sign in again."
        case .widgetChanged: "The shared widget changed. Review the latest version."
        case .fileChanged: "The file changed on disk. Review the latest contents before saving."
        case .malformed: "Unexpected response. Check that the server and app versions match."
        case .rejected(let message): message
        }
    }
}

private final class NoRedirects: NSObject, URLSessionTaskDelegate {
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
    private let session: URLSession = {
        let config = URLSessionConfiguration.ephemeral
        config.urlCredentialStorage = nil
        config.httpCookieStorage = nil
        config.httpShouldSetCookies = false
        config.urlCache = nil
        return URLSession(configuration: config, delegate: NoRedirects(), delegateQueue: nil)
    }()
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

    @discardableResult
    private func redeem(_ invitation: String, name: String, kind: WorkspaceLink.Kind = .invite) async throws -> UInt64? {
        let result = try await perform(Command(op: "join", name: name, kind: kind.rawValue,
                                               text: "Bloodwaffle · macOS", token: invitation))
        guard result.token.wholeMatch(of: /[a-f0-9]{64}/) != nil else { throw ClientError.malformed }
        token = result.token
        return result.destination.flatMap { $0 == 0 ? nil : $0 }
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
        req.httpBody = try Command.encoder().encode(command)
        let (data, response) = try await session.data(for: req)
        guard let http = response as? HTTPURLResponse else { throw ClientError.malformed }
        if http.statusCode == 401 { throw ClientError.expired }
        if command.op == "join" || command.op == "accept-invitation" {
            if http.statusCode == 410 {
                throw ClientError.rejected("The link expired, was already used or was withdrawn. Ask for a new link.")
            }
            if http.statusCode != 200 {
                throw ClientError.rejected("Couldn’t redeem this link. Check the server, link type and display name.")
            }
        }
        if http.statusCode == 409 && command.op == "widget-state" { throw ClientError.widgetChanged }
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
                       instance: String? = nil, activity: WindowActivity? = nil) async throws -> ProjectResults {
        let data = try await projectResult(Command(op: "project-search", id: id, name: panel, kind: query.mode.rawValue,
            text: query.text, folder: folder, root: instance, caseSensitive: query.caseSensitive,
            wholeWord: query.wholeWord, useRegex: query.useRegex), activity: activity)
        return try JSONDecoder().decode(ProjectResults.self, from: data)
    }

    func files(id: UInt64, path: String, folder: String? = nil, token: String? = nil) async throws -> ProjectFiles {
        let (data, _) = try await request(Command(op: "files", id: id, text: path, token: token, folder: folder))
        var result = try JSONDecoder().decode(ProjectFiles.self, from: data)
        // The native editor and its recovery and watcher services belong
        // to the local workspace. Quick Open also uses this response.
        if !localOwner { result.editToken = nil }
        return result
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

    private func projectResult(_ command: Command, activity: WindowActivity?) async throws -> Data {
        struct Ticket: Decodable { let pending: String }
        var (data, response) = try await request(command)
        if response.statusCode == 202 {
            let ticket = try JSONDecoder().decode(Ticket.self, from: data).pending
            guard !ticket.isEmpty else { throw ClientError.malformed }
            let poll = Command(op: command.op, id: command.id, token: ticket)
            do {
                repeat {
                    let hidden = await activity?.visible == false
                    try await Task.sleep(for: .milliseconds(hidden ? 1000 : 50))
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

    private func reviewPage(_ command: Command, activity: WindowActivity?) async throws -> RepositoryReview {
        let data = try await projectResult(command, activity: activity)
        return try JSONDecoder().decode(RepositoryReview.self, from: data)
    }

    func changes(id: UInt64, commit: String = "", path: String = "",
                 folder: String? = nil, kind: String? = nil, activity: WindowActivity? = nil) async throws -> RepositoryReview {
        var query = Command(op: "changes", id: id, name: commit, kind: kind, text: path, folder: folder)
        var page = try await reviewPage(query, activity: activity)
        var patch = page.patch
        while page.patchTruncated == true {
            guard let cursor = page.patchCursor, !cursor.isEmpty,
                  let offset = page.nextOffset, offset == patch.utf8.count,
                  offset > (query.after ?? 0) else { throw ClientError.malformed }
            query.cursor = cursor
            query.after = offset
            let next = try await reviewPage(query, activity: activity)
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

    func providerTargets() async throws -> [ProviderTarget] {
        let (data, _) = try await request(Command(op: "provider-targets"))
        return try JSONDecoder().decode([ProviderTarget].self, from: data)
    }

    func checkProvider(_ target: ProviderTarget) async throws {
        struct Status: Decodable { let pending: String }
        var command = Command(op: "check-provider", name: target.name, kind: "start",
                              token: target.catalog, folder: target.endpoint)
        let deadline = ContinuousClock.now.advanced(by: .seconds(25))
        while ContinuousClock.now < deadline {
            let (data, _) = try await request(command)
            let result = try JSONDecoder().decode(Status.self, from: data)
            if result.pending.isEmpty { return }
            command = Command(op: "check-provider", kind: "status", token: result.pending)
            try await Task.sleep(for: .milliseconds(125))
        }
        throw ClientError.rejected("The provider check expired. Review the destination before trying again.")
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
        let prior = previous?.selected == id && !instance.isEmpty ? previous : nil
        let after = prior?.revision == revision ? revision : 0
        let doc = after == 0 ? nil : prior?.current
        let (data, response) = try await request(Command(op: "state", id: id, subject: prior?.who,
            version: doc?.kind == "document" ? doc?.version : nil, name: frame, kind: "native-delta",
            token: instance, after: after, cursor: prior?.cursor))
        guard response.statusCode != 204 else { return nil }
        let server = response.value(forHTTPHeaderField: "X-Instance") ?? ""
        var snapshot = try JSONDecoder().decode(Snapshot.self, from: data)
        do {
            try snapshot.applyProjection(previous: prior, instanceMatches: instance == server)
        } catch ClientError.malformed where prior != nil {
            // Retry once without any cached item, cursor or row journal.
            return try await read(id: id, frame: frame, revision: 0, instance: "")
        }
        return (snapshot, server)
    }

    func browserLogin(who: UInt64, widget: Place?) async throws -> (id: UInt64, url: URL) {
        let ticket = try await perform(Command(op: "pair", id: widget?.id, subject: who,
                                               version: widget?.version, kind: widget?.kind))
        guard ticket.token.wholeMatch(of: /[a-f0-9]{64}/) != nil,
              let link = URL(string: "/#login=" + ticket.token, relativeTo: url) else { throw ClientError.malformed }
        return (ticket.id, link.absoluteURL)
    }
}

// Only accept the two link formats a person can explicitly share. The
// launcher's private #owner exchange has its own loopback-only initializer.
struct WorkspaceLink: Sendable, CustomStringConvertible, CustomDebugStringConvertible {
    enum Kind: String, Sendable { case invite, login }
    let kind: Kind
    let origin: String
    let local: Bool
    fileprivate let token: String
    var description: String { "\(kind.rawValue) at \(origin)" }
    var debugDescription: String { description }
    var forCopy: String { origin + "/#" + kind.rawValue + "=" + token }

    init(_ raw: String) throws {
        let text = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        guard text.utf8.count <= 512,
              let match = text.wholeMatch(of: #/(https?://[^#/]+)/?#(invite|login)=([a-f0-9]{64})/#),
              let kind = Kind(rawValue: String(match.2)) else {
            throw ClientError.rejected("Paste a complete Bloodwaffle invitation or sign-in link.")
        }
        let base = try Self.destination(String(match.1))
        origin = base.origin
        local = base.local
        self.kind = kind
        token = String(match.3)
    }

    static func destination(_ base: String) throws -> (origin: String, local: Bool) {
        guard base.utf8.count <= 430,
              let match = base.wholeMatch(of: #/(https?)://([a-zA-Z0-9.-]+)(?::([1-9][0-9]{0,4}))?/#),
              let components = URLComponents(string: base), let host = components.host?.lowercased(),
              host == match.2.lowercased(), !host.contains(".."), !host.hasPrefix("."), !host.hasSuffix("."),
              components.port.map({ (1...65535).contains($0) }) ?? true else {
            throw ClientError.rejected("Check the server address and port.")
        }
        let local = host == "127.0.0.1" || host == "localhost"
        guard components.scheme == "https" || (local && components.port != nil) else {
            throw ClientError.rejected("Use HTTPS for another computer. HTTP links only work on this Mac.")
        }
        return (String(match.1) + "://" + host + (components.port.map { ":" + String($0) } ?? ""), local)
    }
}

extension WorkspaceAPI {
    nonisolated var origin: String { String(url.absoluteString.dropLast(4)) }

    // Always use an independent bearer, URLSession and device. An older
    // request cannot update or invalidate a later sign-in.
    static func connect(_ link: WorkspaceLink, name: String) async throws -> WorkspaceConnection {
        let label = name.trimmingCharacters(in: .whitespacesAndNewlines)
        guard let endpoint = URL(string: link.origin + "/api"),
              link.kind == .login || (1...160).contains(label.utf8.count) else {
            throw ClientError.rejected("Enter a display name of up to 160 bytes.")
        }
        let api = WorkspaceAPI(endpoint: endpoint)
        let destination = try await api.redeem(link.token, name: link.kind == .login ? "" : label, kind: link.kind)
        return WorkspaceConnection(api: api, destination: destination)
    }

    func accept(_ link: WorkspaceLink) async throws -> UInt64 {
        guard link.kind == .invite, link.origin == origin, !token.isEmpty else {
            throw ClientError.rejected("Use an invitation for the server you’re signed in to.")
        }
        let result = try await perform(Command(op: "accept-invitation", token: link.token))
        guard let destination = result.destination, destination != 0 else { throw ClientError.malformed }
        return destination
    }

    func sharing(_ id: UInt64) async throws -> AccessPanel {
        let (data, _) = try await request(Command(op: "share", id: id))
        return try JSONDecoder().decode(AccessPanel.self, from: data)
    }

    func devices() async throws -> [AccountDevice] {
        let (data, _) = try await request(Command(op: "devices"))
        return try JSONDecoder().decode([AccountDevice].self, from: data)
    }

    func issueLink(_ kind: WorkspaceLink.Kind, id: UInt64, role: UInt64 = 0,
                   stamp: String?, host: String) async throws -> WorkspaceLink {
        let base = try WorkspaceLink.destination(host.isEmpty ? origin : "https://" + host).origin
        let request = kind == .invite ? Command(op: "invite", id: id, role: role) :
            Command(op: "pair", subject: id)
        let result = try await perform(stamp == nil ? request : request.reviewedAccess(stamp))
        return try WorkspaceLink(base + "/#" + kind.rawValue + "=" + result.token)
    }
}
