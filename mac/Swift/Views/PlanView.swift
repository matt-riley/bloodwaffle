import SwiftUI
import WaffleCore

struct PlanReviewButton: View {
    let store: WorkspaceStore
    let source: Snapshot

    var body: some View {
        if let action = source.actions.first(where: { $0.op == "approve-plan" }) {
            let approval = source.approving(action)
            Button("Review v\(action.version)") {
                if let approval { store.reviewPlan(approval) }
            }
            .buttonStyle(.borderedProminent)
            .disabled(approval?.matches(source) != true)
            .fixtureTarget("planReview")
        }
    }
}

struct PlanView: View {
    let store: WorkspaceStore
    let session: Snapshot
    @State private var failure: String?
    @State private var retry: UInt64 = 0
    @FocusState private var closeFocused: Bool

    var body: some View {
        VStack(spacing: 0) {
            HStack {
                Text("Plan · v\(session.planDocument?.version ?? 0)").font(.headline).monospacedDigit()
                    .accessibilityAddTraits(.isHeader)
                Spacer()
                Button("Close plan", systemImage: "xmark") { store.closePlan() }
                    .labelStyle(.iconOnly).buttonStyle(.borderless)
                    .help("Close plan").focused($closeFocused).fixtureTarget("closePlan")
            }.padding(.horizontal, 16).frame(height: 38)
            Divider()
            if let source = store.currentPlan, let document = source.current {
                PlanContent(store: store, source: source, document: document)
                    .id(document.version)
                Divider()
                HStack {
                    if let revise = session.actions.first(where: {
                        $0.op == "compose" && $0.subject == document.id && $0.version == document.version
                    }) {
                        Button("Revise") {
                            guard store.currentPlan?.current?.version == revise.version else { return }
                            store.composePlan(revise)
                            store.closePlan()
                            store.focusComposer += 1
                        }
                    }
                    Spacer()
                    PlanReviewButton(store: store, source: source)
                    Menu("Plan options", systemImage: "ellipsis.circle") {
                        Button("Open plan document") {
                            guard store.currentPlan?.selected == document.id else { return }
                            store.select(document.id)
                        }
                        if let exit = session.actions.first(where: { $0.op == "cancel-plan" }) {
                            Button(exit.label) { Task { await store.planAction(exit) } }
                        }
                    }.menuStyle(.borderlessButton).menuIndicator(.hidden).fixedSize()
                }
                .disabled(store.busy || store.offline != nil)
                .padding(12)
            } else if let failure {
                VStack {
                    Text(verbatim: failure).foregroundStyle(Reading.attention)
                    Button("Retry") { retry += 1 }.disabled(store.offline != nil)
                }.padding(16).frame(maxHeight: .infinity)
            } else {
                ProgressView("Reading plan…").frame(maxHeight: .infinity)
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .foregroundStyle(Reading.text).background(Reading.canvas)
        .onAppear { closeFocused = true }
        .onExitCommand { store.closePlan() }
        .task(id: [session.revision, retry]) {
            failure = nil
            do { try await store.readPlan() }
            catch is CancellationError {}
            catch { if !Task.isCancelled { failure = error.localizedDescription } }
        }
    }
}

private struct PlanContent: View {
    let store: WorkspaceStore
    let source: Snapshot
    let document: Place
    @Environment(\.conversationTextSize) private var size
    @State private var versions: [UInt64] = []
    @State private var earlier: UInt64?
    @State private var comparison: PlanComparison?
    @State private var showSource = false
    @State private var failure: String?

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            Text("Planning · Read-only tools").font(size.metadata).foregroundStyle(Reading.secondary)
            if source.status != "Planning · Read-only tools" {
                Text(verbatim: source.status).foregroundStyle(Reading.attention)
            }
            HStack {
                if !versions.isEmpty {
                    Picker("Compare with", selection: $earlier) {
                        Text("None").tag(nil as UInt64?)
                        ForEach(versions, id: \.self) { version in
                            Text("Earlier v\(version)").tag(version as UInt64?)
                        }
                    }
                    .fixedSize().fixtureTarget("planCompare")
                    .onChange(of: earlier) { showSource = false }
                }
                Spacer()
                Toggle("Source", isOn: $showSource).toggleStyle(.button).fixtureTarget("planSource")
            }
            .controlSize(.small)
            if let failure { Text(verbatim: failure).foregroundStyle(Reading.attention) }
            ScrollView {
                VStack(alignment: .leading, spacing: 12) {
                    if showSource {
                        Text(verbatim: source.text).readingCode().textSelection(.enabled)
                            .fixedSize(horizontal: false, vertical: true)
                    } else if let earlier {
                        if let comparison { changes(comparison, earlier: earlier) }
                        else { ProgressView("Comparing revisions…") }
                    } else {
                        MarkdownText(source: source.text)
                    }
                }.frame(maxWidth: .infinity, alignment: .leading).padding(.bottom, 12)
            }
            .id(showSource ? "source" : earlier.map(String.init) ?? "preview")
        }
        .padding(.horizontal, 16).padding(.top, 12)
        .task {
            guard document.version > 1 else { return }
            do {
                let history = try await store.api.history(id: document.id, version: document.version)
                guard !Task.isCancelled, history.text.utf8.elementsEqual(source.text.utf8) else { return }
                versions = history.earlierVersions(than: document.version)
            } catch {
                if !Task.isCancelled { failure = "Earlier revisions are unavailable." }
            }
        }
        .task(id: earlier) {
            comparison = nil
            guard let earlier else { return }
            do {
                let prior = try await store.api.history(id: document.id, version: earlier)
                guard !Task.isCancelled, prior.earlierVersions(than: document.version).contains(earlier) else {
                    throw CancellationError()
                }
                let current = source.text
                let result = await Task.detached {
                    PlanComparison(earlier: prior.text, current: current)
                }.value
                if !Task.isCancelled { comparison = result }
            } catch {
                guard !Task.isCancelled else { return }
                versions.removeAll { $0 == earlier }
                self.earlier = nil
                failure = "Earlier v\(earlier) is unavailable."
            }
        }
    }

    @ViewBuilder private func changes(_ comparison: PlanComparison, earlier: UInt64) -> some View {
        if comparison.removed.isEmpty && comparison.added.isEmpty {
            Text("Earlier v\(earlier) and current v\(document.version) have identical source.")
        } else {
            block("Earlier v\(earlier) · Removed (−)", comparison.removed, tint: Reading.removeBg)
            block("Current v\(document.version) · Added (+)", comparison.added, tint: Reading.addBg)
        }
    }

    private func block(_ title: String, _ text: String, tint: Color) -> some View {
        VStack(alignment: .leading, spacing: 4) {
            Text(title).font(size.label).accessibilityAddTraits(.isHeader)
            Text(verbatim: text.isEmpty ? "None" : text).readingCode().textSelection(.enabled)
                .fixedSize(horizontal: false, vertical: true)
                .padding(8).frame(maxWidth: .infinity, alignment: .leading).background(tint)
        }
    }
}
