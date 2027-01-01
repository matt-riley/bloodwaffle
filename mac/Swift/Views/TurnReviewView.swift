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

    private var status: String {
        var labels: [String] = []
        if result.incomplete { labels.append("Verification incomplete") }
        if result.failed {
            labels.append("Check failed")
        } else if result.staticOnly {
            labels.append("Static check passed")
            labels.append(
                result.evidence == "tests"
                    ? "No behavioural tests for some changes"
                    : "No behavioural tests"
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
                if !result.reports.isEmpty || hasChanges || observed {
                    DisclosureGroup("Evidence", isExpanded: $expanded) {
                        VStack(alignment: .leading, spacing: 4) {
                            if !result.reports.isEmpty {
                                Text("Recorded checks").font(textSize.label)
                                records(result.reports)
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
