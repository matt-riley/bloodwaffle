import SwiftUI
import WaffleCore

struct Composer: View {
    @Environment(\.conversationTextSize) private var textSize
    let store: WorkspaceStore
    let state: Snapshot
    let place: Place
    @State private var focus = PromptFocus()
    @State private var suggestions = PromptSuggestions()
    @State private var attachmentError: String?
    @State private var reading = false
    @State private var discard = false
    @State private var review: PendingSend?

    private func binding<T>(_ key: WritableKeyPath<Draft, T>) -> Binding<T> {
        Binding(get: { (store.draft ?? Draft(state))[keyPath: key] }, set: { value in
            guard store.selection == place.id else { return }
            store.draft?[keyPath: key] = value
        })
    }

    var body: some View {
        let draft = store.draft ?? Draft(state)
        let agent = draft.audience.isAgent
        let available = state.work && !state.models.isEmpty
        let problem = draft.deliveryProblem(in: state)
        let plan = agent ? draft.plan : nil
        let sendTitle = store.retryingSend ? "Review message" : plan?.label ?? draft.audience.rawValue
        let blocked = !store.retryingSend && (draft.text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty ||
            problem != nil || agent && reading)
        let send = {
            guard !blocked, !suggestions.choosing, focus.view?.hasMarkedText() != true else { return }
            if let pending = store.pendingSend { review = pending; return }
            Task {
                guard store.selection == place.id, let current = store.draft, current == draft,
                      current.text.utf8.elementsEqual(draft.text.utf8) else { return }
                await store.send(displayed: state)
                focus.request()
            }
        }
        VStack(alignment: .leading, spacing: 12) {
            PlanControls(store: store, state: state)
            if state.canReview, let access = state.jev, draft.audience == .agent, plan == nil, !place.running,
               draft.attachments.isEmpty, !draft.text.trimmingCharacters(in: .whitespacesAndNewlines).hasPrefix("/"),
               let categories = access.categories, !categories.isEmpty {
                VStack(alignment: .leading, spacing: 4) {
                    Text("Automatic Jev · " + access.labels(categories))
                    Toggle("Skip automatic Jev for this turn", isOn: binding(\.jevOptOut))
                }.font(.callout).disabled(store.busy || store.retryingSend)
            }
            if place.kind == "session", state.jev?.direct == true, draft.audience == .agent, plan == nil {
                AskJev(store: store, session: place.id).id(place.id).disabled(place.running)
            }
            if store.canStartPrompt {
                ViewThatFits(in: .horizontal) {
                    HStack {
                        ForEach(PromptStarter.allCases, id: \.self) { starter in
                            Button(starter.rawValue) { store.insertStarter(starter) }
                        }
                    }
                    Menu("Prompt starters") {
                        ForEach(PromptStarter.allCases, id: \.self) { starter in
                            Button(starter.rawValue) { store.insertStarter(starter) }
                        }
                    }
                }.controlSize(.small)
            }
            if let attachmentError {
                HStack {
                    Label(attachmentError, systemImage: "exclamationmark.triangle")
                        .foregroundStyle(Reading.attention).lineLimit(3).help(attachmentError)
                    Spacer()
                    Button("Dismiss") { self.attachmentError = nil }
                }
            }
            if !draft.attachments.isEmpty { attachments(draft) }
            if let query, suggestions.query == query {
                if suggestions.items.isEmpty || suggestions.guessing {
                    Text(suggestions.guessing ? "No matching suggestions. Did you mean?" : "No matching suggestions")
                        .font(textSize.metadata).foregroundStyle(Reading.secondary)
                }
                if !suggestions.items.isEmpty { choices }
                if suggestions.capped {
                    Text("First 100 project entries. Others may not be listed.")
                        .font(textSize.metadata).foregroundStyle(Reading.secondary)
                }
            }
            if store.messages?.enabled == true && !draft.text.isEmpty && ConversationCopy(draft) == nil {
                Label("This draft stays in memory because it contains a sign-in link or exceeds 64 KiB.",
                      systemImage: "lock").font(.body).foregroundStyle(Reading.secondary)
            }
            if let pending = store.pendingSend, !store.busy {
                HStack {
                    Label("Delivery unconfirmed in \(place.name). Original held in this window only.",
                          systemImage: "exclamationmark.triangle").font(.body).foregroundStyle(Reading.attention)
                    Spacer()
                    Button("Review message") { review = pending }
                }
                .onAppear { AccessibilityNotification.Announcement("Delivery unconfirmed. Review message.").post() }
            }
            if !available && state.work && !agent && state.providerProblem == nil {
                HStack {
                    Text(state.loading ? "Loading models…" : state.modelError.isEmpty ?
                         "No model connected. You can still message your team." : state.modelError)
                        .font(.body).foregroundStyle(Reading.secondary)
                    Spacer()
                    if state.who == 1 {
                        Button("Set up provider…") { store.openSettings(.add) }.fixedSize()
                    }
                }
            }
            if !store.retryingSend, let problem {
                HStack {
                    Label(problem, systemImage: "exclamationmark.triangle").fixedSize(horizontal: false, vertical: true)
                    if agent && draft.needsAttachmentReview && !place.running {
                        Button("Reviewed") { store.draft?.needsAttachmentReview = false }
                    } else if agent && !available && state.work && state.who == 1 {
                        Button("Set up provider…") { store.openSettings(.add) }.fixedSize()
                    }
                }.font(.body)
            }
            VStack(spacing: 8) {
                ZStack(alignment: .topLeading) {
                    if draft.text.isEmpty {
                        Text(plan != nil ? "What should the agent plan?" : draft.audience.placeholder)
                            .foregroundStyle(Reading.muted).readingProse().padding(.top, 5).allowsHitTesting(false)
                    }
                    PromptEditor(text: binding(\.text), focus: focus, files: importFiles, command: key,
                                 send: send, label: sendTitle + " message", drop: highlightDrop)
                }
                HStack(spacing: 8) {
                    if state.canReview && !place.running {
                        Menu {
                            Button("Attach from This Mac…") { chooseFiles() }
                            Menu("Attach Document") {
                                ForEach(state.rows.filter { $0.active && $0.kind == "document" }) { page in
                                    Button(state.path(to: page)) {
                                        guard store.selection == place.id, store.detail?.folder.pathBytes == state.folder.pathBytes,
                                              store.detail?.place(page.id)?.version == page.version else {
                                            attachmentError = "The document changed. Choose it again."
                                            return
                                        }
                                        do { try store.attachDocument(page.id); focus.request() }
                                        catch { attachmentError = error.localizedDescription }
                                    }
                                }
                            }
                        } label: { Image(systemName: "paperclip") }
                        .menuStyle(.borderlessButton).menuIndicator(.hidden).fixedSize()
                        .accessibilityLabel("Attach to prompt").help("Attach to prompt").disabled(reading)
                    }
                    deliveryMenu(draft).layoutPriority(1)
                    if agent && !place.running {
                        ModelMenu(store: store, state: state, model: binding(\.model), thinking: binding(\.thinking))
                    }
                    Spacer(minLength: 0)
                    if !place.running {
                        Text("⌘Return").font(textSize.metadata).foregroundStyle(Reading.secondary)
                    }
                    if draft.hasContent {
                        Button { discard = true } label: { Image(systemName: "trash") }
                            .buttonStyle(.borderless).help("Discard draft").accessibilityLabel("Discard draft")
                            .alert("Discard this unsent draft?", isPresented: $discard) {
                                Button("Cancel", role: .cancel) {}
                                Button("Discard", role: .destructive) {
                                    if store.selection == place.id { store.discardComposer() }
                                }
                            }
                    }
                    if state.work && place.running {
                        Button("Stop", systemImage: "stop.fill", role: .destructive) {
                            Task { await store.stop(displayed: state) }
                        }.help("Stop agent")
                    }
                    Button(action: send) {
                        Image(systemName: "arrow.up").fontWeight(.bold).foregroundStyle(Reading.onBrand)
                    }
                        .buttonStyle(.borderedProminent).buttonBorderShape(.circle).tint(Reading.brand)
                        .accessibilityLabel(sendTitle).help("\(sendTitle) (⌘Return)")
                        .disabled(blocked || suggestions.choosing)
                }
            }
            .padding(12)
            .background(Reading.surface, in: RoundedRectangle(cornerRadius: 14))
            .overlay(RoundedRectangle(cornerRadius: 14).stroke(
                focus.focused || focus.droppingFiles ? Color.accentColor : Reading.control,
                lineWidth: focus.droppingFiles ? 2 : 1))
            .overlay(alignment: .top) {
                if focus.droppingFiles {
                    Label("Drop to attach to the agent prompt", systemImage: "paperclip")
                        .padding(8).background(Reading.subtle, in: RoundedRectangle(cornerRadius: 6))
                        .allowsHitTesting(false)
                }
            }
            if draft.audience == .review {
                Text(verbatim: Audience.reviewNotice(state.effectiveModel(draft.model)))
                    .font(textSize.metadata).foregroundStyle(Reading.secondary).fixedSize(horizontal: false, vertical: true)
            }
            if agent && !place.running && state.effectiveModel(draft.model) != state.effectiveModel(state.model) {
                Label(ModelMenu.warning, systemImage: "person.2").font(textSize.metadata).foregroundStyle(Reading.secondary)
                    .fixedSize(horizontal: false, vertical: true)
            } else if draft.inspects && !draft.audience.isInspect || draft.audience == .inspect {
                Text(draft.audience == .request ? Audience.requestInspect.hint :
                    "Inspect · Read-only tools (writes, edits and Bash disabled)").font(textSize.metadata).foregroundStyle(Reading.secondary)
            } else if !agent {
                Text(draft.audience.hint).font(textSize.metadata).foregroundStyle(Reading.secondary)
            }
        }
        .task(id: query) { await suggestions.update(query, store: store) }
        .onChange(of: store.focusComposer) { focus.request(after: store.draft?.text) }
        .onDisappear { suggestions.cancel() }
        .disabled(store.busy || store.offline != nil)
        .onChange(of: store.pendingSend?.id) { _, id in if review?.id != id { review = nil } }
        .sheet(item: $review) { pending in
            if store.pendingSend?.id == pending.id {
                VStack(alignment: .leading, spacing: 14) {
                    Text("Review message").font(.title2.bold())
                    Text(verbatim: pending.audience + " · " + place.name).font(.headline)
                    Text("Check the conversation first. Retrying uses the original message and request ID.")
                    ScrollView {
                        Text(verbatim: pending.text).textSelection(.enabled).frame(maxWidth: .infinity, alignment: .leading)
                        ForEach(pending.files.indices, id: \.self) { i in
                            Label(pending.files[i], systemImage: "paperclip")
                        }
                    }.frame(maxHeight: 180)
                    DisclosureGroup("Technical details") { Text(verbatim: pending.detail) }
                    HStack {
                        Button("Dismiss warning") { store.dismissDelivery(pending.id); review = nil }
                        Spacer()
                        Button("Cancel") { review = nil }.keyboardShortcut(.cancelAction)
                        Button("Retry original send") {
                            review = nil
                            Task { await store.send(displayed: state, retryID: pending.id); focus.request() }
                        }.disabled(store.offline != nil || store.busy)
                    }
                }.padding(20).frame(width: 490)
            }
        }
        .readingColumn(inset: 12).padding(.vertical, 12)
    }

