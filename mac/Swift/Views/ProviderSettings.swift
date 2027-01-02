import SwiftUI
import WaffleCore

struct ProviderList: View {
    let store: WorkspaceStore
    let add: () -> Void
    @State private var cards: [ProviderCard]?
    @State private var removal: ProviderCard?
    @State private var editing: ProviderCard?
    @State private var checking = false
    @State private var failure: String?
    @State private var loading = false

    private var provisioned: [String] {
        guard let cards else { return [] }
        return (store.snapshot?.models ?? []).filter { model in
            !cards.contains { model.hasPrefix($0.name + "/") }
        }
    }

    var body: some View {
        VStack(spacing: 0) {
            Form {
                Section {
                    if let state = store.snapshot {
                        if state.missingDefault == true {
                            Label("Server default unavailable. Choose a working model before sending.",
                                  systemImage: "exclamationmark.triangle").foregroundStyle(.orange)
                        } else {
                            LabeledContent("Server default", value: state.models.first ?? "No models configured")
                        }
                        if !state.modelError.isEmpty { Text(verbatim: state.modelError).foregroundStyle(.orange) }
                    }
                    Text("A new provider may receive earlier messages, attachments and tool results from shared sessions.")
                        .font(.callout).foregroundStyle(.secondary)
                    if let failure { Text(failure).foregroundStyle(.red) }
                }
                if let state = store.snapshot, let access = state.jev, access.project != 0,
                   state.current?.kind == "project" || state.current?.kind == "session" {
                    JevSettings(store: store, state: state, access: access).id(access.stamp)
                }
                if let cards {
                    if !cards.isEmpty {
                        Section("Managed providers") {
                            ForEach(cards) { card in
                                HStack(spacing: 14) {
                                    VStack(alignment: .leading, spacing: 4) {
                                        HStack {
                                            Text(card.name).font(.headline)
                                            if card.credential {
                                                Label("Key set", systemImage: "key.fill")
                                                    .font(.caption).foregroundStyle(.secondary)
                                            }
                                        }
                                        Text(ProviderFormat(rawValue: card.api)?.title ?? card.api)
                                        Text(verbatim: card.baseUrl).font(.caption).foregroundStyle(.secondary)
                                        Text(card.models.joined(separator: ", ")).textSelection(.enabled)
                                    }
                                    Spacer()
                                    VStack(alignment: .trailing) {
                                        if let context = card.contextWindow, let output = card.maxTokens {
                                            Text("\(context.formatted()) context · \(output.formatted()) output")
                                                .font(.caption).foregroundStyle(.secondary)
                                            Button("Limits…") { editing = card }
                                        }
                                        Button("Remove…", role: .destructive) { removal = card }
                                    }
                                }.padding(.vertical, 4)
                            }
                        }
                    }
                    if !provisioned.isEmpty {
                        Section("From models.json · Read only") {
                            ForEach(provisioned, id: \.self) { Text($0).textSelection(.enabled) }
                        }
                    }
                    if cards.isEmpty && provisioned.isEmpty {
                        ContentUnavailableView("Connect a model", systemImage: "cpu",
                            description: Text("Use a local model server or a hosted provider with streaming and tool support."))
                    }
                } else if loading { ProgressView().controlSize(.small) }
            }.formStyle(.grouped)
            HStack {
                Button("Reload models", systemImage: "arrow.clockwise") {
                    Task { await load(Command(op: "models")) }
                }
                if store.snapshot?.models.isEmpty == false {
                    Button("Check connection…") { checking = true }
                }
                Spacer()
                Button("Add provider…", systemImage: "plus", action: add)
                    .buttonStyle(.borderedProminent)
            }.padding(.horizontal, 20).padding(.bottom, 14)
        }
        .disabled(loading || !store.canConfigure)
        .task { await load(nil) }
        .sheet(isPresented: $checking) { ProviderConnection(store: store) }
        .sheet(item: $editing) { card in
            EditProviderLimits(store: store, provider: card) {
                editing = nil
                Task { await load(nil) }
            }
        }
        .alert("Remove \(removal?.name ?? "provider")?", isPresented: Binding(
            get: { removal != nil }, set: { if !$0 { removal = nil } }), presenting: removal) { card in
            Button("Cancel", role: .cancel) {}
            Button("Remove", role: .destructive) {
                Task { await load(Command(op: "remove-provider", name: card.name)) }
            }
        } message: { _ in
            Text("The server will forget its credential and models. Check any agent defaults that use this provider.")
        }
    }

