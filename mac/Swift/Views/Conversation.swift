import SwiftUI
import WaffleCore

private struct TranscriptFrames: PreferenceKey {
    static let defaultValue: [UInt64: CGRect] = [:]
    static func reduce(value: inout [UInt64: CGRect], nextValue: () -> [UInt64: CGRect]) {
        value.merge(nextValue()) { _, new in new }
    }
}

struct Conversation: View {
    @Environment(\.conversationTextSize) private var textSize
    let store: WorkspaceStore
    let state: Snapshot
    let place: Place
    @State private var follow = true
    @State private var scrolling = false
    @State private var pinnedHit: UInt64?
    @State private var expandedTools = Set<UInt64>()
    @State private var expandedGroups: [UInt64: Bool] = [:]
    @State private var foldedPrompts = Set<UInt64>()
    @State private var promptHit: UInt64?
    @State private var deliveryJump: UInt64?
    @FocusState private var deliveryFocus: UInt64?
    @State private var position = ScrollPosition()
    @State private var frames: [UInt64: CGRect] = [:]
    @State private var viewport = CGRect.zero
    @State private var anchor: ReadingAnchor?
    private struct ReadingAnchor {
        let id: UInt64
        let offset: CGFloat
    }

    // A tall Markdown reply between short entries skews the lazy stack’s
    // initial height estimate on narrow screens. Measure a bounded opening
    // sequence together. Each subsequent row stays a direct scroll target.
    private let openingCount = 4

    private func bounds(for id: UInt64) -> some View {
        GeometryReader { geometry in
            Color.clear.preference(key: TranscriptFrames.self, value: [id: geometry.frame(in: .named("transcript"))])
        }
    }

    private func entries(_ slice: ArraySlice<TranscriptRow>) -> some View {
        ForEach(slice) { row in
            let visible = row.entries.count == 1 || groupExpansion(row).wrappedValue
            VStack(alignment: .leading, spacing: 8) {
                if let summary = row.summary {
                    ToolDisclosure(title: summary, expanded: groupExpansion(row))
                        .fixtureTarget("toolGroup")
                        .background { if !visible { bounds(for: row.id) } }
                }
                if visible {
                    ForEach(row.entries) { entry in
                        let hit = store.revealedEvent == entry.id
                        Group {
                            if entry.isTool {
                                ToolCallView(entry: entry, expanded: toolExpansion(entry.id))
                            } else {
                                EntryView(store: store, state: state, entry: entry,
                                          folded: foldedPrompts.contains(entry.id)) {
                                    pauseFollowing()
                                    if foldedPrompts.contains(entry.id) { foldedPrompts.remove(entry.id) }
                                    else { foldedPrompts.insert(entry.id) }
                                }
                            }
                        }
                        .accessibilityElement(children: .contain)
                        .focusable(promptHit == entry.id)
                        .focused($deliveryFocus, equals: entry.id)
                        .fixtureTarget(hit ? "revealedEntry" : "transcriptEntry")
                        .fixtureTarget("event-\(entry.id)")
                        .background(hit ? Reading.subtle : .clear, in: RoundedRectangle(cornerRadius: 8))
                        .background { bounds(for: entry.id) }
                    }
                }
            }
            .id(row.id)
        }
    }

    private func groupExpansion(_ row: TranscriptRow) -> Binding<Bool> {
        Binding {
            // A second success can arrive while the first is being inspected.
            return expandedGroups[row.id] ?? expandedTools.contains(row.id)
        } set: { open in
            pauseFollowing()
            expandedGroups[row.id] = open
        }
    }

    private func toolExpansion(_ id: UInt64) -> Binding<Bool> {
        Binding { expandedTools.contains(id) } set: { open in
            pauseFollowing()
            if open { expandedTools.insert(id) }
            else { expandedTools.remove(id) }
        }
    }

    private func pauseFollowing() {
        follow = false
        pinnedHit = nil
        promptHit = nil
        captureAnchor()
    }

    private func captureAnchor() {
        guard !follow, let visible = frames.lazy.filter({ $0.value.intersects(viewport) })
            .min(by: { $0.key < $1.key }) else {
            anchor = nil
            return
        }
        anchor = ReadingAnchor(id: visible.key, offset: viewport.minY - visible.value.minY)
    }

    private func restoreAnchor(_ proxy: ScrollViewProxy) {
        guard !follow, !scrolling, pinnedHit == nil, promptHit == nil, let anchor else { return }
        guard let frame = frames[anchor.id] else {
            if state.events.contains(where: { $0.id == anchor.id }) {
                proxy.scrollTo(anchor.id, anchor: .top)
            } else {
                captureAnchor()
            }
            return
        }
        let y = max(0, frame.minY + min(anchor.offset, frame.height - 1))
        if abs(viewport.minY - y) > 0.5 {
            position.scrollTo(y: y)
        }
    }

