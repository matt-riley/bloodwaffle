import AppKit

// Blood owns the child and credentials. Only the keep/stop decision crosses
// the bridge, once per attempt, even if the worker has not started waiting.
private final class ShutdownChoice: @unchecked Sendable {
    private let condition = NSCondition()
    private var pending: Int32 = 0

    func submit(keep: Bool) {
        condition.lock()
        pending = keep ? 2 : 1
        condition.signal()
        condition.unlock()
    }

    func wait() -> Int32 {
        condition.lock()
        defer { condition.unlock() }
        while pending == 0 { condition.wait() }
        defer { pending = 0 }
        return pending
    }
}

private let decision = ShutdownChoice()

#if compiler(>=6.3)
@c(waffle_choice)
#else
@_cdecl("waffle_choice")
#endif
public func waffleChoice() -> Int32 { decision.wait() }

#if compiler(>=6.3)
@c(waffle_completed)
#else
@_cdecl("waffle_completed")
#endif
public func waffleCompleted(_ status: Int32) {
    // TerminateLater runs a modal event loop. A normal main-queue callback
    // alone may never execute while AppKit is waiting for our reply.
    RunLoop.main.perform(inModes: [.modalPanel, .default]) {
        MainActor.assumeIsolated { ServerQuit.completed(status) }
    }
}

@MainActor
final class ServerQuit {
    private let owner: Bool
    private let prompt: (NSAlert) -> NSApplication.ModalResponse
    private var keep = false
    private var confirming = false
    private var started = false
    private static var completion: ((Int32) -> Void)?

    init(owner: Bool, prompt: @escaping (NSAlert) -> NSApplication.ModalResponse = { $0.runModal() }) {
        self.owner = owner
        self.prompt = prompt
    }

    // No AppKit run loop exists on a rejected launch. Release the Blood
    // worker so it can reap its child and the launcher can return an error.
    nonisolated static func abortLaunch() { decision.submit(keep: false) }

    func confirm(remainingWindows: Int = 0) -> Bool {
        guard !confirming, !started else { return false }
        guard owner, remainingWindows == 0 else { return true }
        confirming = true
        defer { confirming = false }
        let alert = NSAlert()
        alert.messageText = "Keep the Bloodwaffle server running?"
        alert.informativeText = "This app started the local server. Stopping it interrupts coding turns and terminals, and disconnects everyone using it. You can keep it running in the background and use “bloodwaffle stop” later."
        alert.addButton(withTitle: "Keep Server Running")
        alert.addButton(withTitle: "Cancel").keyEquivalent = "\u{1b}"
        alert.addButton(withTitle: "Stop Server and Quit").hasDestructiveAction = true
        switch prompt(alert) {
        case .alertFirstButtonReturn: keep = true
        case .alertThirdButtonReturn: keep = false
        default: return false
        }
        return true
    }

    func begin(_ finish: @escaping () -> Void) {
        guard !started else { return }
        started = true
        guard owner else { finish(); return }
        Self.completion = { [self] status in handle(status, finish: finish) }
        decision.submit(keep: keep)
    }

    fileprivate static func completed(_ status: Int32) {
        completion?(status)
    }

    private func handle(_ status: Int32, finish: () -> Void) {
        if status == 2 {
            let alert = NSAlert()
            alert.messageText = "Couldn’t keep the server running"
            alert.informativeText = "Check disk space and permissions. Stopping interrupts running tasks and disconnects other clients."
            alert.addButton(withTitle: "Try Again")
            alert.addButton(withTitle: "Stop Server and Quit").hasDestructiveAction = true
            decision.submit(keep: prompt(alert) == .alertFirstButtonReturn)
            return
        }
        Self.completion = nil
        if status != 0 {
            let alert = NSAlert()
            alert.messageText = "The local server could not be kept running."
            alert.runModal()
        }
        finish()
    }
}
