import SwiftUI

struct RunApprovalSheet: View {
    let store: WorkspaceStore
    let review: RunApproval
    @Environment(\.dismiss) private var dismiss

    private var permissions: String {
        if let request = review.request {
            if request.text.split(whereSeparator: \.isWhitespace).first == "/plan" {
                return "Read-only planning. Implementation needs separate approval."
            }
            if review.target.planning { return "Read-only discussion. The draft stays unchanged." }
        }
        return "This run uses the session’s normal tool permissions."
    }

    var body: some View {
        let target = review.target
        let current = review.matches(store.detail)
        VStack(alignment: .leading, spacing: 12) {
            Text(review.request == nil ? "Implement plan v\(target.version)?" : "Run shared request?")
                .font(.title2.bold())
            Grid(alignment: .leading, horizontalSpacing: 12, verticalSpacing: 4) {
                GridRow { Text("Session"); Text(verbatim: review.session) }
                GridRow { Text("Model"); Text(verbatim: target.model) }
                GridRow { Text("Thinking"); Text(verbatim: target.thinking.isEmpty ? "Provider default" : target.thinking) }
                GridRow { Text("Project"); Text(verbatim: target.folder) }
            }.textSelection(.enabled)
            Text(permissions).foregroundStyle(.secondary)
            if let request = review.request {
                Text("Shared input from \(request.name)").font(.headline)
                SourceText(text: request.text)
            }
            if target.document != 0 {
                Text("Shared draft v\(target.version)").font(.headline)
                SourceText(text: review.draft)
            }
            if !current {
                Label("The request, draft or session settings changed. Close this sheet and review again.",
                      systemImage: "exclamationmark.triangle")
            }
            HStack {
                Spacer()
                Button("Cancel") { dismiss() }.keyboardShortcut(.cancelAction)
                Button(review.plan?.label ?? "Run once") {
                    dismiss()
                    Task { await store.approve(review) }
                }
                .buttonStyle(.borderedProminent)
                .disabled(!current || store.busy || store.offline != nil || store.waitingForRevision)
            }
        }
        .padding(20).frame(width: 650, height: 565)
    }
}