    @ViewBuilder private func readingControls(_ proxy: ScrollViewProxy) -> some View {
        let prompts = state.events.filter(\.isPrompt)
        let current = promptHit ?? pinnedHit ?? anchor?.id
        let previous = prompts.last { $0.id < (current ?? UInt64.max) }
        let next = prompts.first { $0.id > (current ?? UInt64.max) }
        if place.running || !follow || store.revealedEvent != nil || !prompts.isEmpty {
            HStack(spacing: 8) {
                if !prompts.isEmpty {
                    promptButton("Previous prompt", symbol: "chevron.up", entry: previous, proxy: proxy)
                        .fixtureTarget("previousPrompt")
                    promptButton("Next prompt", symbol: "chevron.down", entry: next, proxy: proxy)
                        .fixtureTarget("nextPrompt")
                }
                Spacer(minLength: 0)
                if place.running {
                    LiveStep(state: state, visible: store.activity.visible && store.offline == nil)
                        .id(state.live.turn)
                }
                if !follow || store.revealedEvent != nil {
                    Button("Latest", systemImage: "arrow.down") {
                        store.followLatest()
                        promptHit = nil
                        pinnedHit = nil
                        anchor = nil
                        follow = true
                        proxy.scrollTo("latest", anchor: .bottom)
                    }.fixtureTarget("latest")
                }
            }
            .controlSize(.small).padding(.horizontal, 12).padding(.vertical, 4)
        }
    }

    private func promptButton(_ title: String, symbol: String, entry: Entry?, proxy: ScrollViewProxy) -> some View {
        Button(title, systemImage: symbol) {
            guard let entry else { return }
            store.followLatest()
            pauseFollowing()
            anchor = nil
            promptHit = entry.id
            proxy.scrollTo(entry.id, anchor: .center)
        }
        .labelStyle(.iconOnly).accessibilityLabel(title).help(title).disabled(entry == nil)
    }

