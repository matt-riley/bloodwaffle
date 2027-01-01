import Foundation

package struct TurnReview: Identifiable {
    package let id: UInt64
    package let outcome: Activity
    package let result, evidence: String
    package let reports, drift: [String]
    package let staticOnly, failed, incomplete: Bool
    package let run: Snapshot.RunFiles?

    private struct StructuredSummary: Decodable {
        let result, evidence: String
        let staticOnly: [String]?
        let failed, incomplete: Bool?
    }

    private struct ParsedSummary {
        let result, evidence: String
        let staticOnly, failed, incomplete: Bool
    }

    private static let validResults: Set<String> = [
        "tested", "static", "static_only", "failed", "unverified", "unsupported", "partial"
    ]
    private static let validEvidence: Set<String> = ["tests", "static", "none"]

    // Keep reports verbatim. These prefixes only promote warnings from
    // the server's verification event when structured detail is absent.
    private static let gaps = [
        "Unverified · ", "Static checks only, no tests ran · ",
        "No tests ran · ", "Exited successfully, test count unknown · ",
        "No recognised check · ", "Review debug markers · ", "Partial scan."
    ]
    private static let staticPasses = [
        "Passed · syntax · ", "Passed · static · ", "Passed · lint · ", "Passed · project check · "
    ]

    private static func parse(_ entry: Entry) -> ParsedSummary {
        let trimmed = entry.detail.trimmingCharacters(in: .whitespacesAndNewlines)
        if !trimmed.isEmpty, let data = trimmed.data(using: .utf8),
           let decoded = try? JSONDecoder().decode(StructuredSummary.self, from: data),
           validResults.contains(decoded.result), validEvidence.contains(decoded.evidence) {
            let failed = decoded.failed == true || decoded.result == "failed"
            let staticOnly = decoded.result == "static_only" || (decoded.staticOnly?.isEmpty == false)
            let incomplete = decoded.incomplete == true || failed || staticOnly
            return ParsedSummary(result: decoded.result, evidence: decoded.evidence,
                                 staticOnly: staticOnly, failed: failed, incomplete: incomplete)
        }
        let lines = entry.text.split(separator: "\n")
        let failed = lines.contains { $0.hasPrefix("Failed · ") }
        let staticOnly = lines.contains { $0.hasPrefix("Static checks only, no tests ran · ") }
        let unverified = lines.contains { $0.hasPrefix("Unverified · ") }
        let unsupported = lines.contains { $0.hasPrefix("No recognised check · ") }
        let partial = lines.contains { $0.hasPrefix("Partial scan.") }
        let gap = lines.contains { line in gaps.contains { line.hasPrefix($0) } }
        let hasTests = lines.contains { $0.hasPrefix("Passed · project tests · ") }
        let hasStatic = lines.contains { line in staticPasses.contains { line.hasPrefix($0) } }
        let evidence = hasTests ? "tests" : hasStatic ? "static" : "none"
        let result = if failed { "failed" }
            else if unverified { "unverified" }
            else if staticOnly { "static_only" }
            else if unsupported { "unsupported" }
            else if partial { "partial" }
            else if hasTests { "tested" }
            else if hasStatic { "static" }
            else { "unverified" }
        return ParsedSummary(result: result, evidence: evidence, staticOnly: staticOnly,
                             failed: failed, incomplete: failed || gap)
    }

    package init?(events: ArraySlice<Entry>, run: Snapshot.RunFiles?) {
        guard let start = events.first, start.id > 0,
              zip(events, events.dropFirst()).allSatisfy({ $0.id < $1.id }),
              let outcome = events.reversed().lazy.compactMap(\.outcome).first else { return nil }
        id = start.id
        self.outcome = outcome
        self.run = run
        let machine = events.filter { $0.author == 0 }
        let verifications = machine.filter { $0.kind == "verification" }
        reports = verifications.map(\.text)
        let summaries = verifications.map(Self.parse)
        drift = machine.filter { $0.kind == "drift" }.map(\.text)
        failed = summaries.contains(where: \.failed)
        staticOnly = summaries.contains(where: \.staticOnly)
        evidence = if summaries.contains(where: { $0.evidence == "tests" }) { "tests" }
            else if summaries.contains(where: { $0.evidence == "static" }) { "static" }
            else { "none" }
        result = if summaries.isEmpty { "none" }
            else if failed { "failed" }
            else if summaries.contains(where: { $0.result == "unverified" }) { "unverified" }
            else if staticOnly { "static_only" }
            else if summaries.contains(where: { $0.result == "unsupported" }) { "unsupported" }
            else if summaries.contains(where: { $0.result == "partial" }) { "partial" }
            else if summaries.contains(where: { $0.result == "tested" }) { "tested" }
            else if summaries.contains(where: { $0.result == "static" }) { "static" }
            else { "unverified" }
        let interrupted = machine.contains {
            $0.kind == "notice" && $0.text == "Verification was interrupted. This is the last complete answer."
        }
        let latestReport = machine.lastIndex { $0.kind == "verification" }
        let laterActivity = latestReport.map { index in
            machine.dropFirst(index + 1).contains { $0.isTool || $0.kind == "drift" }
        } ?? false
        incomplete = outcome != .finished || failed || summaries.contains(where: \.incomplete) || interrupted || laterActivity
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