    private func load(_ command: Command?) async {
        loading = true
        failure = nil
        defer { loading = false }
        do {
            if let command { try await store.configure(command) }
            cards = try await store.api.providers()
        } catch {
            if !Task.isCancelled { failure = error.localizedDescription }
        }
    }
}

private struct ProviderConnection: View {
    let store: WorkspaceStore
    @Environment(\.dismiss) private var dismiss
    @State private var targets: [ProviderTarget] = []
    @State private var selection = ""
    @State private var checking = false
    @State private var result: String?
    @State private var failure: String?

    var body: some View {
        VStack(alignment: .leading, spacing: 14) {
            Text("Check connection").font(.title2.bold())
            if let target = targets.first(where: { $0.name == selection }) {
                Picker("Model", selection: $selection) {
                    ForEach(targets) { item in
                        Text(verbatim: item.name).tag(item.name)
                    }
                }
                .disabled(checking)
                .onChange(of: selection) { result = nil; failure = nil }
                Text("Destination").foregroundStyle(.secondary)
                Text(verbatim: target.endpoint).textSelection(.enabled).fixedSize(horizontal: false, vertical: true)
                Text("Send “Reply OK.” with a limit of 16 output tokens. Your provider may charge for this request. No workspace content or tools are sent.")
                    .fixedSize(horizontal: false, vertical: true)
            } else if failure == nil { ProgressView().controlSize(.small) }
            if let failure { Text(failure).foregroundStyle(.red).fixedSize(horizontal: false, vertical: true) }
            if let result { Text(result) }
            HStack {
                Spacer()
                Button("Close") { dismiss() }.keyboardShortcut(.cancelAction).disabled(checking)
                if let target = targets.first(where: { $0.name == selection }) {
                    Button(checking ? "Checking…" : "Send check") {
                        Task { await check(target) }
                    }.disabled(checking || !store.canConfigure)
                }
            }
        }
        .padding(20).frame(width: 460).interactiveDismissDisabled(checking)
        .task {
            do {
                targets = try await store.api.providerTargets()
                if let first = targets.first { selection = first.name }
                else { failure = "Choose a configured model." }
            } catch { failure = error.localizedDescription }
        }
    }

    private func check(_ target: ProviderTarget) async {
        guard !checking else { return }
        checking = true
        failure = nil
        result = nil
        defer { checking = false }
        do {
            try await store.api.checkProvider(target)
            result = "Connection verified"
        } catch { failure = error.localizedDescription }
    }
}

struct ProviderForm: View {
    let store: WorkspaceStore
    let finish: () -> Void
    @Environment(\.settingsNavigation) private var navigation
    @State private var provider = NewProvider()
    @State private var key = ""
    @State private var failure: String?
    @State private var saving = false

    var body: some View {
        VStack(spacing: 0) {
            HStack {
                Spacer()
                Button("Use local server") {
                    provider.format = .chat
                    provider.baseURL = "http://127.0.0.1:1234/v1"
                    key = ""
                }
            }.padding()
            Divider()
            Form {
                Section {
                    TextField("Provider name", text: $provider.name, prompt: Text("e.g. local"))
                    Picker("API format", selection: Binding(
                        get: { provider.format }, set: { provider.selectFormat($0) })) {
                        ForEach(ProviderFormat.allCases, id: \.self) { format in
                            Text(format.title).tag(format)
                        }
                    }
                    TextField("Base URL", text: $provider.baseURL)
                        .autocorrectionDisabled()
                } footer: {
                    Text("Enter the base URL without the endpoint path. Use HTTPS or a local address with a port.")
                }
                Section {
                    TextField("Model IDs", text: $provider.models, prompt: Text("Separate IDs with commas"))
                        .autocorrectionDisabled()
                    Toggle("Models support thinking levels", isOn: $provider.reasoning)
                    if provider.reasoning && provider.format == .messages {
                        ThinkingModePicker(mode: $provider.thinkingMode)
                    }
                } footer: {
                    Text("Use exact model IDs that support streaming and tool calls.")
                }
                LimitFields(limits: $provider.limits)
                Section {
                    SecureField("API key", text: $key, prompt: Text("Optional · $MODEL_API_KEY"))
                } footer: {
                    Text("Prefer a $VARIABLE set on the server. The server saves pasted keys in plain text in providers.json.")
                }
            }
            .formStyle(.grouped)
            Text("This provider receives prompts, attachments, tool results and potentially earlier conversation history.")
                .font(.callout).foregroundStyle(.secondary)
                .frame(maxWidth: .infinity, alignment: .leading).padding(.horizontal, 20).padding(.bottom, 12)
            Divider()
            HStack {
                if let failure { Text(failure).foregroundStyle(.red).font(.callout).fixedSize(horizontal: false, vertical: true) }
                Spacer()
                Button("Cancel") { finish() }
                Button("Save provider") { Task { await save() } }
                    .keyboardShortcut(.defaultAction).disabled(!store.canConfigure)
            }.padding(14)
        }
        .disabled(saving)
        .onChange(of: provider != NewProvider() || !key.isEmpty) { _, dirty in navigation?.dirty = dirty }
        .onChange(of: navigation?.saveRequest) { Task { await save() } }
    }

