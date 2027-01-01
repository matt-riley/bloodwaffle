import SwiftUI
import WaffleCore

struct RequestReviewButton: View {
    let store: WorkspaceStore
    let state: Snapshot
    let request: Entry
    @State private var review: RunApproval?
    @State private var unavailable = false
    @State private var previousFocus = WorkspaceFocus()

    var body: some View {
        Button("Review request…") {
            guard store.detail?.matchesRequest(request, in: state.selected) == true else { return }
            previousFocus.capture(state.selected, window: store.window)
            if let target = state.approving(request.id), target.matches(store.detail) {
                review = target
            } else {
                unavailable = true
            }
        }
        .fixtureTarget("reviewRequest")
        .disabled(store.busy || store.offline != nil || store.waitingForRevision)
        .sheet(item: $review, onDismiss: restoreFocus) { item in
            RunApprovalSheet(store: store, review: item)
        }
        .sheet(isPresented: $unavailable, onDismiss: restoreFocus) {
            UnavailableRequest(store: store, state: state, request: request)
        }
    }

    private func restoreFocus() {
        previousFocus.restore(store.selection)
        previousFocus.reset()
    }
}

// A running session or an unavailable model can prevent approval. Keep the
// request inspectable and allow an explicit refusal without inventing a target.
private struct UnavailableRequest: View {
    let store: WorkspaceStore
    let state: Snapshot
    let request: Entry
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        let current = store.detail?.matchesRequest(request, in: state.selected) == true
        VStack(alignment: .leading, spacing: 12) {
            if current {
                Text("Request from " + request.name).font(.headline).accessibilityAddTraits(.isHeader)
                Text(verbatim: state.current?.name ?? "")
                Text(state.current?.running == true ? "Wait for the current turn to finish before running this request." :
                     "The run destination is unavailable. Check the session and its model.")
                    .foregroundStyle(Reading.secondary)
                SourceText(text: request.text)
            } else {
                Text("This request is no longer available.")
                Spacer()
            }
            HStack {
                Button("Review later") { dismiss() }.keyboardShortcut(.cancelAction)
                Spacer()
                Button("Decline", role: .destructive) {
                    Task {
                        guard store.detail?.matchesRequest(request, in: state.selected) == true else { return }
                        await store.declineRequest(in: state.selected, event: request.id)
                        dismiss()
                    }
                }.disabled(!current || store.busy || store.offline != nil)
            }.accessibilityElement(children: .contain).accessibilityLabel("Request actions")
        }
        .padding(16).frame(width: 600, height: 390)
    }
}

struct RunApprovalSheet: View {
    let store: WorkspaceStore
    let review: RunApproval
    var planReview: PlanReview? = nil
    @Environment(\.dismiss) private var dismiss
    @FocusState private var laterFocused: Bool
    @State private var stale = false

    private var permissions: String {
        if let request = review.request {
            if request.text.split(whereSeparator: \.isWhitespace).first == "/plan" {
                return "Read-only planning. Implementation needs separate approval."
            }
            if review.isInspect {
                return "Read-only inspection. Writes, edits and Bash are disabled. No plan document is created."
            }
            if review.target.planning { return "Read-only discussion. The draft stays unchanged." }
            return "This run uses the session’s normal tool permissions."
        }
        return "Implementation returns to the session’s normal tool permissions."
    }

    var body: some View {
        let target = review.target
        let current = !stale && (planReview.map { store.matches($0) } ?? review.matches(store.detail))
        VStack(alignment: .leading, spacing: 12) {
            if current {
                Text(review.request == nil ? "Implement plan v\(target.version)?" : "Run shared request?")
                    .font(.headline).accessibilityAddTraits(.isHeader)
                ScrollView {
                    VStack(alignment: .leading, spacing: 12) {
                        Grid(alignment: .leading, horizontalSpacing: 12, verticalSpacing: 4) {
                            GridRow { Text("Session"); Text(verbatim: review.session) }
                            GridRow { Text("Model"); Text(verbatim: target.model) }
                            GridRow { Text("Thinking"); Text(verbatim: target.thinking.isEmpty ? "Provider default" : target.thinking) }
                            GridRow { Text("Project folder"); Text(verbatim: target.folder) }
                        }.textSelection(.enabled)
                        Text(permissions).foregroundStyle(Reading.secondary)
                        if let request = review.request {
                            CodeSection(title: "Shared input from " + request.name, text: request.text)
                        }
                        if target.document != 0 {
                            CodeSection(title: planReview == nil ? "Shared draft v\(target.version)" :
                                        "Plan source v\(target.version)", text: review.draft)
                        }
                    }.frame(maxWidth: .infinity, alignment: .leading)
                    .fixtureTarget("requestEvidence")
                }
            } else {
                Label(planReview == nil ? "The request, draft or session settings changed. Close this sheet and review again." :
                        "The plan or its destination changed. Close this sheet and review again.",
                      systemImage: "exclamationmark.triangle")
                    .fixtureTarget("planStale")
                Spacer()
            }
            HStack {
                Button("Review later") { dismiss() }.keyboardShortcut(.cancelAction).focused($laterFocused)
                Spacer()
                Group {
                    if let request = review.request {
                        Button("Decline", role: .destructive) {
                            Task {
                                guard review.matches(store.detail) else { return }
                                await store.declineRequest(in: target.id, event: request.id)
                                dismiss()
                            }
                        }
                    }
                    if let planReview {
                        Button("Approve v\(target.version) and implement") {
                            Task { await store.confirmPlan(planReview) }
                        }.fixtureTarget("approvePlan")
                    } else {
                        Button("Run once") {
                            dismiss()
                            Task { await store.approve(review) }
                        }.fixtureTarget("approveRequest")
                    }
                }.disabled(!current || store.busy || store.offline != nil || store.waitingForRevision)
            }
            .accessibilityElement(children: .contain).accessibilityLabel("Decision actions")
        }
        .padding(16).frame(width: 600, height: 390)
        .onAppear { laterFocused = true }
        .onChange(of: current, initial: true) {
            if !current && !stale && planReview != nil {
                stale = true
                laterFocused = true
                AccessibilityNotification.Announcement("The plan or its destination changed. Review it again.").post()
            }
        }
    }
}
