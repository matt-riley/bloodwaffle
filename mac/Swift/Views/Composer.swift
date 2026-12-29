import SwiftUI

struct Composer: View {
    let store: WorkspaceStore
    let state: Snapshot
    let place: Place
    @FocusState private var focused: Bool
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
        let missingModel = !draft.model.isEmpty && !state.models.contains(draft.model)
        let plan = agent ? draft.plan : nil
        let sendTitle = store.retryingSend ? "Retry original send" : plan?.label ?? (agent && place.running ? "Queue follow-up" : "Send")
        VStack(alignment: .leading, spacing: 10) {
            PlanControls(store: store, state: state) { focused = true }
            if store.messages?.enabled == true && !draft.text.isEmpty && ConversationCopy(draft) == nil {
                Label("This draft stays in memory because it contains a sign-in link or exceeds 64 KiB.",
                      systemImage: "lock").font(.callout).foregroundStyle(.secondary)
            }
            if draft.needsPlanReview && agent {
                HStack {
                    Text("Choose a planning action again to send this restored draft.").font(.callout)
                    Button("Use Normal Prompt") { store.draft?.needsPlanReview = false }
                }
            }
            if store.retryingSend && !store.busy {
                Label("Delivery unconfirmed. Retry the original send or edit to start a new message.",
                      systemImage: "exclamationmark.triangle").font(.callout).foregroundStyle(.orange)
            }
            if !available && state.work {
                HStack {
                    Text(state.loading ? "Loading models…" : state.modelError.isEmpty ? "Connect a model to ask the agent." : state.modelError)
                        .font(.callout).foregroundStyle(.secondary)
                    Spacer()
                    if state.who == 1 {
                        Button("Set up provider…") { store.settingsPage = .add }.fixedSize()
                    }
                }
            } else if agent && !place.running && missingModel {
                Label("Choose an available model before sending.", systemImage: "exclamationmark.triangle")
                    .foregroundStyle(.secondary)
            }
            VStack(spacing: 10) {
                if let plan {
                    HStack {
                        Label(plan.label + " · Read-only tools", systemImage: "list.bullet.clipboard")
                            .font(.callout.bold()).foregroundStyle(Color.accentColor)
                        Spacer()
                        Button("Cancel request") { store.draft?.plan = nil }.controlSize(.small)
                    }
                }
                TextField(plan != nil ? "What should the agent plan?" : agent ? (place.running ? "Queue a follow-up…" : "Ask about your code or describe a change…")
                                : "Message everyone in this session…", text: binding(\.text), axis: .vertical)
                    .textFieldStyle(.plain).lineLimit(3...10).font(.body).focused($focused)
                    .accessibilityLabel("Message").disabled(store.busy)
                HStack(spacing: 8) {
                    Picker("Send to", selection: binding(\.audience)) {
                        Text(Audience.agent.rawValue).tag(Audience.agent).disabled(!available)
                        Text(Audience.team.rawValue).tag(Audience.team)
                    }
                    .labelsHidden().fixedSize()
                    if agent && !place.running {
                        Menu {
                            Picker("Model", selection: binding(\.model)) {
                                Text("Inherit model").tag("")
                                if missingModel { Text("Unavailable · " + draft.model).tag(draft.model).disabled(true) }
                                ForEach(state.models, id: \.self) { Text($0).tag($0) }
                            }.pickerStyle(.inline)
                            Menu("Thinking") {
                                Picker("Thinking", selection: binding(\.thinking)) {
                                    ForEach(AgentSettings.levels, id: \.self) {
                                        Text($0.isEmpty ? "Inherit" : $0.capitalized).tag($0)
                                    }
                                }.pickerStyle(.inline)
                            }
                        } label: {
                            Text(draft.model.isEmpty ? "Default model" : draft.model).lineLimit(1)
                        }
                        .menuStyle(.borderlessButton).frame(maxWidth: 220)
                    }
                    Spacer(minLength: 0)
                    if !draft.text.isEmpty {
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
                            Task { await store.control(Command(op: "abort", id: place.id)) }
                        }.help("Stop agent")
                    }
                    Button {
                        Task {
                            guard store.selection == place.id else { return }
                            await store.send()
                            focused = true
                        }
                    } label: { Image(systemName: "arrow.up").fontWeight(.bold) }
                        .buttonStyle(.borderedProminent).buttonBorderShape(.circle)
                        .keyboardShortcut(.return, modifiers: .command)
                        .accessibilityLabel(sendTitle).help("\(sendTitle) (⌘Return)")
                        .disabled(draft.text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || (agent && (!available || draft.needsPlanReview || (missingModel && !place.running))))
                }
            }
            .padding(12)
            .background(.background, in: RoundedRectangle(cornerRadius: 14))
            .overlay(RoundedRectangle(cornerRadius: 14).stroke(focused ? Color.accentColor.opacity(0.6) : Color.secondary.opacity(0.35)))
            HStack {
                Text(plan != nil ? "Plan request" : place.running && agent ? "Follow-up after this turn" : agent ? "Agent prompt" : "Team message")
                Spacer()
                Text("⌘ Return to send")
            }.font(.caption).foregroundStyle(.secondary)
        }
        .disabled(store.busy || store.offline != nil)
        .padding(.horizontal, 18).padding(.vertical, 12)
    }
}
