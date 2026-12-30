import SwiftUI
import WaffleCore

// The server supplies a turn identity but no start time. Time only what
// this window has observed, and stop scheduling updates while hidden.
struct LiveStep: View {
    @Environment(\.conversationTextSize) private var textSize
    @Environment(\.isEnabled) private var enabled
    let state: Snapshot
    let visible: Bool
    @State private var start = ContinuousClock.now
    @State private var seconds = 0

    private var activity: String {
        if state.pendingDecision != nil { return "Needs you" }
        switch state.live.tool {
        case "read": return "Reading a file"
        case "edit": return "Editing a file"
        case "write": return "Writing a file"
        case "bash": return "Running a command"
        case "code_search", "find_definition", "find_references": return "Searching"
        case "repo_map", "file_outline": return "Inspecting the project"
        case "":
            if !state.live.partial.isEmpty { return "Replying" }
            if !state.live.progress.isEmpty { return "Working" }
            return state.status == "Planning · Read-only tools" ? "Planning" : "Working"
        default: return state.live.tool
        }
    }

    private var step: String {
        if seconds >= 10 && state.live.turn?.isEmpty == false && state.live.progress.isEmpty &&
            (activity == "Working" || activity == "Planning") {
            return "Waiting for the model"
        }
        return activity
    }

    var body: some View {
        HStack(spacing: 8) {
            Text(verbatim: step).font(textSize.label).lineLimit(1).help(step)
            if state.live.turn?.isEmpty == false {
                Text(String(format: "%d:%02d", seconds / 60, seconds % 60))
                    .font(textSize.metadata).fixedSize()
                    .accessibilityHidden(true).help("Time since this window saw this step")
            }
        }
        .foregroundStyle(Reading.running)
        .task(id: visible && enabled && state.live.turn?.isEmpty == false) {
            guard visible && enabled && state.live.turn?.isEmpty == false else { return }
            while !Task.isCancelled {
                seconds = Int(start.duration(to: .now).components.seconds)
                try? await Task.sleep(for: .seconds(1))
            }
        }
        .onChange(of: activity) {
            start = .now
            seconds = 0
        }
        .onChange(of: step) {
            // The toolbar announces changes in overall activity.
            if visible && enabled && !["Needs you", "Planning", "Working"].contains(step) {
                AccessibilityNotification.Announcement(step).post()
            }
        }
    }
}