    var body: some View {
        if place.kind == "document" || place.kind == "widget" {
            DocumentView(store: store, state: state, place: place)
        } else {
            if let start = state.conversationStart {
                ConversationWelcome(store: store, start: start)
            } else {
                let rows = TranscriptRow.rows(state.events)
                ScrollViewReader { proxy in
                    ScrollView {
                        VStack(alignment: .leading, spacing: 24) {
                            entries(rows.prefix(openingCount))
                            LazyVStack(alignment: .leading, spacing: 24) {
                                entries(rows.dropFirst(openingCount))
                                if place.running && (!state.live.partial.isEmpty || !state.live.progress.isEmpty || !(state.live.advisory ?? "").isEmpty) {
                                    VStack(alignment: .leading, spacing: 12) {
                                        if let advisory = state.live.advisory, !advisory.isEmpty {
                                            Text(verbatim: advisory)
                                                .font(textSize.metadata)
                                                .foregroundStyle(Reading.secondary)
                                                .fixtureTarget("liveAdvisory")
                                        }
                                        if !state.live.partial.isEmpty {
                                            MarkdownText(source: state.live.partial, streaming: true)
                                        }
                                        if !state.live.progress.isEmpty {
                                            CodeSection(title: "Live output", text: state.live.progress)
                                        }
                                    }
                                    .id(state.live.turn)
                                    .accessibilityElement(children: .contain)
                                    .accessibilityLabel("Agent response")
                                    .fixtureTarget("liveResponse")
                                }
                                let result = state.turnReview
                                if let result {
                                    TurnReviewView(result: result, onDisclosure: pauseFollowing)
                                        .id("review-\(result.id)")
                                }
                                if state.reviewRun != nil {
                                    if result == nil {
                                        Text("Turn linkage unknown").font(textSize.metadata)
                                            .foregroundStyle(Reading.secondary)
                                            .accessibilityElement(children: .contain).accessibilityLabel("Turn evidence")
                                    }
                                    Button("Review project changes", systemImage: "arrow.triangle.branch") {
                                        guard store.selection == place.id, store.detail?.folder.pathBytes == state.folder.pathBytes else { return }
                                        store.openChanges()
                                    }.disabled(store.offline != nil || store.gitBusy)
                                }
                                Color.clear.frame(height: 1).id("latest")
                            }
                        }.readingColumn().padding(.top, 24).padding(.bottom, 8)
                            .coordinateSpace(name: "transcript")
                    }
                    .defaultScrollAnchor(.bottom, for: .initialOffset)
                    .scrollPosition($position)
                    .onPreferenceChange(TranscriptFrames.self) { next in
                        frames = next
                        if scrolling { captureAnchor() }
                        else { restoreAnchor(proxy) }
                    }
                    .onScrollGeometryChange(for: CGRect.self) { $0.visibleRect } action: { _, rect in
                        viewport = rect
                        if scrolling { captureAnchor() }
                        // SwiftUI can apply a new bottom offset after the row
                        // frames arrive, especially when a disclosure was short
                        // enough to fit before opening. Reconcile both orders.
                        else { restoreAnchor(proxy) }
                    }
                    .onScrollPhaseChange { previous, phase, context in
                        scrolling = phase != .idle && phase != .animating
                        if scrolling || phase == .idle && previous != .animating {
                            pinnedHit = nil
                            promptHit = nil
                            follow = context.geometry.contentSize.height - context.geometry.visibleRect.maxY < 12
                            viewport = context.geometry.visibleRect
                            captureAnchor()
                        }
                    }
                    .task(id: viewport.size) {
                        // The dock and the transcript can resize in the same
                        // pass. Let the lazy stack adopt the new line lengths
                        // before resolving an offscreen row by its identifier.
                        await Task.yield()
                        guard !Task.isCancelled, !viewport.isEmpty else { return }
                        // Keep a search hit in view across pane and window changes
                        // only until the reader chooses another position.
                        if let pinnedHit, pinnedHit == store.revealedEvent, !scrolling {
                            proxy.scrollTo(pinnedHit, anchor: .center)
                        } else if let promptHit, !scrolling {
                            proxy.scrollTo(promptHit, anchor: .center)
                        } else if follow && !scrolling {
                            proxy.scrollTo("latest", anchor: .bottom)
                        } else {
                            restoreAnchor(proxy)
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
                        anchor = nil
                        promptHit = nil
                        pinnedHit = event
                        if let row = rows.first(where: { $0.entries.contains(where: { $0.id == event }) }),
                           row.entries.count > 1 {
                            expandedGroups[row.id] = true
                        }
                        await Task.yield()
                        guard !Task.isCancelled, store.revealedEvent == event, pinnedHit == event else { return }
                        proxy.scrollTo(event, anchor: .center)
                    }
                    .task(id: deliveryJump) {
                        guard let id = deliveryJump else { return }
                        defer { if deliveryJump == id { deliveryJump = nil } }
                        await Task.yield()
                        guard !Task.isCancelled, store.detail?.selected == place.id,
                              store.detail?.events.contains(where: { $0.id == id && $0.deliveryItem != nil }) == true
                        else { return }
                        store.followLatest()
                        pauseFollowing()
                        anchor = nil
                        promptHit = id
                        foldedPrompts.remove(id)
                        proxy.scrollTo(id, anchor: .center)
                        await Task.yield()
                        guard !Task.isCancelled, promptHit == id else { return }
                        deliveryFocus = id
                    }
                    .onChange(of: state.events.first?.id) {
                        let ids = Set(state.events.map(\.id))
                        expandedTools.formIntersection(ids)
                        expandedGroups = expandedGroups.filter { ids.contains($0.key) }
                        foldedPrompts.formIntersection(ids)
                        if let promptHit, !ids.contains(promptHit) { self.promptHit = nil }
                    }
                    .onChange(of: state.revision) {
                        if follow && !scrolling { proxy.scrollTo("latest", anchor: .bottom) }
                    }
                    readingControls(proxy)
                }
            }
            RepeatChecks(store: store, state: state)
            if let decision = state.pendingDecision {
                ApprovalPrompt(store: store, state: state).id(decision.id)
            } else if let request = state.pendingRequest {
                HStack(spacing: 8) {
                    let action = request.text.split(whereSeparator: \.isWhitespace).first == "/plan" ? "a plan" : "a run"
                    Label(request.name + " requested " + action, systemImage: "bubble.left")
                        .font(.headline).lineLimit(1).accessibilityAddTraits(.isHeader)
                    Spacer(minLength: 0)
                    RequestReviewButton(store: store, state: state, request: request)
                }
                .padding(.horizontal, 12).padding(.vertical, 8)
                .foregroundStyle(Reading.attention)
                .background(Reading.attentionBg, in: RoundedRectangle(cornerRadius: 10))
                .readingColumn(inset: 12)
            }
            if place.canWrite {
                if place.kind == "session" {
                    DeliverySummary(store: store, items: state.events.compactMap(\.deliveryItem)) { id in
                        deliveryJump = id
                    }.id(DeliveryScope(role: place.role, work: state.work))
                }
                Composer(store: store, state: state, place: place)
            } else {
                PlanControls(store: store, state: state)
                Label("Read only", systemImage: "lock").foregroundStyle(Reading.secondary).padding()
            }
        }
    }
}

private struct ConversationWelcome: View {
    let store: WorkspaceStore
    let start: Snapshot.ConversationStart
    @Environment(\.conversationTextSize) private var textSize

