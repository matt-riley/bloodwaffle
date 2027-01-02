import Foundation

package struct Command: Encodable, Sendable {
    package let op: String
    package var id: UInt64?
    package var subject: UInt64?
    package var version: UInt64?
    package var name: String?
    package var kind: String?
    package var text: String?
    package var model: String?
    package var thinking: String?
    package var flag: Bool?
    package var token: String?
    package var after: UInt64?
    package var cursor: String?
    package var folder: String?
    package var root: String?
    package var coding: ToolPolicy?
    package var limits: RunLimits?
    package var checks: [CheckRecipe]?
    package var caseSensitive: Bool?
    package var wholeWord: Bool?
    package var useRegex: Bool?
    package var serial: UInt64?
    package var requestId: String?
    package var role: UInt64?
    package var files: [PromptFile]?
    package var contextWindow: Int?
    package var maxTokens: Int?
    package var purpose: String?
    package var review: String?
    package var decisions: Bool?
    package var jev: JevPolicy?
    package var jevClient, jevOptOut: Bool?
    package var jevStamp: String?
    package var repeatChecks: Bool?
    package var command: String?

    package static func encoder() -> JSONEncoder {
        // Keep retries byte-identical and avoid doubling slash-heavy base64
        // in a 4 MiB transfer past the server’s 6 MiB HTTP limit.
        let encoder = JSONEncoder()
        encoder.outputFormatting = [.withoutEscapingSlashes, .sortedKeys]
        return encoder
    }
    package init(op: String, id: UInt64? = nil, subject: UInt64? = nil, version: UInt64? = nil, name: String? = nil, kind: String? = nil, text: String? = nil, model: String? = nil, thinking: String? = nil, flag: Bool? = nil, token: String? = nil, after: UInt64? = nil, cursor: String? = nil, folder: String? = nil, root: String? = nil, coding: ToolPolicy? = nil, checks: [CheckRecipe]? = nil, caseSensitive: Bool? = nil, wholeWord: Bool? = nil, useRegex: Bool? = nil, serial: UInt64? = nil, requestId: String? = nil, role: UInt64? = nil, files: [PromptFile]? = nil, contextWindow: Int? = nil, maxTokens: Int? = nil, purpose: String? = nil, review: String? = nil, command: String? = nil) {
        self.op = op
        self.id = id
        self.subject = subject
        self.version = version
        self.name = name
        self.kind = kind
        self.text = text
        self.model = model
        self.thinking = thinking
        self.flag = flag
        self.token = token
        self.after = after
        self.cursor = cursor
        self.folder = folder
        self.root = root
        self.coding = coding
        self.checks = checks
        self.caseSensitive = caseSensitive
        self.wholeWord = wholeWord
        self.useRegex = useRegex
        self.serial = serial
        self.requestId = requestId
        self.role = role
        self.files = files
        self.contextWindow = contextWindow
        self.maxTokens = maxTokens
        self.purpose = purpose
        self.review = review
        self.command = command
    }
}

package struct Answer: Decodable {
    package let id: UInt64
    package let token: String
    package let destination: UInt64?
    package let version: UInt64?
}

package enum ClientError: LocalizedError {
    case timeout, responseTooLarge, patchTooLarge
    case expired, malformed, fileChanged, widgetChanged, rejected(String)
    case unavailable(Int)

    package var errorDescription: String? {
        switch self {
        case .timeout: "The server took too long to respond. Check the connection and review the current state before retrying."
        case .responseTooLarge: "The response is too large to open safely. Narrow the selection or open a smaller item."
        case .patchTooLarge: "The patch is too large to review here. Review the file locally."
        case .expired: "Sign-in expired. Quit and reopen Bloodwaffle to sign in again."
        case .widgetChanged: "The shared widget changed. Review the latest version."
        case .fileChanged: "The file changed on disk. Review the latest contents before saving."
        case .malformed: "Unexpected response. Check that the server and app versions match."
        case .rejected(let message): message
        case .unavailable(let status): "The workspace did not confirm the request (HTTP \(status))."
        }
    }
}

