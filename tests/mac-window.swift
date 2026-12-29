import AppKit

// Exercise the real alert and delegate decisions without displaying a modal
// dialog or touching a user's running server.
@main @MainActor
struct QuitTests {
    static func main() {
        _ = NSApplication.shared
        var warnings = 0
        var choice = NSApplication.ModalResponse.alertSecondButtonReturn
        let owner = ServerQuit(owner: true) { alert in
            warnings += 1
            precondition(alert.buttons.map(\.title) == ["Keep Server Running", "Cancel", "Stop Server and Quit"])
            precondition(alert.buttons[1].keyEquivalent == "\u{1b}")
            precondition(alert.buttons.last?.hasDestructiveAction == true)
            precondition(alert.informativeText.contains("coding turns"))
            return choice
        }
        let client = ServerQuit(owner: false) { _ in preconditionFailure("An attached client cannot stop the server") }
        precondition(owner.confirm(remainingWindows: 1) && warnings == 0)
        precondition(client.confirm() && warnings == 0)
        precondition(!owner.confirm() && warnings == 1)
        choice = .alertFirstButtonReturn
        precondition(owner.confirm() && warnings == 2)
        owner.begin { preconditionFailure("Must wait for the worker") }
        precondition(!owner.confirm() && warnings == 2)
        precondition(waffleChoice() == 2)
        var finishes = 0
        client.begin { finishes += 1 }
        client.begin { finishes += 1 }
        precondition(finishes == 1)
        let stop = ServerQuit(owner: true) { _ in .alertThirdButtonReturn }
        precondition(stop.confirm())
        stop.begin { preconditionFailure("Must wait for the worker") }
        precondition(waffleChoice() == 1)
        print("Last-window and app quits respect ownership, cancellation, keep and explicit stop")
    }
}