    private func deliveryMenu(_ draft: Draft) -> some View {
        let label = draft.plan.map { $0.label + " · Read-only" } ?? (draft.needsPlanReview ? "Review plan" : draft.audience.rawValue)
        return Menu {
            if state.canReview && place.running && state.live.turn?.isEmpty == false {
                mode(.steer, draft)
                if state.supportsInspect { mode(.steerInspect, draft) }
                mode(.followUp, draft)
                Divider()
            }
            if state.canReview {
                mode(.agent, draft)
                if state.supportsInspect { mode(.inspect, draft) }
                if state.supportsReview { mode(.review, draft) }
                if let plan = state.actions.first(where: { $0.op == "compose" }) {
                    Button {
                        guard store.selection == place.id else { return }
                        store.composePlan(plan)
                        focus.request()
                    } label: {
                        Label(plan.label + " · Read-only tools", systemImage: draft.plan == plan ? "checkmark" : "list.bullet.clipboard")
                    }.disabled(state.models.isEmpty)
                }
            }
            if state.canRequest {
                mode(.request, draft)
                if state.supportsInspect { mode(.requestInspect, draft) }
                mode(.requestPlan, draft)
            }
            mode(.team, draft)
        } label: {
            Text(label)
        }
        .fixedSize().accessibilityLabel("Audience · " + label).accessibilityHint(draft.audience.hint)
    }