    private func save() async {
        guard !saving else { return }
        saving = true
        navigation?.working = true
        defer { saving = false }
        do {
            try await store.configure(provider.command(key: key))
            key = ""
            navigation?.finishSave(success: true)
            if navigation?.page == .add { finish() }
        } catch {
            failure = error.localizedDescription + " Check the provider details and try again."
            navigation?.finishSave(success: false)
        }
    }
}

private struct ThinkingModePicker: View {
    @Binding var mode: String

    var body: some View {
        Picker("Thinking mode", selection: $mode) {
            Text("Automatic").tag("")
            Text("Adaptive").tag("adaptive")
            Text("Manual budget").tag("manual")
        }
    }
}

private struct LimitFields: View {
    @Binding var limits: ProviderLimits

    var body: some View {
        Section {
            Menu("Apply token preset") {
                Button("8,192 context · 2,048 output") { limits = .compact }
                Button("32,768 context · 8,192 output") { limits = ProviderLimits() }
            }
            TextField("Context window", text: $limits.context)
            TextField("Maximum output tokens", text: $limits.output)
        } footer: {
            Text("All models on this provider share these limits. Use 2,048–2,000,000 context tokens and 64–128,000 output tokens, below the context window.")
        }
    }
}

private struct EditProviderLimits: View {
    let store: WorkspaceStore
    let provider: ProviderCard
    let finish: () -> Void
    @Environment(\.dismiss) private var dismiss
    @State private var limits: ProviderLimits
    @State private var thinkingMode: String
    @State private var failure: String?
    @State private var saving = false

    init(store: WorkspaceStore, provider: ProviderCard, finish: @escaping () -> Void) {
        self.store = store
        self.provider = provider
        self.finish = finish
        _thinkingMode = State(initialValue: provider.thinkingMode ?? "")
        _limits = State(initialValue: ProviderLimits(context: String(provider.contextWindow ?? 0),
                                                    output: String(provider.maxTokens ?? 0)))
    }

    var body: some View {
        VStack(alignment: .leading) {
            Text("Token limits · " + provider.name).font(.title2.bold())
            Form {
                LimitFields(limits: $limits)
                if provider.api == ProviderFormat.messages.rawValue && provider.reasoning == true {
                    ThinkingModePicker(mode: $thinkingMode)
                }
            }.formStyle(.grouped).frame(height: 270)
            if let failure { Text(failure).foregroundStyle(.red).fixedSize(horizontal: false, vertical: true) }
            HStack {
                Spacer()
                Button("Cancel") { dismiss() }.keyboardShortcut(.cancelAction)
                Button("Save") { Task { await save() } }
                    .keyboardShortcut(.defaultAction).disabled(!store.canConfigure)
            }
        }.padding(18).frame(width: 460).disabled(saving).interactiveDismissDisabled(saving)
    }

    private func save() async {
        guard !saving else { return }
        saving = true
        defer { saving = false }
        do {
            let mode = provider.api == ProviderFormat.messages.rawValue && provider.reasoning == true ? thinkingMode : nil
            try await store.configure(limits.command(provider: provider.name, thinking: mode))
            finish()
        } catch { failure = error.localizedDescription }
    }
}
