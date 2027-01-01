import SwiftUI
import WaffleCore

struct TurnReviewView: View {
    @Environment(\.conversationTextSize) private var textSize
    @State private var expanded = false
    let result: TurnReview
    let onDisclosure: () -> Void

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
                if !result.reports.isEmpty || observed {
                    DisclosureGroup("Evidence", isExpanded: $expanded) {
                        VStack(alignment: .leading, spacing: 4) {
                            if !result.reports.isEmpty {
                                Text("Recorded checks").font(textSize.label)
                                records(result.reports)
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