// Each signed-in identity owns one ephemeral session. Sibling windows
// share this actor. A failed join releases its independent session too.
package actor WorkspaceAPI {
    private let url: URL
    package nonisolated let localOwner: Bool
    private let session: URLSession
    private let responses: WorkspaceResponses
    private var token: String

    package init?(link: String, policy: ConnectionPolicy = .init()) {
        guard let parts = URLComponents(string: link), let port = parts.port,
              (1...65535).contains(port),
              let fragment = parts.fragment, fragment.hasPrefix("owner="),
              link == "http://127.0.0.1:\(port)/#\(fragment)",
              fragment.dropFirst(6).wholeMatch(of: /[a-f0-9]{64}/) != nil,
              let endpoint = URL(string: "http://127.0.0.1:\(port)/api") else { return nil }
        self.init(endpoint: endpoint, owner: String(fragment.dropFirst(6)), policy: policy)
    }

    private init(endpoint: URL, owner: String? = nil, policy: ConnectionPolicy = .init()) {
        url = endpoint
        localOwner = owner != nil
        token = owner ?? ""
        responses = WorkspaceResponses(policy)
        let config = URLSessionConfiguration.ephemeral
        config.urlCredentialStorage = nil
        config.httpCookieStorage = nil
        config.httpShouldSetCookies = false
        config.urlCache = nil
        config.timeoutIntervalForResource = 45
        session = URLSession(configuration: config, delegate: responses, delegateQueue: nil)
    }

    deinit { session.invalidateAndCancel() }

    // Joining creates an independent device without sending the owner's
    // bearer credential or inheriting the launcher's local permissions.
    package func joinInvitation(_ invitation: String, name: String) async throws -> WorkspaceAPI {
        let guest = WorkspaceAPI(endpoint: url, policy: responses.policy)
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

    package func signIn() async throws {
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
        let (data, http) = try await responses.read(req, using: session)
        try Task.checkCancellation()
        if http.statusCode == 401 {
            if command.op == "join" {
                throw ClientError.rejected("This sign-in link is no longer usable. Ask for a new link.")
            }
            throw ClientError.expired
        }
        if command.op == "join" || command.op == "accept-invitation" {
            if http.statusCode == 410 {
                throw ClientError.rejected("The link expired, was already used or was withdrawn. Ask for a new link.")
            }
            if http.statusCode != 200 {
                throw ClientError.rejected("Couldn’t redeem this link. Check the server, link type and display name.")
            }
        }
        if (command.requestId != nil || command.op == "state") &&
            (http.statusCode == 408 || (500...599).contains(http.statusCode)) {
            throw ClientError.unavailable(http.statusCode)
        }
        if http.statusCode == 409 && command.op == "widget-state" { throw ClientError.widgetChanged }
        if http.statusCode == 409 && command.op == "save-file" { throw ClientError.fileChanged }
        guard http.statusCode == 200 || http.statusCode == 204 ||
              (["changes", "project-search"].contains(command.op) && http.statusCode == 202) else {
            struct Failure: Decodable { package let error: String }
            let failure = try? JSONDecoder().decode(Failure.self, from: data)
            throw ClientError.rejected(failure?.error ?? "Server returned HTTP \(http.statusCode).")
        }
        return (data, http)
    }

    package func perform(_ command: Command) async throws -> Answer {
        let (data, _) = try await request(command)
        return try JSONDecoder().decode(Answer.self, from: data)
    }

    package func search(_ text: String) async throws -> [WorkspaceHit] {
        let (data, _) = try await request(Command(op: "search", text: text))
        return try JSONDecoder().decode([WorkspaceHit].self, from: data)
    }

    package func suggestions(id: UInt64) async throws -> [PromptSuggestion] {
        let (data, _) = try await request(Command(op: "suggestions", id: id))
        return try JSONDecoder().decode([PromptSuggestion].self, from: data)
    }

    package func history(id: UInt64, version: UInt64) async throws -> DocumentHistory {
        let (data, _) = try await request(Command(op: "history", id: id, version: version))
        return try JSONDecoder().decode(DocumentHistory.self, from: data)
    }

    // The adjacent pane reads the plan without moving the conversation's presence.
    package func reviewPlan(id: UInt64, instance: String) async throws -> Snapshot {
        let (data, response) = try await request(Command(op: "state", id: id, kind: "native-review"))
        guard !instance.isEmpty, response.value(forHTTPHeaderField: "X-Instance") == instance else {
            throw ClientError.rejected("The server changed. Review the current plan again.")
        }
        return try JSONDecoder().decode(Snapshot.self, from: data)
    }

    package func searchProject(id: UInt64, folder: String, query: ProjectQuery, panel: String = "",
                       instance: String? = nil, activity: WindowActivity? = nil) async throws -> ProjectResults {
        let command = Command(op: "project-search", id: id, name: panel, kind: query.mode.rawValue,
            text: query.text, folder: folder, root: instance, caseSensitive: query.caseSensitive,
            wholeWord: query.wholeWord, useRegex: query.useRegex)
        return try await within(responses.policy.reviewTime) {
            let data = try await self.projectResult(command, activity: activity)
            return try JSONDecoder().decode(ProjectResults.self, from: data)
        }
    }

    package func files(id: UInt64, path: String, folder: String? = nil, token: String? = nil) async throws -> ProjectFiles {
        let (data, _) = try await request(Command(op: "files", id: id, text: path, token: token, folder: folder))
        var result = try JSONDecoder().decode(ProjectFiles.self, from: data)
        // The native editor and its recovery and watcher services belong
        // to the local workspace. Quick Open also uses this response.
        if !localOwner { result.editToken = nil }
        return result
    }

    package func upload(id: UInt64, directory: String, root: String, name: String, data: Data) async throws {
        guard !root.isEmpty, data.count <= LocalImport.limit else {
            throw ClientError.rejected("Choose a file up to 4 MiB and a current folder.")
        }
        let (reply, _) = try await request(Command(op: "upload", id: id, name: name,
                                                   text: data.base64EncodedString(), folder: directory, root: root))
        _ = try JSONDecoder().decode(ShellOutput.self, from: reply)
    }

    package func download(id: UInt64, path: String, root: String?) async throws -> Data {
        guard root?.isEmpty == false else { throw ClientError.rejected("Reopen Files on a server with transfer support.") }
        let (data, _) = try await request(Command(op: "download", id: id, folder: path, root: root))
        return try JSONDecoder().decode(ShellOutput.self, from: data).data
    }

    package func terminal(_ command: Command) async throws -> ShellOutput {
        let (data, _) = try await request(command)
        return try JSONDecoder().decode(ShellOutput.self, from: data)
    }

    // One deadline covers queueing, every poll and every subsequent page.
    // Cancelling the group also interrupts an outstanding URLSession task.
    private func within<T: Sendable>(_ duration: Duration,
                                     perform: @escaping @Sendable () async throws -> T) async throws -> T {
        let deadline = ContinuousClock.now.advanced(by: duration)
        return try await withThrowingTaskGroup(of: T.self) { group in
            defer { group.cancelAll() }
            group.addTask { try await perform() }
            group.addTask {
                try await Task.sleep(until: deadline, clock: .continuous)
                throw ClientError.timeout
            }
            guard let result = try await group.next() else { throw CancellationError() }
            return result
        }
    }

    private func projectResult(_ command: Command, activity: WindowActivity?) async throws -> Data {
        struct Ticket: Decodable { package let pending: String }
        var (data, response) = try await request(command)
        if response.statusCode == 202 {
            let ticket = try JSONDecoder().decode(Ticket.self, from: data).pending
            guard !ticket.isEmpty, ticket.utf8.count <= 128 else { throw ClientError.malformed }
            let poll = Command(op: command.op, id: command.id, token: ticket)
            do {
                var delay = 50
                repeat {
                    let hidden = await activity?.visible == false
                    try await Task.sleep(for: .milliseconds(hidden ? 1000 : delay))
                    delay = min(delay * 2, 400)
                    (data, response) = try await request(poll)
                    if response.statusCode == 202, try JSONDecoder().decode(Ticket.self, from: data).pending != ticket {
                        throw ClientError.malformed
                    }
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

    package func changes(id: UInt64, commit: String = "", path: String = "",
                 folder: String? = nil, kind: String? = nil, activity: WindowActivity? = nil) async throws -> RepositoryReview {
        let query = Command(op: "changes", id: id, name: commit, kind: kind, text: path, folder: folder)
        return try await within(responses.policy.reviewTime) {
            try await self.review(query, activity: activity)
        }
    }

    private func review(_ initial: Command, activity: WindowActivity?) async throws -> RepositoryReview {
        var query = initial
        var page = try await reviewPage(query, activity: activity)
        var patch = page.patch
        let limit = responses.policy.patchBytes
        guard patch.utf8.count <= limit else { throw ClientError.patchTooLarge }
        while page.patchTruncated == true {
            try Task.checkCancellation()
            guard let cursor = page.patchCursor, !cursor.isEmpty, cursor.utf8.count <= 64,
                  query.cursor == nil || cursor == query.cursor,
                  let offset = page.nextOffset, offset == patch.utf8.count,
                  offset > (query.after ?? 0) else { throw ClientError.malformed }
            query.cursor = cursor
            query.after = offset
            let next = try await reviewPage(query, activity: activity)
            guard !next.patch.isEmpty, let current = next.repository,
                  page.repository?.matches(current) == true
            else { throw GitRequest.stale }
            guard next.patch.utf8.count <= limit - patch.utf8.count else { throw ClientError.patchTooLarge }
            patch += next.patch
            page = next
        }
        page.patch = patch
        return page
    }

    package func providers() async throws -> [ProviderCard] {
        let (data, _) = try await request(Command(op: "providers"))
        return try JSONDecoder().decode([ProviderCard].self, from: data)
    }

    package func providerTargets() async throws -> [ProviderTarget] {
        let (data, _) = try await request(Command(op: "provider-targets"))
        return try JSONDecoder().decode([ProviderTarget].self, from: data)
    }

    package func checkProvider(_ target: ProviderTarget) async throws {
        try await within(.seconds(25)) { try await self.pollProvider(target) }
    }

    private func pollProvider(_ target: ProviderTarget) async throws {
        struct Status: Decodable { package let pending: String }
        var command = Command(op: "check-provider", name: target.name, kind: "start",
                              token: target.catalog, folder: target.endpoint)
        while true {
            let (data, _) = try await request(command)
            let result = try JSONDecoder().decode(Status.self, from: data)
            if result.pending.isEmpty { return }
            command = Command(op: "check-provider", kind: "status", token: result.pending)
            try await Task.sleep(for: .milliseconds(125))
        }
    }

    package func settings(for place: Place) async throws -> AgentSettings {
        let (data, _) = try await request(Command(op: "share", id: place.id))
        var settings = try JSONDecoder().decode(AgentSettings.self, from: data)
        if !settings.coding.own {
            settings.coding = settings.effective
            settings.coding.own = place.id == 1
        }
        return settings
    }

    package func read(id: UInt64, frame: String, revision: UInt64, instance: String,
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
        snapshot.prepareRecovery()
        do {
            try snapshot.applyProjection(previous: prior, instanceMatches: instance == server)
        } catch ClientError.malformed where prior != nil {
            // Retry once without any cached item, cursor or row journal.
            return try await read(id: id, frame: frame, revision: 0, instance: "")
        }
        return (snapshot, server)
    }

    package func browserLogin(who: UInt64, widget: Place?) async throws -> (id: UInt64, url: URL) {
        let ticket = try await perform(Command(op: "pair", id: widget?.id, subject: who,
                                               version: widget?.version, kind: widget?.kind))
        guard ticket.token.wholeMatch(of: /[a-f0-9]{64}/) != nil,
              let link = URL(string: "/#login=" + ticket.token, relativeTo: url) else { throw ClientError.malformed }
        return (ticket.id, link.absoluteURL)
    }
}

// Only accept the two link formats a person can explicitly share. The
// launcher's private #owner exchange has its own loopback-only initializer.
package struct WorkspaceLink: Sendable, CustomStringConvertible, CustomDebugStringConvertible {
    package enum Kind: String, Sendable { case invite, login }
    package let kind: Kind
    package let origin: String
    package let local: Bool
    fileprivate let token: String
    package var description: String { "\(kind.rawValue) at \(origin)" }
    package var debugDescription: String { description }
    package var forCopy: String { origin + "/#" + kind.rawValue + "=" + token }

    package init(_ raw: String) throws {
        let text = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        guard text.utf8.count <= 512,
              let match = text.wholeMatch(of: #/([A-Za-z]+://[^#/]+)/?#(invite|login)=([a-f0-9]{64})/#),
              let kind = Kind(rawValue: String(match.2)) else {
            throw ClientError.rejected("Paste a complete Bloodwaffle invitation or sign-in link.")
        }
        let base = try Self.destination(String(match.1))
        origin = base.origin
        local = base.local
        self.kind = kind
        token = String(match.3)
    }

    package static func destination(_ base: String) throws -> (origin: String, local: Bool) {
        guard base.utf8.count <= 430,
              let match = base.wholeMatch(of: #/([A-Za-z]+)://([a-zA-Z0-9.-]+)(?::([1-9][0-9]{0,4}))?/#),
              let components = URLComponents(string: base), let host = components.host?.lowercased(),
              host == match.2.lowercased(), !host.contains(".."), !host.hasPrefix("."), !host.hasSuffix("."),
              components.port.map({ (1...65535).contains($0) }) ?? true else {
            throw ClientError.rejected("Check the server address and port.")
        }
        let local = host == "127.0.0.1" || host == "localhost"
        let scheme = match.1.lowercased()
        guard scheme == "https" || (scheme == "http" && local && components.port != nil) else {
            throw ClientError.rejected("Use HTTPS for another computer. HTTP links only work on this Mac.")
        }
        return (scheme + "://" + host + (components.port.map { ":" + String($0) } ?? ""), local)
    }
}

extension WorkspaceAPI {
    package nonisolated var origin: String { String(url.absoluteString.dropLast(4)) }

    // Always use an independent bearer, URLSession and device. An older
    // request cannot update or invalidate a later sign-in.
    package static func connect(_ link: WorkspaceLink, name: String) async throws -> WorkspaceConnection {
        let label = name.trimmingCharacters(in: .whitespacesAndNewlines)
        guard let endpoint = URL(string: link.origin + "/api"),
              link.kind == .login || (1...160).contains(label.utf8.count) else {
            throw ClientError.rejected("Enter a display name of up to 160 bytes.")
        }
        let api = WorkspaceAPI(endpoint: endpoint)
        let destination = try await api.redeem(link.token, name: link.kind == .login ? "" : label, kind: link.kind)
        return WorkspaceConnection(api: api, destination: destination)
    }

    package func accept(_ link: WorkspaceLink) async throws -> UInt64 {
        guard link.kind == .invite, link.origin == origin, !token.isEmpty else {
            throw ClientError.rejected("Use an invitation for the server you’re signed in to.")
        }
        let result = try await perform(Command(op: "accept-invitation", token: link.token))
        guard let destination = result.destination, destination != 0 else { throw ClientError.malformed }
        return destination
    }

    package func sharing(_ id: UInt64) async throws -> AccessPanel {
        let (data, _) = try await request(Command(op: "share", id: id))
        return try JSONDecoder().decode(AccessPanel.self, from: data)
    }

    package func devices() async throws -> [AccountDevice] {
        let (data, _) = try await request(Command(op: "devices"))
        return try JSONDecoder().decode([AccountDevice].self, from: data)
    }

    package func issueLink(_ kind: WorkspaceLink.Kind, id: UInt64, role: UInt64 = 0,
                   stamp: String?, host: String) async throws -> WorkspaceLink {
        let base = try WorkspaceLink.destination(host.isEmpty ? origin : "https://" + host).origin
        let request = kind == .invite ? Command(op: "invite", id: id, role: role) :
            Command(op: "pair", subject: id)
        let result = try await perform(stamp == nil ? request : request.reviewedAccess(stamp))
        return try WorkspaceLink(base + "/#" + kind.rawValue + "=" + result.token)
    }
}
