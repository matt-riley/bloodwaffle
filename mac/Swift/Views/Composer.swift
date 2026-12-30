import SwiftUI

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

    private func binding<T>(_ key: WritableKeyPath<Draft, T>) -> Binding<T> {
        Binding(get: { (store.draft ?? Draft(state))[keyPath: key] }, set: { value in
            guard store.selection == place.id else { return }
            store.draft?[keyPath: key] = value
        })
    }

    var body: some View {
        let draft = store.draft ?? Draft(state)
        let agent = draft.audience == .agent
        let available = state.work && !state.models.isEmpty
        let problem = draft.deliveryProblem(in: state)
        let plan = agent ? draft.plan : nil
        let sendTitle = store.retryingSend ? "Retry original send" : plan?.label ?? draft.audience.rawValue
        VStack(alignment: .leading, spacing: 12) {
            PlanControls(store: store, state: state) { focus.request() }
            if store.canSuggest && !draft.hasContent {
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
            if !suggestions.items.isEmpty && suggestions.query == query { choices }
            if store.messages?.enabled == true && !draft.text.isEmpty && ConversationCopy(draft) == nil {
                Label("This draft stays in memory because it contains a sign-in link or exceeds 64 KiB.",
                      systemImage: "lock").font(.body).foregroundStyle(Reading.secondary)
            }
            if draft.needsPlanReview && agent {
                HStack {
                    Text("Choose a planning action again to send this restored draft.").font(.body)
                    Button("Use Normal Prompt") { store.draft?.needsPlanReview = false }
                }
            }
            if store.retryingSend && !store.busy {
                Label("Delivery unconfirmed. Retry the original send or edit to start a new message.",
                      systemImage: "exclamationmark.triangle").font(.body).foregroundStyle(Reading.attention)
            }
            if !available && state.work {
                HStack {
                    Text(state.loading ? "Loading models…" : state.modelError.isEmpty ? "Connect a model to ask the agent." : state.modelError)
                        .font(.body).foregroundStyle(Reading.secondary)
                    Spacer()
                    if state.who == 1 {
                        Button("Set up provider…") { store.settingsPage = .add }.fixedSize()
                    }
                }
            } else if agent && !state.modelError.isEmpty {
                Text(verbatim: state.modelError).font(.body).foregroundStyle(Reading.attention)
                    .lineLimit(2).help(state.modelError)
            }
            if !store.retryingSend, let problem {
                HStack {
                    Label(problem, systemImage: "exclamationmark.triangle").fixedSize(horizontal: false, vertical: true)
                    if agent && draft.needsAttachmentReview && !place.running {
                        Button("Reviewed") { store.draft?.needsAttachmentReview = false }
                    } else if draft.audience.duringTurn && !place.running && available {
                        Button("Use as new prompt") { store.chooseMode(.agent) }
                    }
                }.font(.body)
            }
            if agent && !place.running && state.effectiveModel(draft.model) != state.effectiveModel(state.model) {
                Label(ModelMenu.warning, systemImage: "person.2").font(textSize.metadata).foregroundStyle(Reading.secondary)
                    .fixedSize(horizontal: false, vertical: true)
            }
            VStack(spacing: 12) {
                if let plan {
                    HStack {
                        Label(plan.label + " · Read-only tools", systemImage: "list.bullet.clipboard")
                            .font(textSize.label).foregroundStyle(Reading.running)
                        Spacer()
                        Button("Cancel request") { store.draft?.plan = nil }.controlSize(.small)
                    }
                }
                ZStack(alignment: .topLeading) {
                    if draft.text.isEmpty {
                        Text(plan != nil ? "What should the agent plan?" : draft.audience.placeholder)
                            .foregroundStyle(Reading.muted).readingProse().padding(.top, 5).allowsHitTesting(false)
                    }
                    PromptEditor(text: binding(\.text), focus: focus, files: importFiles, command: key)
                        .frame(height: 60)
                }
                HStack(spacing: 8) {
                    if state.canReview && !place.running {
                        Menu {
                            Button("Attach from This Mac…") { chooseFiles() }
                            Menu("Attach Document") {
                                ForEach(state.rows.filter { $0.active && $0.kind == "document" }) { page in
                                    Button(state.path(to: page)) {
                                        do { try store.attachDocument(page.id); focus.request() }
                                        catch { attachmentError = error.localizedDescription }
                                    }
                                }
                            }
                        } label: { Image(systemName: "paperclip") }
                        .menuStyle(.borderlessButton).menuIndicator(.hidden).fixedSize()
                        .accessibilityLabel("Attach to prompt").help("Attach to prompt").disabled(reading)
                    }
                    deliveryMenu(draft)
                    if agent && !place.running {
                        ModelMenu(state: state, model: binding(\.model), thinking: binding(\.thinking))
                    }
                    Spacer(minLength: 0)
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
                    Button {
                        Task {
                            guard store.selection == place.id else { return }
                            await store.send(displayed: state)
                            focus.request()
                        }
                    } label: { Image(systemName: "arrow.up").fontWeight(.bold).foregroundStyle(Reading.onBrand) }
                        .buttonStyle(.borderedProminent).buttonBorderShape(.circle).tint(Reading.brand)
                        .keyboardShortcut(.return, modifiers: .command)
                        .accessibilityLabel(sendTitle).help("\(sendTitle) (⌘Return)")
                        .disabled(draft.text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty ||
                            !store.retryingSend && (problem != nil || agent && (draft.needsPlanReview ||
                                reading || draft.attachments.contains(where: \.pending))))
                }
            }
            .padding(12)
            .background(Reading.surface, in: RoundedRectangle(cornerRadius: 14))
            .overlay(RoundedRectangle(cornerRadius: 14).stroke(focus.focused ? Color.accentColor : Reading.control))
            HStack {
                Text(plan != nil ? "Plan request" : draft.audience.hint)
                    .fixedSize(horizontal: false, vertical: true)
                Spacer()
                Text("⌘ Return to send")
            }.font(textSize.metadata).foregroundStyle(Reading.secondary)
        }
        .task(id: query) { await suggestions.update(query, store: store) }
        .onChange(of: store.focusComposer) { focus.request(after: store.draft?.text) }
        .onDisappear { suggestions.cancel() }
        .disabled(store.busy || store.offline != nil)
        .readingColumn(inset: 12).padding(.vertical, 12)
    }

    private func deliveryMenu(_ draft: Draft) -> some View {
        Menu {
            if state.canReview && place.running && state.live.turn?.isEmpty == false {
                mode(.steer, draft)
                mode(.followUp, draft)
                Divider()
            }
            if state.canReview { mode(.agent, draft) }
            if state.canRequest {
                mode(.request, draft)
                mode(.requestPlan, draft)
            }
            mode(.team, draft)
        } label: {
            Text(draft.audience.rawValue)
        }
        .fixedSize().accessibilityLabel("Send to").accessibilityValue(draft.audience.rawValue)
    }

    private func mode(_ audience: Audience, _ draft: Draft) -> some View {
        Button {
            guard store.selection == place.id, store.detail?.live.turn == state.live.turn else { return }
            store.chooseMode(audience)
        } label: {
            if draft.audience == audience && (!audience.duringTurn || draft.targetTurn == state.live.turn) {
                Label(audience.rawValue, systemImage: "checkmark")
            } else { Text(audience.rawValue) }
        }.help(audience.hint)
    }

    private var query: PromptQuery? {
        guard focus.focused && !focus.composing else { return nil }
        return PromptQuery(store, cursor: focus.cursor)
    }

    private func chooseFiles() {
        let target: AttachmentTarget
        do { target = try store.attachmentTarget() }
        catch { attachmentError = error.localizedDescription; return }
        let picker = NSOpenPanel()
        picker.prompt = "Attach"
        picker.canChooseDirectories = false
        picker.allowsMultipleSelection = true
        picker.resolvesAliases = false
        picker.message = "Send a copy to the model with the next prompt. No project files will be created."
        if picker.runModal() == .OK { add(picker.urls, to: target) }
    }

    private func importFiles(_ files: [URL]) {
        add(files, to: nil)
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
                if store.selection == place.id { focus.request() }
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
                            Button { store.removeAttachment(item.id) } label: { Image(systemName: "xmark.circle.fill") }
                                .accessibilityLabel("Remove \(item.name)").buttonStyle(.plain)
                        }
                        .padding(.horizontal, 8).padding(.vertical, 4)
                        .background(Reading.subtle, in: Capsule())
                    }
                }
            }
            Text(draft.audience != .agent || place.running ?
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
                                Text(verbatim: item.description).foregroundStyle(Reading.secondary).lineLimit(1)
                                Spacer()
                                Text(item.kind.capitalized).font(textSize.metadata)
                            }
                            .padding(6).contentShape(Rectangle())
                            .background(i == suggestions.index ? Reading.subtle : Color.clear,
                                        in: RoundedRectangle(cornerRadius: 6))
                        }
                        .buttonStyle(.plain).id(i)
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
        guard query == suggestions.query, !suggestions.items.isEmpty else { return false }
        return suggestions.key(key, selected: pick)
    }
}