    private var showScene: Bool {
        guard let state = store.detail, let place = state.current else { return false }
        return place.isSpace && place.canWrite && start.recent.isEmpty && store.offline == nil &&
            store.failedRoute == nil && state.storageWarning == nil && state.providerProblem == nil &&
            !state.loading && state.pendingDecision == nil && state.pendingRequest == nil &&
            store.draft?.text.isEmpty != false && store.draft?.attachments.isEmpty != false && textSize == .standard
    }

    var body: some View {
        ViewThatFits(in: .vertical) {
            if showScene {
                VStack(spacing: 0) {
                    QuietScene(.computer)
                    guidance
                }
            }
            ScrollView { guidance }.defaultScrollAnchor(.center, for: .alignment)
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
    }

    private var guidance: some View {
        VStack(spacing: 8) {
            Text(verbatim: start.title).font(.system(size: 24, weight: .bold)).accessibilityAddTraits(.isHeader)
            Text(verbatim: start.identity).foregroundStyle(Reading.secondary)
            Text(verbatim: start.guidance).readingProse()
            if !start.recent.isEmpty {
                Menu("Recent sessions", systemImage: "clock") {
                    ForEach(start.recent) { session in
                        Button(session.name) { store.select(session.id) }
                    }
                }.fixedSize().disabled(!store.canNavigate).padding(.top, 4)
            }
        }
        .multilineTextAlignment(.center)
        .frame(maxWidth: 480).frame(maxWidth: .infinity).padding(.horizontal, 16).padding(.bottom, 16)
    }
}

private struct EntryView: View {
    @Environment(\.conversationTextSize) private var textSize
    let store: WorkspaceStore
    let state: Snapshot
    let entry: Entry
    let folded: Bool
    let toggleFold: () -> Void
    @State private var confirmResend = false
    @State private var copy = CopyFeedback()

    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            HStack(alignment: .center, spacing: 8) {
                if entry.author == 0 {
                    WaffleMark(size: .author).accessibilityHidden(true)
                } else {
                    Text(String(entry.name.prefix(1)).uppercased()).font(textSize.label)
                        .frame(width: 20, height: 20).background(Reading.subtle, in: Circle())
                        .accessibilityHidden(true)
                }
                Text(verbatim: entry.name).font(textSize.label).lineLimit(1).help(entry.name)
                if let role = entry.transcriptRole {
                    Text(verbatim: role).font(textSize.metadata).foregroundStyle(Reading.secondary)
                }
                if let delivery = entry.deliveryTitle {
                    Text(delivery).font(textSize.metadata.bold())
                        .foregroundStyle(entry.delivery == "unsent" || entry.delivery == "unconfirmed"
                                         ? Reading.attention : Reading.secondary)
                }
                Spacer()
                Text(entry.date, style: .time).font(textSize.metadata).foregroundStyle(Reading.muted)
                    .help(entry.date.formatted())
            }.accessibilityElement(children: .combine)
            if entry.kind == "assistant" {
                MarkdownText(source: entry.text, streaming: entry.text.hasPrefix("[Interrupted response]"),
                             evidence: { place in Task { await store.openEvidence(place) } })
            } else {
                Text(verbatim: entry.text).readingProse().textSelection(.enabled)
                    .lineLimit(folded ? 3 : nil)
                    .foregroundStyle(entry.kind == "error" ? Reading.danger : Reading.text)
            }
            if entry.canFold {
                Button(folded ? "Show prompt" : "Fold prompt", action: toggleFold)
                    .controlSize(.small).fixtureTarget("foldPrompt")
            }
            if state.showsRequestInTranscript(entry) {
                RequestReviewButton(store: store, state: state, request: entry)
            }
            if let warning = entry.deliveryWarning {
                Text(warning).font(textSize.metadata).foregroundStyle(Reading.attention)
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
            if (entry.isPrompt || entry.kind == "jev") && !entry.detail.isEmpty {
                Text(verbatim: (entry.kind == "jev" ? "Advisory · " : "") + entry.detail)
                    .font(textSize.metadata).foregroundStyle(Reading.secondary)
            }
        }
        .contextMenu {
            Button("Copy message") { copy.write(entry.text) }
        }
        .modifier(CopyNotice(feedback: $copy))
        .onChange(of: entry.text) { copy = CopyFeedback() }
    }
}