    private func mode(_ audience: Audience, _ draft: Draft) -> some View {
        Button {
            guard store.selection == place.id, store.detail?.live.turn == state.live.turn else { return }
            store.chooseMode(audience)
        } label: {
            if draft.audience == audience && draft.plan == nil && !draft.needsPlanReview &&
                (!audience.duringTurn || draft.targetTurn == state.live.turn) {
                Label(audience.rawValue, systemImage: "checkmark")
            } else { Text(audience.rawValue) }
        }.help(audience.hint)
    }

    private var query: PromptQuery? {
        guard focus.focused && !focus.composing else { return nil }
        return PromptQuery(store, cursor: focus.cursor)
    }

    private func chooseFiles() {
        guard !reading, store.selection == place.id else { return }
        let picker = NSOpenPanel()
        picker.prompt = "Attach"
        picker.canChooseDirectories = false
        picker.allowsMultipleSelection = true
        picker.resolvesAliases = false
        picker.message = "Send a copy to the model with the next prompt. No project files will be created."
        Task {
            do {
                let files = try await store.chooseFiles(picker) { $0.canReview && $0.current?.running == false }
                guard !files.isEmpty else { return }
                add(files, to: try store.attachmentTarget())
            } catch { attachmentError = error.localizedDescription }
        }
    }

