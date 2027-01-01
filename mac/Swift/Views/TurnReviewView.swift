import SwiftUI
import WaffleCore

struct TurnReviewView: View {
    @Environment(\.conversationTextSize) private var textSize
    @State private var expanded = false
    let result: TurnReview
    let onDisclosure: () -> Void

    private var hasChanges: Bool {
        !result.changeDirect.isEmpty || !result.changeObserved.isEmpty || result.changeIncomplete
    }

    private var observed: Bool {
        !result.drift.isEmpty || result.run?.paths.isEmpty == false || result.run?.partial == true
    }

    private var hasDetails: Bool {
        !result.reports.isEmpty || hasChanges || observed ||
            !result.checks.isEmpty || !result.review.isEmpty || !result.suggestions.isEmpty
    }

    private func outcomeLabel(_ value: String) -> String {
        switch value {
        case "passed": "Passed"
        case "failed": "Failed"
        case "empty": "No tests ran"
        case "unknown": "Activity unknown"
        default: value
        }
    }

    private func sourceLabel(_ value: String) -> String {
        value == "configured" ? "configured" : "inferred"
    }

    private func checkLine(_ item: CheckItem) -> String {
        let where_ = item.matched.isEmpty
            ? (item.scope.isEmpty ? "scope project" : "scope \(item.scope)")
            : "matched path \(item.matched)"
        return "\(outcomeLabel(item.outcome)) · \(item.kind) · \(item.command) · \(sourceLabel(item.source)) · \(where_)" +
            (item.reason.isEmpty ? "" : " · \(item.reason)")
    }

    private func reviewLine(_ item: ReviewItem) -> String {
        let location = item.path.isEmpty ? "" : " · \(item.path)" + (item.line > 0 ? ":\(item.line)" : "")
        return "Review warning · \(item.rule)" +
            (item.detail.isEmpty ? "" : " · \(item.detail)") + location + " · \(item.confidence)"
    }

    private var status: String {
        var labels: [String] = []
        if result.incomplete { labels.append("Verification incomplete") }
        if result.failed {
            labels.append("Check failed")
        } else if result.staticOnly {
            labels.append("Static check passed")
            labels.append(
                result.evidence == "tests"
                    ? "No confirmed tests for some changes"
                    : "No confirmed behavioural tests"
            )
        } else if result.result == "static" {
            labels.append("Static check passed")
        }
        labels.append(result.reports.isEmpty ? "No recorded checks" : "Current status unknown")
        return labels.joined(separator: " · ")
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            Divider().padding(.bottom, 8)
            Text(result.outcome.rawValue).font(textSize.label).foregroundStyle(Reading.text)
                .accessibilityElement(children: .contain).accessibilityLabel("Turn outcome")
            VStack(alignment: .leading, spacing: 8) {
                Text(status)
                    .foregroundStyle(result.failed ? Reading.danger : result.incomplete ? Reading.attention : Reading.secondary)
                if hasDetails {
                    DisclosureGroup("Evidence", isExpanded: $expanded) {
                        VStack(alignment: .leading, spacing: 4) {
                            if !result.reports.isEmpty {
                                Text("Recorded checks").font(textSize.label)
                                records(result.reports)
                            }
                            if !result.checks.isEmpty {
                                Text("Matched checks").font(textSize.label)
                                records(result.checks.map(checkLine))
                            }
                            if !result.review.isEmpty {
                                Text("Review warnings").font(textSize.label)
                                ForEach(result.review) { item in
                                    Text(verbatim: reviewLine(item))
                                        .foregroundStyle(Reading.attention).readingCode()
                                }
                            }
                            if !result.suggestions.isEmpty {
                                Text("Suggested checks").font(textSize.label)
                                records(result.suggestions.map { item in
                                    "\(item.kind.isEmpty ? "check" : item.kind) · \(item.command) · \(sourceLabel(item.source))" +
                                        (item.path.isEmpty ? "" : " · path \(item.path)") +
                                        (item.reason.isEmpty ? "" : " · \(item.reason)")
                                })
                            }
                            if hasChanges {
                                Text("Changes").font(textSize.label)
                                if !result.changeDirect.isEmpty {
                                    Text("Edited by a tool")
                                    records(result.changeDirect.map { item in
                                        "\(item.path) · \(item.operation) · \(item.confidence)" +
                                            (item.complete ? "" : " · incomplete")
                                    })
                                }
                                if !result.changeObserved.isEmpty {
                                    Text("Observed during commands")
                                    records(result.changeObserved.map { item in
                                        "observed · \(item.path) · \(item.operation) · \(item.confidence)" +
                                            (item.complete ? "" : " · incomplete")
                                    })
                                }
                                if result.changeIncomplete {
                                    Text("Change record incomplete. Some paths or observations may be missing or uncertain.")
                                        .foregroundStyle(Reading.attention)
                                }
                            }
                            if observed {
                                Text("Observed activity").font(textSize.label)
                                records(result.drift)
                                if let run = result.run {
                                    if !run.paths.isEmpty {
                                        Text("Direct writes and edits")
                                        records(run.paths)
                                    }
                                    if run.partial {
                                        Text("Some paths may be missing.").foregroundStyle(Reading.attention)
                                    }
                                }
                            }
                        }
                        .foregroundStyle(Reading.text).textSelection(.enabled).padding(.top, 4)
                    }
                    .onChange(of: expanded) { onDisclosure() }
                }
            }
            .font(textSize.metadata).foregroundStyle(Reading.secondary)
            .accessibilityElement(children: .contain).accessibilityLabel("Turn evidence")
        }
    }

    private func records(_ records: [String]) -> some View {
        ForEach(records.indices, id: \.self) { index in
            Text(verbatim: records[index]).readingCode()
        }
    }
}
