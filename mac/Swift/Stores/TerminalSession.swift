import Foundation
import Observation

// One immutable exchange per PTY. The server caches the last serial's
// output. Later input and resizes wait behind its acknowledgement.
@MainActor @Observable
final class TerminalSession {
    let id: UInt64
    let folder: String
    private let api: WorkspaceAPI
    private let instance: String
    private(set) var retry = 0
    private(set) var ended = false
    private(set) var connected = false
    private(set) var failure: String?
    @ObservationIgnored private var stopped = false
    @ObservationIgnored private var pending = ""
    @ObservationIgnored private var cols: UInt64 = 80
    @ObservationIgnored private var rows: UInt64 = 24
    @ObservationIgnored private var idle: Task<Void, Never>?
    @ObservationIgnored private var loop: Task<Void, Never>?
    @ObservationIgnored var output: ((Data) -> Void)?

    init(api: WorkspaceAPI, id: UInt64, folder: String, instance: String) {
        self.instance = instance
        self.api = api
        self.id = id
        self.folder = folder
    }

    func start() {
        guard loop == nil, !stopped else { return }
        loop = Task { await run() }
    }

    func resize(columns: Int, rows: Int) {
        cols = UInt64(min(500, max(10, columns)))
        self.rows = UInt64(min(250, max(2, rows)))
        idle?.cancel()
    }

    func send(_ text: String) {
        guard !stopped, !ended else { return }
        guard pending.utf8.count + text.utf8.count <= 262144 else {
            failure = "Input exceeded 256 KiB. The shell was closed to avoid sending a partial command."
            close()
            return
        }
        pending += text
        idle?.cancel()
    }

    @discardableResult
    func close() -> Task<Void, Never>? {
        stopped = true
        ended = true
        pending = ""
        output = nil
        // Let term-open finish so we can release its token even on immediate close.
        idle?.cancel()
        return loop
    }

    private func exchange(_ command: Command) async throws -> ShellOutput {
        retry = 0
        defer { retry = 0 }
        while !stopped {
            do {
                let response = try await api.terminal(command)
                guard response.ended || response.serial == command.serial else { throw ClientError.malformed }
                return response
            } catch {
                // A server rejection or a mismatched serial ends the shell.
                // Only an incomplete response can be replayed safely.
                guard !stopped, retry < 3, error is URLError || error is DecodingError else { throw error }
                retry += 1
                try await Task.sleep(for: .milliseconds(200 << (retry - 1)))
            }
        }
        throw CancellationError()
    }

    private func run() async {
        guard !stopped else { return }
        var token = ""
        do {
            token = try await api.terminal(Command(op: "term-open", id: id, folder: folder, root: instance)).token
            var serial: UInt64 = 0
            guard !token.isEmpty else { throw ClientError.malformed }
            connected = !stopped
            while !stopped {
                serial += 1
                let command = Command(op: "term", id: id, subject: cols, version: rows,
                                      text: pending, token: token, serial: serial)
                pending = ""
                let result = try await exchange(command)
                if result.ended { token = ""; break }
                if stopped { break }
                if !result.data.isEmpty { output?(result.data) }
                if pending.isEmpty && command.subject == cols && command.version == rows {
                    let delay = result.data.isEmpty ? 120 : 15
                    idle = Task { try? await Task.sleep(for: .milliseconds(delay)) }
                    await idle?.value
                    idle = nil
                }
            }
        } catch {
            if !stopped { failure = error.localizedDescription }
        }
        ended = true
        connected = false
        pending = ""
        if !token.isEmpty {
            _ = try? await api.terminal(Command(op: "term-close", id: id, token: token))
        }
    }
}
