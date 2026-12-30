import Foundation
import Observation

// One immutable exchange per PTY. The server caches the last serial's
// output. Later input and resizes wait behind its acknowledgement.
@MainActor @Observable
package final class TerminalSession {
    package let id: UInt64
    package let folder: String
    private let api: WorkspaceAPI
    private let instance: String
    package private(set) var retry = 0
    package private(set) var ended = false
    package private(set) var connected = false
    package private(set) var failure: String?
    package var preferredHeight: CGFloat = 220
    package var maximised = false
    package var confirmEnd = false
    package var focused = false
    package var focusRequest = 0
    @ObservationIgnored let workFocus = WorkspaceFocus()

    package var status: String {
        if ended { return failure == nil ? "Exited" : "Disconnected" }
        if retry > 0 { return "Reconnecting…" }
        return connected ? "Connected" : "Connecting…"
    }

    package func maximumDockHeight(in available: CGFloat) -> CGFloat {
        // Leave the work switcher, editor controls and save row above the seam.
        max(140, available - 345)
    }

    package func dockHeight(in available: CGFloat) -> CGFloat {
        maximised ? available : min(maximumDockHeight(in: available), max(140, preferredHeight))
    }
    @ObservationIgnored private var stopped = false
    @ObservationIgnored private var visible = true
    @ObservationIgnored private var pending = ""
    @ObservationIgnored private var cols: UInt64 = 80
    @ObservationIgnored private var rows: UInt64 = 24
    @ObservationIgnored private var idle: Task<Void, Never>?
    @ObservationIgnored private var loop: Task<Void, Never>?
    @ObservationIgnored package var output: ((Data) -> Void)?

    package init(api: WorkspaceAPI, id: UInt64, folder: String, instance: String) {
        self.instance = instance
        self.api = api
        self.id = id
        self.folder = folder
    }

    package func start() {
        guard loop == nil, !stopped else { return }
        loop = Task { await run() }
    }

    package func setVisible(_ value: Bool) {
        guard visible != value else { return }
        visible = value
        if visible { idle?.cancel() }
    }

    private func pause(_ milliseconds: Int) async {
        idle = Task { try? await Task.sleep(for: .milliseconds(milliseconds)) }
        await idle?.value
        idle = nil
    }

    package func resize(columns: Int, rows: Int) {
        cols = UInt64(min(500, max(10, columns)))
        self.rows = UInt64(min(250, max(2, rows)))
        if retry == 0 { idle?.cancel() }
    }

    package func send(_ text: String) {
        guard !stopped, !ended else { return }
        guard pending.utf8.count + text.utf8.count <= 262144 else {
            failure = "Input exceeded 256 KiB. The shell was closed to avoid sending a partial command."
            close()
            return
        }
        pending += text
        if retry == 0 { idle?.cancel() }
    }

    @discardableResult
    package func close() -> Task<Void, Never>? {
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
        let expiry = ContinuousClock.now + .seconds(1200)
        while !stopped {
            do {
                let response = try await api.terminal(command)
                guard response.ended || response.serial == command.serial else { throw ClientError.malformed }
                return response
            } catch {
                // A server rejection or a mismatched serial ends the shell.
                // Only an incomplete response can be replayed safely.
                let transient = error is URLError && ContinuousClock.now < expiry
                guard !stopped, transient || (retry < 3 && error is DecodingError) else { throw error }
                retry = min(6, retry + 1)
                await pause(min(5000, 200 << (retry - 1)))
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
                let command = Command(op: "term", id: id, subject: cols, version: rows, kind: visible ? nil : "drain",
                                      text: pending, token: token, serial: serial)
                pending = ""
                let result = try await exchange(command)
                if result.ended { token = ""; break }
                if stopped { break }
                if !result.data.isEmpty { output?(result.data) }
                if pending.isEmpty && command.subject == cols && command.version == rows {
                    // A PTY can return much less than the read buffer.
                    // Drain a burst promptly, then slow only idle shells.
                    if !result.data.isEmpty || command.text?.isEmpty == false { await pause(15) }
                    else { await pause(visible ? 120 : 1200) }
                }
            }
        } catch {
            if !stopped {
                failure = error.localizedDescription + (connected
                    ? " Some input may have reached the shell. Check your work before restarting."
                    : " Check the workspace connection before restarting.")
            }
        }
        ended = true
        connected = false
        pending = ""
        if !token.isEmpty {
            _ = try? await api.terminal(Command(op: "term-close", id: id, token: token))
        }
    }
}
