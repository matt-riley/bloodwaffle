import SwiftUI

struct PendingToolReview: View {
    let store: WorkspaceStore

    var body: some View {
        let pending = store.snapshot?.awaitingReview.filter(\.needsToolReview) ?? []
        if let first = pending.first {
            HStack {
                Label("Tool approval", systemImage: "hand.raised.fill").foregroundStyle(Reading.attention)
                if pending.count == 1 {
                    Text(verbatim: first.name).lineLimit(1)
                    Spacer()
                    Button("Review in New Window", systemImage: "arrow.up.right.square") {
                        store.openToolReview(first.id)
                    }
                } else {
                    Spacer()
                    Menu("Review in New Window") {
                        ForEach(pending) { item in
                            Button(store.snapshot?.path(to: item) ?? item.name) { store.openToolReview(item.id) }
                        }
                    }.fixedSize()
                }
            }
            .padding(.horizontal, 16).padding(.vertical, 8).background(Reading.attentionBg)
            .disabled(store.offline != nil || store.reviewingClose || store.openConnection == nil)
        }
    }
}

// Keep the invitation visible even when the transcript is scrolled back.
// Opening and closing a preview never answers the server.
struct ApprovalPrompt: View {
    let store: WorkspaceStore
    let state: Snapshot
    let decision: Decision
    @State private var reviewing = false
    @State private var reviewedTurn: String?

    var body: some View {
        HStack {
            Label(decision.title.isEmpty ? "Approval required" : decision.title, systemImage: "hand.raised.fill")
                .font(.headline)
            Spacer()
            ApprovalTime(live: state.live)
            Button("Review…") { reviewedTurn = state.live.turn; reviewing = true }.buttonStyle(.borderedProminent)
        }
        .padding(.horizontal, 18).padding(.vertical, 10).foregroundStyle(Reading.attention).background(Reading.attentionBg)
        .sheet(isPresented: $reviewing) {
            ApprovalView(store: store, session: state.selected, folder: state.folder,
                         tool: state.live.tool, decision: decision, turn: reviewedTurn)
        }
    }
}

private struct ApprovalTime: View {
    @Environment(\.conversationTextSize) private var textSize
    let live: Snapshot.Live
    var body: some View {
        TimelineView(.periodic(from: .now, by: 1)) { _ in
            if let seconds = live.approvalSeconds {
                Text(seconds == 0 ? "Expired" : String(format: "%d:%02d left", seconds / 60, seconds % 60))
                    .font(textSize.metadata).foregroundStyle(Reading.secondary)
            }
        }
    }
}

struct ApprovalView: View {
    let store: WorkspaceStore
    let session: UInt64
    let folder, tool: String
    let decision: Decision
    let turn: String?
    @Environment(\.dismiss) private var dismiss
    @State private var response = ""

    private var current: Bool {
        store.selection == session && store.detail?.pendingDecision == decision && store.detail?.live.turn == turn
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            VStack(alignment: .leading, spacing: 6) {
                Label(decision.title.isEmpty ? "Approval required" : decision.title, systemImage: "hand.raised")
                    .font(.title2.bold())
                Text(verbatim: folder).foregroundStyle(Reading.secondary).textSelection(.enabled)
                if current, let live = store.detail?.live { ApprovalTime(live: live) }
            }.padding(18)
            Divider()
            ScrollView {
                VStack(alignment: .leading, spacing: 14) {
                    if !decision.reason.isEmpty {
                        Label(decision.reason, systemImage: "exclamationmark.triangle")
                            .fixedSize(horizontal: false, vertical: true)
                    }
                    if tool == "bash" {
                        Text("Shell commands can access files outside this folder.").foregroundStyle(Reading.secondary)
                    }
                    ToolArguments(name: tool, raw: decision.message, input: ToolInput.parse(decision.message))
                    if decision.method == "select" {
                        Picker("Answer", selection: $response) {
                            Text("Choose…").tag("")
                            ForEach(decision.options, id: \.self) { Text($0).tag($0) }
                        }
                    } else if decision.method != "confirm" {
                        TextField("Response", text: $response, axis: .vertical)
                    }
                }.frame(maxWidth: .infinity, alignment: .leading).padding(18)
            }
            Divider()
            HStack {
                Button("Later") { dismiss() }.keyboardShortcut(.cancelAction)
                Spacer()
                if store.offline != nil { Text("Offline").foregroundStyle(Reading.secondary) }
                Group {
                    Button("Decline", role: .destructive) { submit(false) }
                    Button(decision.method == "confirm" ? "Approve once" : "Submit") { submit(true) }
                        .fixtureTarget("approve")
                        .buttonStyle(.borderedProminent)
                        .disabled(decision.method == "select" && response.isEmpty)
                }.disabled(!current || store.busy || store.offline != nil)
            }.padding(16)
        }
        .frame(width: 660, height: 490)
        .onChange(of: current) { if !current { dismiss() } }
    }

    private func submit(_ allow: Bool) {
        Task {
            await store.respond(in: session, to: decision, allow: allow, text: response, turn: turn)
            dismiss()
        }
    }
}