    private func highlightDrop(_ active: Bool) {
        focus.droppingFiles = active
        focus.dropTarget = active && store.selection == place.id ? try? store.attachmentTarget() : nil
    }

    private func importFiles(_ files: [URL]) {
        if focus.droppingFiles && focus.dropTarget == nil {
            attachmentError = "Choose an idle, writable conversation to attach files."
            return
        }
        add(files, to: focus.dropTarget)
    }

    private func add(_ files: [URL], to reviewed: AttachmentTarget?) {
        guard store.selection == place.id else { return }
        do {
            let target = try store.attachmentTarget()
            guard reviewed == nil || reviewed == target else {
                throw ClientError.rejected("The attachment destination changed. Choose the files again.")
            }
            guard !reading else { throw ClientError.rejected("Wait for the current import to finish.") }
            guard files.count <= 8 - (store.draft?.attachments.count ?? 0) else {
                throw ClientError.rejected("Attach up to eight items.")
            }
            reading = true
            attachmentError = nil
            Task {
                defer { reading = false }
                var failures = [String]()
                for file in files {
                    do { try await store.attachLocal(file, to: target) }
                    catch is CancellationError { break }
                    catch { failures.append("\(file.lastPathComponent) · \(error.localizedDescription)") }
                }
                if !failures.isEmpty { attachmentError = failures.joined(separator: "\n") }
                if store.selection == place.id, store.window?.isKeyWindow == true { focus.request() }
            }
        } catch { attachmentError = error.localizedDescription }
    }

