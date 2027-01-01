import SwiftUI
import WaffleCore

struct PendingToolReview: View {
    let store: WorkspaceStore

    var body: some View {
        let pending = store.snapshot?.awaitingReview.filter(\.needsToolReview) ?? []
        if let first = pending.first {
            HStack {
                Label(pending.contains(where: { $0.awaitingQuestion == true }) ? "Decision" : "Tool approval",
                      systemImage: "hand.raised.fill").foregroundStyle(Reading.attention)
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


// Keep the invitation visible when reading an earlier turn. Only a deliberate
// review opens the evidence. Neither arrival nor dismissal moves the draft.
struct ApprovalPrompt: View {
    let store: WorkspaceStore
    let state: Snapshot
    @Environment(\.conversationHeight) private var height
    @State private var width: CGFloat = 0
    @State private var inline: ToolDecisionReview?
    @State private var sheet: ToolDecisionReview?
    @State private var previousFocus = WorkspaceFocus()

    private var fits: Bool { width >= 480 && height >= 620 }

    var body: some View {
        if let review = ToolDecisionReview(state) {
            VStack(spacing: 0) {
                if let inline {
                    ApprovalView(store: store, review: inline, collapse: closeInline)
                        .frame(height: min(250, height / 3))
                } else {
                    HStack(spacing: 8) {
                        Image(systemName: "hand.raised.fill").accessibilityHidden(true)
                        VStack(alignment: .leading, spacing: 2) {
                            Text(review.question).font(.headline).accessibilityAddTraits(.isHeader)
                            Text(verbatim: review.summary).readingCode().lineLimit(1).truncationMode(.middle)
                                .foregroundStyle(Reading.text)
                        }
                        Spacer(minLength: 0)
                        ApprovalTime(live: state.live)
                        Button("Review…") {
                            guard store.canAnswer(review) else { return }
                            previousFocus.capture(review.session, window: store.window)
                            if fits && review.canExpandInline { inline = review }
                            else { sheet = review }
                        }
                        .fixtureTarget("reviewDecision")
                        .disabled(!store.canAnswer(review))
                    }
                    .padding(.horizontal, 12).padding(.vertical, 8)
                }
            }
            .foregroundStyle(Reading.attention)
            .background(Reading.attentionBg, in: RoundedRectangle(cornerRadius: 10))
            .readingColumn(inset: 12)
            .onGeometryChange(for: CGFloat.self) { $0.size.width } action: { width = $0 }
            .sheet(item: $sheet, onDismiss: restoreFocus) { item in
                ApprovalView(store: store, review: item)
                    .frame(width: 600, height: 390)
            }
            .onChange(of: fits) { if !fits && inline != nil { closeInline() } }
            .onDisappear { restoreFocus() }
        }
    }

    private func closeInline() {
        inline = nil
        restoreFocus()
    }

    private func restoreFocus() {
        previousFocus.restore(store.selection)
        previousFocus.reset()
    }
}

struct RepeatChecks: View {
    let store: WorkspaceStore
    let state: Snapshot

    var body: some View {
        if let grant = state.live.repeatGrant {
            TimelineView(.periodic(from: .now, by: 1)) { _ in
                let seconds = grant.seconds
                if seconds > 0 {
                    HStack {
                        VStack(alignment: .leading) {
                            Text(verbatim: "\(grant.reviewer) · \(grant.remaining) remaining").font(.headline)
                            Text(verbatim: grant.preview.components(separatedBy: "\n").first ?? "")
                                .readingCode().lineLimit(1).truncationMode(.middle)
                        }
                        Spacer()
                        Text(String(format: "%d:%02d left", seconds / 60, seconds % 60))
                            .font(.callout.monospacedDigit()).fixedSize()
                        Button("Revoke") {
                            Task { await store.revokeRepeats(in: state.selected, turn: state.live.turn, grant: grant.id) }
                        }
                        .disabled(store.offline != nil || store.busy)
                    }
                    .padding(.horizontal, 12).padding(.vertical, 8)
                    .foregroundStyle(Reading.attention)
                    .background(Reading.attentionBg, in: RoundedRectangle(cornerRadius: 10))
                    .readingColumn(inset: 12)
                }
            }
        }
    }
}

private struct ApprovalTime: View {
    let live: Snapshot.Live

    var body: some View {
        TimelineView(.periodic(from: .now, by: 1)) { _ in
            if let seconds = live.approvalSeconds {
                Text(seconds == 0 ? "Expired" : String(format: "%d:%02d left", seconds / 60, seconds % 60))
                    .font(.callout.monospacedDigit()).foregroundStyle(Reading.secondary).fixedSize()
            }
        }
    }
}

struct ApprovalView: View {
    let store: WorkspaceStore
    let review: ToolDecisionReview
    var collapse: (() -> Void)?
    @Environment(\.dismiss) private var dismiss
    @State private var choice = ""
    @State private var response = ""
    private var question: Bool { review.decision.method == "select" }
    @FocusState private var laterFocused: Bool

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            if review.matches(store.detail), let live = store.detail?.live {
                HStack {
                    Text(review.question).font(.headline).accessibilityAddTraits(.isHeader)
                    Spacer()
                    ApprovalTime(live: live)
                }
                .foregroundStyle(Reading.attention).padding(12)
                Divider()
                ScrollView {
                    evidence.frame(maxWidth: .infinity, alignment: .leading).padding(12)
                }
                Divider()
                actions
            } else {
                Label(store.detail?.live.approvalSeconds == 0 ? "This decision expired." :
                      "This decision changed or is no longer available.", systemImage: "exclamationmark.triangle")
                    .padding(12)
                Spacer()
                later.padding(12)
            }
        }
        .foregroundStyle(Reading.text)
        .onAppear {
            if collapse == nil { laterFocused = true }
            if let draft = store.decisionDrafts[review.session], draft.turn == review.turn, draft.id == review.id {
                choice = draft.choice
                response = draft.text
            }
        }
        .onChange(of: choice) { saveDraft() }
        .onChange(of: response) { saveDraft() }
    }

    private func saveDraft() {
        guard review.matches(store.detail) else { return }
        var draft = DecisionDraft(review)
        draft.choice = choice
        draft.text = response
        store.decisionDrafts[review.session] = draft
    }

    private var evidence: some View {
        VStack(alignment: .leading, spacing: 12) {
            Text(verbatim: review.folder).foregroundStyle(Reading.secondary).textSelection(.enabled)
            if let recipient = review.decision.recipient, !recipient.isEmpty {
                Text(verbatim: recipient).foregroundStyle(Reading.secondary)
            }
            if !review.decision.reason.isEmpty {
                Label(review.decision.reason, systemImage: "exclamationmark.triangle")
                    .fixedSize(horizontal: false, vertical: true)
            }
            if review.tool == "bash" {
                Text("Shell commands can access files outside this folder.").foregroundStyle(Reading.secondary)
            }
            if question {
                Picker("Choose an option", selection: $choice) {
                    Text("Choose…").tag("")
                    ForEach(review.decision.options, id: \.self) { Text(verbatim: $0).tag($0) }
                }
                .disabled(!response.isEmpty)
            } else if review.decision.method == "disclosure" {
                CodeSection(title: "Exact outbound JSON", text: review.decision.message)
            } else if review.decision.message.isEmpty || ToolInput.isWithheld(review.decision.message) {
                Label("Arguments withheld", systemImage: "lock")
            } else if !review.canSubmit {
                Label("A complete preview is unavailable. You can decline this request.", systemImage: "exclamationmark.triangle")
            } else if review.tool == "edit", let input = review.input, !input.replacements.isEmpty {
                if let path = input.path {
                    Label(path, systemImage: "doc").readingCode().textSelection(.enabled)
                }
                ForEach(input.replacements.indices, id: \.self) { index in
                    let change = input.replacements[index]
                    CodeSection(title: "Old text", text: change.oldText)
                    CodeSection(title: "New text", text: change.newText)
                }
                DisclosureGroup("Raw arguments") { CodeSection(title: "JSON", text: review.decision.message) }
            } else {
                ToolArguments(name: review.tool, raw: review.decision.message, input: review.input)
            }
            if let repeatCheck = review.decision.repeatCheck, !repeatCheck.isEmpty {
                Text(verbatim: repeatCheck).fixedSize(horizontal: false, vertical: true)
            }
            if review.decision.method != "disclosure", store.detail?.supportsDecisions == true {
                TextField(question ? "Or enter your own answer (optional)" : "Reason for declining (optional)",
                          text: $response, axis: .vertical)
                    .disabled(!choice.isEmpty)
                if response.utf8.count > 1024 { Text("Enter up to 1 KiB of text.").foregroundStyle(.red) }
            }
        }
        .fixtureTarget("evidence")
    }

    private var later: some View {
        Button("Review later", action: close).keyboardShortcut(.cancelAction).focused($laterFocused)
    }

    private var actions: some View {
        HStack {
            later
            Spacer()
            if store.offline != nil { Text("Offline").foregroundStyle(Reading.secondary) }
            Group {
                ReviewAction(title: review.decision.method == "disclosure" ? "Cancel" : question ? "Skip" : "Decline", destructive: !question) { submit(false) }
                    .fixtureTarget("decline").disabled(!question && response.utf8.count > 1024)
                if review.canSubmit {
                    if review.decision.repeatCheck?.isEmpty == false {
                        ReviewAction(title: "Allow up to 3 starts") { submit(true, repeatCheck: true) }
                            .fixtureTarget("approveRepeats")
                    }
                    ReviewAction(title: review.decision.method == "disclosure" ? "Send once" : question ? "Answer" : "Allow once") { submit(true) }
                        .fixtureTarget("approve")
                        .disabled(question && (response.utf8.count > 1024 ||
                            (choice.isEmpty && response.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)))
                }
            }
            .disabled(!store.canAnswer(review))
        }
        .accessibilityElement(children: .contain).accessibilityLabel("Decision actions").padding(12)
    }

    private func close() {
        if let collapse { collapse() }
        else { dismiss() }
    }

    private func submit(_ allow: Bool, repeatCheck: Bool = false) {
        Task {
            guard store.canAnswer(review) else { return }
            let text = question && !choice.isEmpty ? choice : response
            await store.respond(in: review.session, to: review.decision, allow: allow, text: text,
                                turn: review.turn, custom: question && choice.isEmpty, repeatCheck: repeatCheck)
            close()
        }
    }
}

// Keep review actions in the native responder chain beside the scrollable
// evidence. Neither action takes the window's default Return key.
private struct ReviewAction: NSViewRepresentable {
    let title: String
    var destructive = false
    let action: () -> Void
    @Environment(\.isEnabled) private var enabled

    final class Coordinator: NSObject {
        var action: () -> Void
        init(_ action: @escaping () -> Void) { self.action = action }
        @objc func submitAction() { action() }
    }

    func makeCoordinator() -> Coordinator { Coordinator(action) }

    func makeNSView(context: Context) -> NSButton {
        let button = NSButton(title: title, target: context.coordinator, action: #selector(Coordinator.submitAction))
        button.bezelStyle = .rounded
        button.hasDestructiveAction = destructive
        button.keyEquivalent = ""
        return button
    }

    func updateNSView(_ button: NSButton, context: Context) {
        context.coordinator.action = action
        button.isEnabled = enabled
        button.title = title
    }

    func sizeThatFits(_ proposal: ProposedViewSize, nsView: NSButton, context: Context) -> CGSize? {
        nsView.intrinsicContentSize
    }
}