private extension Audience {
    var placeholder: String {
        switch self {
        case .agent: "Ask about your code, @mention a document or type /…"
        case .team: "Message everyone in this session…"
        case .request: "Ask a teammate to run the agent…"
        case .requestPlan: "Ask for a read-only plan…"
        case .steer: "Guide the next step…"
        case .followUp: "Queue a follow-up…"
        }
    }

    var hint: String {
        switch self {
        case .agent: "Agent prompt"
        case .team: "Everyone in the session sees this. No model request."
        case .request: "Everyone in this session sees your request. Someone with machine access must approve it."
        case .requestPlan: "Visible to everyone in this session. A teammate must approve read-only planning."
        case .steer: "Guide the next step and skip pending tool calls."
        case .followUp: "Send after the current turn finishes."
        }
    }
}

private struct ModelMenu: View {
    let state: Snapshot
    @Binding var model: String
    @Binding var thinking: String

    static let warning = "Changing providers can send earlier conversation, attachments and tool results to the new provider."

    var body: some View {
        let effective = state.effectiveModel(model) ?? "Unavailable model"
        let levels = state.levels(model: model)
        let level = AgentSettings.label(state.effectiveThinking(thinking))
        Menu {
            Picker("Model", selection: $model) {
                Text("Inherit · " + (state.effectiveModel("") ?? "Unavailable")).tag("")
                if !model.isEmpty && !state.models.contains(model) {
                    Text("Unavailable · " + model).tag(model).disabled(true)
                }
                ForEach(state.models, id: \.self) { Text(verbatim: $0).tag($0) }
            }.pickerStyle(.inline)
            Menu("Thinking · " + level) {
                ThinkingPicker(level: $thinking, levels: levels, inherited: state.inheritedThinking)
                    .pickerStyle(.inline)
            }
            if let limits = state.options(model: model)?.limits { Text(limits) }
            if let usage = state.usage, usage.contextWindow > 0 {
                Menu("Token usage") {
                    ForEach(usage.details, id: \.title) { group in
                        Section(group.title) {
                            ForEach(group.items, id: \.self) { Text(verbatim: $0) }
                        }
                    }
                }
            }
            Divider()
            Text("Switching providers shares prior context.")
        } label: {
            Text(verbatim: effective + " · " + level).lineLimit(1).truncationMode(.middle)
        }
        .menuStyle(.borderlessButton).frame(maxWidth: 240)
        .help(effective + " · " + level + "\n" + Self.warning)
    }
}