    private func attachments(_ draft: Draft) -> some View {
        VStack(alignment: .leading, spacing: 5) {
            ScrollView(.horizontal) {
                HStack {
                    ForEach(draft.attachments) { item in
                        HStack(spacing: 5) {
                            if item.pending { ProgressView().controlSize(.small) }
                            Text(verbatim: item.name).lineLimit(1).truncationMode(.middle).frame(maxWidth: 170)
                            if case .document(_, let revision) = item.source {
                                Text("v\(revision)").monospacedDigit()
                            }
                            if let size = item.sizeLabel() {
                                Text(verbatim: size).font(textSize.metadata).monospacedDigit().foregroundStyle(Reading.secondary)
                            }
                            Button { store.removeAttachment(item.id) } label: { Image(systemName: "xmark.circle.fill") }
                                .accessibilityLabel("Remove \(item.name)").buttonStyle(.plain)
                        }
                        .padding(.horizontal, 8).padding(.vertical, 4)
                        .background(Reading.subtle, in: Capsule())
                    }
                }
            }
            Text(!draft.audience.isAgent || place.running ?
                 "These files stay here for the next prompt. Steering, follow-ups and team messages send text only." :
                 "The model receives these files. Everyone with session access can see your prompt and replies. Attachments stay in memory until sent or removed.")
                .font(textSize.metadata).foregroundStyle(Reading.secondary).fixedSize(horizontal: false, vertical: true)
        }
    }

    private var choices: some View {
        ScrollViewReader { reader in
            ScrollView {
                VStack(spacing: 2) {
                    ForEach(suggestions.items.indices, id: \.self) { i in
                        let item = suggestions.items[i]
                        Button { pick(i) } label: {
                            HStack {
                                Text(verbatim: item.name).bold()
                                Text(verbatim: item.detail).foregroundStyle(Reading.secondary).lineLimit(1)
                                Spacer()
                                Text(item.kind.capitalized).font(textSize.metadata)
                            }
                            .padding(6).contentShape(Rectangle())
                            .background(i == suggestions.index ? Reading.subtle : Color.clear,
                                        in: RoundedRectangle(cornerRadius: 6))
                        }
                        .buttonStyle(.plain).id(i).help(item.path ?? "")
                        .accessibilityAddTraits(i == suggestions.index ? .isSelected : [])
                    }
                }
            }
            .frame(height: CGFloat(min(4, suggestions.items.count)) * 32)
            .onChange(of: suggestions.index) { reader.scrollTo(suggestions.index) }
        }
    }

    private func pick(_ index: Int) {
        guard query == suggestions.query else { suggestions.cancel(); return }
        let selected = suggestions.query
        Task {
            guard query == selected, suggestions.query == selected else { return }
            do {
                let cursor = try await suggestions.choose(index, store: store)
                focus.request(cursor, after: store.draft?.text)
            } catch is CancellationError { }
            catch { attachmentError = error.localizedDescription }
        }
    }

    private func key(_ key: UInt16) -> Bool {
        guard query == suggestions.query else { return false }
        return suggestions.key(key, selected: pick)
    }
}

private extension Audience {
    var placeholder: String {
        switch self {
        case .agent: "Ask about your code, @mention a document or type /…"
        case .inspect: "Inspect code or request a read-only review…"
        case .review: "Review current changes without editing…"
        case .team: "Message everyone in this session…"
        case .request: "Ask a teammate to run the agent…"
        case .requestInspect: "Ask a teammate for a read-only inspection…"
        case .requestPlan: "Ask for a read-only plan…"
        case .steer: "Guide the next step…"
        case .steerInspect: "Narrow the remaining turn to read-only inspection…"
        case .followUp: "Queue a follow-up…"
        }
    }
}

private struct ModelMenu: View {
    let store: WorkspaceStore
    let state: Snapshot
    @Binding var model: String
    @Binding var thinking: String
    @State private var searching = false
    @State private var filter = ""

    static let warning = "Changing providers can send earlier conversation, attachments and tool results to the new provider."

    private var inherited: String { "Inherit · " + (state.effectiveModel("") ?? "Unavailable") }

    private func provider(_ model: String) -> String {
        model.firstIndex(of: "/").map { String(model[..<$0]) } ?? "Models"
    }

