import SwiftUI

struct Conversation: View {
    @Environment(\.conversationTextSize) private var textSize
    let store: WorkspaceStore
    let state: Snapshot
    let place: Place
    @State private var follow = true
    @State private var scrolling = false
    @State private var pinnedHit: UInt64?
    @State private var review: ProjectReview?
    private struct ProjectReview: Identifiable {
        let id: UInt64
        let folder: String
    }

    // A tall Markdown reply between short entries skews the lazy stack’s
    // initial height estimate on narrow screens. Measure a bounded opening
    // sequence together. Each subsequent row stays a direct scroll target.
    private let openingCount = 4

    private func entries(_ slice: ArraySlice<Entry>) -> some View {
        ForEach(slice) { entry in
            EntryView(store: store, state: state, entry: entry)
                .fixtureTarget(store.revealedEvent == entry.id ? "revealedEntry" : "transcriptEntry")
                .background(store.revealedEvent == entry.id ? Reading.subtle : .clear,
                            in: RoundedRectangle(cornerRadius: 8))
                .id(entry.id)
        }
    }

    var body: some View {
        if place.kind == "document" || place.kind == "widget" {
            DocumentView(store: store, state: state, place: place)
        } else {
            if state.events.isEmpty && !place.running {
                VStack(spacing: 10) {
                    WaffleMark(size: .identity)
                    Text(place.isSpace ? "Start a session" : "Start the conversation")
                        .font(.title2.bold())
                    Text(place.isSpace ? "Your first message creates a session in \(place.name)." : "Messages are visible to everyone in this session.")
                        .foregroundStyle(Reading.secondary).multilineTextAlignment(.center)
                }
                .padding(24).frame(maxWidth: .infinity, maxHeight: .infinity)
            } else {
                ScrollViewReader { proxy in
                    ScrollView {
                        VStack(alignment: .leading, spacing: 24) {
                            entries(state.events.prefix(openingCount))
                            LazyVStack(alignment: .leading, spacing: 24) {
                                entries(state.events.dropFirst(openingCount))
                                if place.running {
                                    VStack(alignment: .leading, spacing: 12) {
                                        if !state.live.tool.isEmpty {
                                            Text(state.live.tool).font(textSize.label).foregroundStyle(Reading.running)
                                        }
                                        if !state.live.partial.isEmpty {
                                            Text(verbatim: state.live.partial).readingProse().textSelection(.enabled)
                                        }
                                        if !state.live.progress.isEmpty {
                                            CodeSection(title: "Live output", text: state.live.progress)
                                        }
                                    }
                                }
                                if !place.running, state.canReview, state.lastRun != nil {
                                    Button("Review project changes", systemImage: "arrow.triangle.branch") {
                                        review = ProjectReview(id: place.id, folder: state.folder)
                                    }.disabled(store.offline != nil || store.gitBusy)
                                }
                                Color.clear.frame(height: 1).id("latest")
                            }
                        }.readingColumn().padding(.top, 24).padding(.bottom, 8)
                    }
                    .defaultScrollAnchor(.bottom, for: .initialOffset)
                    .onScrollGeometryChange(for: Bool.self) { g in
                        g.contentSize.height - g.visibleRect.maxY < 90
                    } action: { _, nearEnd in
                        // A large streamed chunk can grow the view by a full
                        // screen. Only a reader's scroll turns following off.
                        if scrolling || nearEnd { follow = nearEnd }
                    }
                    .onScrollPhaseChange { _, phase, context in
                        scrolling = phase != .idle && phase != .animating
                        if scrolling { pinnedHit = nil }
                        if scrolling || phase == .idle {
                            follow = context.geometry.contentSize.height - context.geometry.visibleRect.maxY < 90
                        }
                    }
                    .onScrollGeometryChange(for: CGSize.self) { $0.containerSize } action: { _, _ in
                        // Keep a search hit in view across pane and window changes
                        // only until the reader chooses another position.
                        if let pinnedHit, pinnedHit == store.revealedEvent, !scrolling {
                            proxy.scrollTo(pinnedHit, anchor: .center)
                        }
                    }
                    .task {
                        await Task.yield()
                        guard !Task.isCancelled, store.revealedEvent == nil, !scrolling, follow else { return }
                        proxy.scrollTo("latest", anchor: .bottom)
                    }
                    .task(id: store.revealedEvent) {
                        pinnedHit = nil
                        guard let event = store.revealedEvent, state.events.contains(where: { $0.id == event }) else { return }
                        follow = false
                        pinnedHit = event
                        await Task.yield()
                        guard !Task.isCancelled, store.revealedEvent == event, pinnedHit == event else { return }
                        proxy.scrollTo(event, anchor: .center)
                    }
                    .onChange(of: state.revision) {
                        if follow && !scrolling && store.revealedEvent == nil { proxy.scrollTo("latest", anchor: .bottom) }
                    }
                    .overlay(alignment: .bottomTrailing) {
                        if !follow || store.revealedEvent != nil {
                            Button { store.followLatest(); follow = true; proxy.scrollTo("latest", anchor: .bottom) } label: {
                                Label("Latest", systemImage: "arrow.down")
                            }.padding(12)
                        }
                    }
                }
                // Starting another turn removes the button, but an open
                // review and its commit draft must survive that change.
                .sheet(item: $review) { target in
                    ChangesView(store: store, id: target.id, folder: target.folder)
                }
            }
            if let decision = state.pendingDecision {
                ApprovalPrompt(store: store, state: state, decision: decision).id(decision.id)
            }
            if place.canWrite {
                Composer(store: store, state: state, place: place)
            } else {
                PlanControls(store: store, state: state)
                Label("Read only", systemImage: "lock").foregroundStyle(Reading.secondary).padding()
            }
        }
    }
}

