import Foundation

package struct TurnReview: Identifiable {
    package let id: UInt64
    package let outcome: Activity
    package let reports, drift: [String]
    package let failed, incomplete: Bool
    package let run: Snapshot.RunFiles?

    // Keep reports verbatim. These prefixes only promote warnings from
    // the server's verification event, never a pass or an overall verdict.
    private static let gaps = [
        "Unverified · ", "No tests ran · ", "Exited successfully, test count unknown · ",
        "No recognised check · ", "Review debug markers · ", "Partial scan."
    ]

    package init?(events: ArraySlice<Entry>, run: Snapshot.RunFiles?) {
        guard let start = events.first, start.id > 0,
              zip(events, events.dropFirst()).allSatisfy({ $0.id < $1.id }),
              let outcome = events.reversed().lazy.compactMap(\.outcome).first else { return nil }
        id = start.id
        self.outcome = outcome
        self.run = run
        let machine = events.filter { $0.author == 0 }
        reports = machine.filter { $0.kind == "verification" }.map(\.text)
        drift = machine.filter { $0.kind == "drift" }.map(\.text)
        let lines = reports.flatMap { $0.split(separator: "\n") }
        failed = lines.contains { $0.hasPrefix("Failed · ") }
        let gap = lines.contains { line in Self.gaps.contains { line.hasPrefix($0) } }
        let interrupted = machine.contains {
            $0.kind == "notice" && $0.text == "Verification was interrupted. This is the last complete answer."
        }
        let latestReport = machine.lastIndex { $0.kind == "verification" }
        let laterActivity = latestReport.map { index in
            machine.dropFirst(index + 1).contains { $0.isTool || $0.kind == "drift" }
        } ?? false
        incomplete = outcome != .finished || failed || gap || interrupted || laterActivity
    }
}

extension Snapshot {
    package var reviewRun: RunFiles? {
        guard canReview, current?.running == false, let lastRun,
              lastRun.folder.utf8.elementsEqual(folder.utf8) else { return nil }
        return lastRun
    }

    package var turnReview: TurnReview? {
        guard canReview, current?.kind == "session", current?.running == false,
              let start = events.lastIndex(where: \.startsTurn) else { return nil }
        return TurnReview(events: events[start...], run: reviewRun)
    }
}