    private func groups(_ models: [String]) -> [(key: String, value: [String])] {
        Dictionary(grouping: models, by: provider).sorted { $0.key.localizedStandardCompare($1.key) == .orderedAscending }
    }

    var body: some View {
        let effective = state.effectiveModel(model) ?? "Unavailable model"
        let levels = state.levels(model: model)
        let current = state.effectiveThinking(thinking)
        let level = AgentSettings.label(current.isEmpty ? "default" : current)
        Menu {
            if !model.isEmpty && !state.models.contains(model) {
                Text(verbatim: "Unavailable · " + model)
            }
            choice("", title: inherited)
            if state.models.count > 12 {
                Button("Find a model…") { filter = ""; searching = true }
            }
            ForEach(groups(state.models), id: \.key) { group in
                Menu(group.key) {
                    ForEach(group.value, id: \.self) { choice($0, title: $0) }
                }
            }
            Divider()
            Menu("Thinking · " + level) {
                ThinkingPicker(level: $thinking, levels: levels, inherited: state.inheritedThinking)
                    .pickerStyle(.inline)
            }
            if let limits = state.options(model: model)?.limits { Text(limits) }
            if let limits = state.limits { Text("Run limits · " + limits.summary) }
            if let usage = state.usage, usage.available {
                Menu("Last request and usage") {
                    ForEach(usage.details(), id: \.title) { group in
                        Section(group.title) {
                            ForEach(group.items, id: \.self) { Text(verbatim: $0) }
                        }
                    }
                    if usage.contextShortened { shortened(usage) }
                }
            }
            Divider()
            Text(Self.warning)
        } label: {
            HStack(spacing: 4) {
                Text(verbatim: effective).lineLimit(1).truncationMode(.middle)
                Text("· " + level).lineLimit(1).layoutPriority(1)
            }
        }
        .menuStyle(.borderlessButton).frame(maxWidth: 240)
        .accessibilityLabel("Model and thinking").accessibilityValue(effective + " · " + level)
        .help(effective + " · " + level + "\n" + Self.warning)
        .popover(isPresented: $searching) {
            let matches = state.models.filter { filter.isEmpty || $0.localizedCaseInsensitiveContains(filter) }
            VStack(alignment: .leading, spacing: 8) {
                TextField("Filter models", text: $filter)
                if matches.isEmpty { Text("No matching models").foregroundStyle(Reading.secondary) }
                else {
                    List {
                        ForEach(groups(matches), id: \.key) { group in
                            Section(group.key) {
                                ForEach(group.value, id: \.self) { choice($0, title: $0) }
                            }
                        }
                    }.listStyle(.plain)
                }
                Text(Self.warning).foregroundStyle(Reading.secondary)
            }
            .padding(12).frame(width: 360, height: 330)
        }
    }

    private func shortened(_ usage: ModelUsage) -> some View {
        Menu("Context shortened") {
            Section("Last request. The conversation is unchanged.") {
                ForEach(usage.contextNotes(), id: \.self) { Text(verbatim: $0) }
            }
            let sources = usage.recall?.sources ?? []
            ForEach(sources.indices, id: \.self) { i in
                let source = sources[i]
                let entry = source.entry(in: state.events)
                Menu(source.title + " · " + source.status) {
                    if let entry {
                        Text(verbatim: entry.name + " · " + entry.text.prefix(80).split(whereSeparator: \.isNewline).joined(separator: " "))
                        Button("Open message") { store.openSource(source.event, displayed: state) }
                        if source.canQuote {
                            Button("Quote in draft") { store.quoteSource(source, displayed: state) }
                        }
                    } else { Text(source.missing) }
                }
            }
        }
    }

    private func choice(_ name: String, title: String) -> some View {
        Button {
            model = name
            searching = false
        } label: {
            if model == name { Label(title, systemImage: "checkmark") }
            else { Text(verbatim: title) }
        }.accessibilityAddTraits(model == name ? .isSelected : [])
    }
}