private struct EntryView: View {
    @Environment(\.conversationTextSize) private var textSize
    let store: WorkspaceStore
    let state: Snapshot
    let entry: Entry
    @State private var confirmResend = false
    @State private var review: RunApproval?

    var body: some View {
        if entry.kind == "tool" || entry.kind == "tool-error" {
            ToolCallView(entry: entry)
        } else {
            VStack(alignment: .leading, spacing: 4) {
                HStack(alignment: .center, spacing: 8) {
                    if entry.author == 0 {
                        WaffleMark(size: .author).accessibilityHidden(true)
                    } else {
                        Text(String(entry.name.prefix(1)).uppercased()).font(textSize.label)
                            .frame(width: 20, height: 20).background(Reading.subtle, in: Circle())
                    }
                    Text(entry.name).font(textSize.label)
                    if entry.kind != "assistant" && entry.kind != "message" {
                        Text(entry.kind == "follow_up" ? "Follow-up" :
                            entry.kind.replacingOccurrences(of: "_", with: " ").capitalized)
                            .font(textSize.metadata).foregroundStyle(Reading.secondary)
                    }
                    if let delivery = entry.deliveryTitle {
                        Text(delivery).font(textSize.metadata.bold())
                            .foregroundStyle(entry.delivery == "unsent" || entry.delivery == "unconfirmed"
                                             ? Reading.attention : Reading.secondary)
                    }
                    Spacer()
                    Text(entry.date, style: .time).font(textSize.metadata).foregroundStyle(Reading.muted)
                        .help(entry.date.formatted())
                }
                if entry.kind == "assistant" {
                    MarkdownText(source: entry.text)
                } else {
                    Text(verbatim: entry.text).readingProse().textSelection(.enabled)
                        .foregroundStyle(entry.kind == "error" ? Reading.danger : Reading.text)
                }
                if entry.kind == "request" && state.canReview {
                    HStack {
                        Button("Decline", role: .destructive) {
                            Task { await store.declineRequest(in: state.selected, event: entry.id) }
                        }
                        Button("Run request") { review = state.approving(entry.id) }
                            .disabled(state.approval == nil || state.models.isEmpty)
                    }
                    .disabled(store.busy || store.offline != nil)
                }
                if entry.delivery != nil && store.canResend(entry) {
                    Button("Edit and resend") {
                        if entry.delivery == "unconfirmed" { confirmResend = true }
                        else { store.editForResend(entry) }
                    }
                    .controlSize(.small)
                    .alert("Delivery unconfirmed", isPresented: $confirmResend) {
                        Button("Cancel", role: .cancel) {}
                        Button("Edit as new prompt") { store.editForResend(entry) }
                    } message: {
                        Text("The model may have received this message. Sending it again could duplicate work. Review the text before sending.")
                    }
                }
                if ["prompt", "steer", "follow_up"].contains(entry.kind) && !entry.detail.isEmpty {
                    Text(entry.detail).font(textSize.metadata).foregroundStyle(Reading.secondary)
                }
            }
            .sheet(item: $review) { item in RunApprovalSheet(store: store, review: item) }
            .contextMenu {
                Button("Copy message") {
                    NSPasteboard.general.clearContents()
                    NSPasteboard.general.setString(entry.text, forType: .string)
                }
            }
        }
    }
}
