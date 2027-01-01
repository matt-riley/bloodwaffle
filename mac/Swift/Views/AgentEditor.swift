import SwiftUI
import UniformTypeIdentifiers
import WaffleCore

struct AgentEditor: View {
    let store: WorkspaceStore
    let place: Place
    let page: SettingsPage
    @Environment(\.settingsNavigation) private var navigation
    @State private var original: AgentSettings?
    @State private var edited: AgentSettings?
    @State private var failure: String?
    @State private var saved = false
    @State private var saving = false
    @State private var picking = false
    @State private var lines = ""
    @State private var bytes = ""
    @State private var run = RunLimitFields(nil)

    private var changed: Bool {
        guard let original, let edited else { return false }
        if page == .runLimits { return run != RunLimitFields(original.limits) }
        return original != edited || lines != String(original.coding.maxLines) || bytes != String(original.coding.maxBytes)
    }

    var body: some View {
        VStack(spacing: 0) {
            if let original {
                let value = Binding(get: { edited ?? original }, set: { edited = $0 })
                Form {
                    if page == .defaults { defaults(value) }
                    else if page == .runLimits { runLimits(original) }
                    else { tools(value.coding) }
                }
                .formStyle(.grouped)
                if changed || failure != nil || saved {
                    HStack {
                        if let failure {
                            Text(failure).font(.callout).foregroundStyle(.red).fixedSize(horizontal: false, vertical: true)
                                .fixtureTarget("settingsFailure")
                        } else if saved && !changed {
                            Label("Saved", systemImage: "checkmark.circle").foregroundStyle(.secondary)
                        } else {
                            Text("Save or revert to switch sections.").foregroundStyle(.secondary)
                        }
                        Spacer()
                        if changed {
                            Button("Discard") { reset(original) }.fixtureTarget("settingsDiscard")
                            Button("Save") { Task { await save() } }
                                .keyboardShortcut(.defaultAction).disabled(!store.canConfigure)
                                .fixtureTarget("settingsSave")
                        }
                    }.padding(.horizontal, 20).padding(.vertical, 10)
                }
            } else if let failure {
                ContentUnavailableView {
                    Label("Couldn’t load settings", systemImage: "exclamationmark.triangle")
                } description: { Text(failure) } actions: {
                    Button("Retry") { Task { await load() } }
                }
            } else { ProgressView().frame(maxWidth: .infinity, maxHeight: .infinity) }
        }
        .disabled(store.busy || saving)
        .task { await load() }
        .onChange(of: changed) {
            navigation?.dirty = changed
            if changed { saved = false }
        }
        .onChange(of: navigation?.saveRequest) { Task { await save() } }
        .onChange(of: picking) { navigation?.working = picking }
    }

    @ViewBuilder private func defaults(_ value: Binding<AgentSettings>) -> some View {
        let state = store.snapshot
        let models = state?.models ?? []
        let settings = value.wrappedValue
        let model = settings.model
        let parent = settings.inheritedModel ?? ""
        let levels = state?.levels(model: model, inherited: parent) ?? ["", "default"]
        Section {
            Picker("Default model", selection: value.model) {
                Text((place.id == 1 ? "Server default · " : "Inherit · ") +
                     (state?.effectiveModel("", inherited: parent) ?? "Unavailable")).tag("")
                if !model.isEmpty && !models.contains(model) {
                    Text("Unavailable · " + model).tag(model).disabled(true)
                }
                ForEach(models, id: \.self) { Text($0).tag($0) }
            }
            ThinkingPicker(level: value.thinking, levels: levels, inherited: settings.inheritedThinking)
            if let state {
                let effective = state.effectiveModel(model, inherited: parent) ?? "Unavailable"
                let thinking = state.effectiveThinking(settings.thinking, inherited: settings.inheritedThinking ?? "")
                let source = !model.isEmpty ? "This item" : parent.isEmpty ? "Server default" : "Inherited from a parent"
                DisclosureGroup("Effective model and thinking") {
                    LabeledContent("Model", value: effective).textSelection(.enabled)
                    LabeledContent("Source", value: source)
                    LabeledContent("Thinking", value: AgentSettings.label(thinking.isEmpty ? "default" : thinking))
                    if settings.thinking.isEmpty && !thinking.isEmpty {
                        Text("Thinking is inherited from a parent.").foregroundStyle(.secondary)
                    }
                }
            }
            if let limits = state?.options(model: model, inherited: parent)?.limits {
                LabeledContent("Token limits", value: limits)
            }
            if let state {
                if let message = settings.choiceError(in: state) {
                    Text(message).foregroundStyle(.orange)
                }
                if !state.modelError.isEmpty { Text(verbatim: state.modelError).foregroundStyle(.orange) }
            }
        } footer: {
            Text("Inherited values come from the nearest parent with a default. Switching providers can share prior conversation and tool results with the new provider.")
        }

        if place.kind == "project" {
            Section {
                HStack {
                    TextField("Project folder", text: Binding(get: { value.wrappedValue.folder },
                        set: { value.folder.wrappedValue = $0; value.trusted.wrappedValue = false }), prompt: Text("Inherit"))
                    Button("Choose…") { picking = true }.disabled(!store.canUseLocalFiles)
                        .fileImporter(isPresented: $picking, allowedContentTypes: [.folder]) { result in
                            do {
                                let path = try result.get().path
                                if path != value.wrappedValue.folder {
                                    value.folder.wrappedValue = path
                                    value.trusted.wrappedValue = false
                                }
                            }
                            catch { failure = error.localizedDescription }
                        }
                }
                Toggle("Load project instructions, skills and templates", isOn: value.trusted)
                    .disabled(value.wrappedValue.folder.isEmpty || value.wrappedValue.folder != original?.folder)
            } footer: {
                Text("Review these files before trusting them. Changing folders turns trust off. Save a new folder before enabling it.")
            }
        }

        if place.kind == "project" { projectChecks(value) }
        Section {
            TextEditor(text: value.instructions).font(.body).frame(minHeight: 80)
                .accessibilityLabel("Instructions")
        } header: {
            Text("Instructions")
        } footer: {
            Text("The agent uses these alongside inherited instructions on its next turn.")
        }
    }

    @ViewBuilder private func projectChecks(_ value: Binding<AgentSettings>) -> some View {
        let settings = value.wrappedValue
        Section {
            if !settings.checksError.isEmpty {
                Text(settings.checksError).font(.callout).foregroundStyle(.red)
            }
            ForEach(Array(settings.checks.indices), id: \.self) { index in
                let recipe = Binding(
                    get: { value.wrappedValue.checks[index] },
                    set: { updated in
                        var next = updated
                        let previous = value.wrappedValue.checks[index]
                        if next.command != previous.command || next.directory != previous.directory ||
                            next.prefix != previous.prefix || next.kind != previous.kind {
                            next.repeatable = false
                        }
                        value.wrappedValue.checks[index] = next
                    }
                )
                VStack(alignment: .leading, spacing: 6) {
                    TextField("Command", text: recipe.command, prompt: Text("npm test"))
                    TextField("Directory", text: recipe.directory, prompt: Text("Project root"))
                    TextField("Path prefix", text: recipe.prefix, prompt: Text("Whole project"))
                    Picker("Kind", selection: recipe.kind) {
                        ForEach(["test", "static", "lint", "syntax", "build", "check"], id: \.self) {
                            Text($0).tag($0)
                        }
                    }
                    if store.snapshot?.supportsRepeatChecks == true && settings.canOfferRepeatApproval(saved: original) &&
                        recipe.wrappedValue.kind == "test" && recipe.wrappedValue.directory.isEmpty &&
                        recipe.wrappedValue.prefix.isEmpty && recipe.wrappedValue.command.hasPrefix("node --test ") {
                        Toggle("Offer repeat approval for this test", isOn: Binding(
                            get: { recipe.wrappedValue.repeatable == true },
                            set: { enabled in
                                for i in value.wrappedValue.checks.indices {
                                    value.wrappedValue.checks[i].repeatable = enabled && i == index
                                }
                            }))
                        Text("Each turn needs a separate choice. Edited code can run with your host account’s authority.")
                            .foregroundStyle(.secondary)
                    }
                    Button("Remove check", role: .destructive) {
                        value.wrappedValue.checks.remove(at: index)
                    }
                }
                .padding(.vertical, 4)
            }
            Button("Add check") {
                value.wrappedValue.checks.append(CheckRecipe())
            }
            .disabled(settings.checks.count >= 16)
        } header: {
            Text("Project checks")
        } footer: {
            if store.snapshot?.supportsRepeatChecks == true && settings.trusted &&
                !settings.canOfferRepeatApproval(saved: original) {
                Text("Save project trust before enabling repeat approvals.")
            }
            Text("Literal foreground commands scoped by directory and affected path prefix. They only suggest or match completed runs; nothing starts automatically. Up to 16 entries.")
        }
        Section {
            if settings.effectiveChecks.isEmpty {
                Text("No configured project checks. Built-in hints still apply.")
                    .foregroundStyle(.secondary)
            } else {
                ForEach(settings.effectiveChecks, id: \.identity) { entry in
                    VStack(alignment: .leading, spacing: 2) {
                        Text(entry.command).fontDesign(.monospaced).textSelection(.enabled)
                        Text("Kind: \(entry.kind) · Source: \(entry.source)")
                            .font(.callout).foregroundStyle(.secondary)
                        Text("Directory: \(entry.directory.isEmpty ? "project root" : entry.directory) · Path prefix: \(entry.prefix.isEmpty ? "whole project" : entry.prefix)")
                            .font(.callout).foregroundStyle(.secondary)
                        if let reason = entry.reason, !reason.isEmpty {
                            Text(reason + " · " + entry.identity)
                                .font(.caption).foregroundStyle(.secondary)
                        }
                    }.padding(.vertical, 2)
                }
            }
        } header: {
            Text("Effective checks")
        } footer: {
            if !settings.checksActive && !settings.checks.isEmpty {
                Text("Saved checks stay inactive until this project is trusted.")
            }
        }
    }

    @ViewBuilder private func tools(_ policy: Binding<ToolPolicy>) -> some View {
        let enabled = place.id == 1 || policy.wrappedValue.own
        if place.id != 1 {
            Toggle("Override inherited tool settings", isOn: policy.own)
        }
        if !enabled && original?.coding.own == true {
            Text("Save to restore the parent’s tool settings.")
        } else {
            Section {
                Toggle("Read files and search code", isOn: policy.read)
                Toggle("Write files", isOn: policy.write)
                Toggle("Edit files", isOn: policy.edit)
                Toggle("Run Bash commands", isOn: policy.bash)
                Toggle("Review every write, edit and Bash command", isOn: policy.confirm)
            } footer: {
                Text("Even when off, you must still approve changes to control files and dependency manifests, along with commands the server flags as risky. Approval applies once. You cannot override a server block. Bash can access files outside the project.")
            }.disabled(!enabled)
            Section("Tool output limits") {
                TextField("Maximum lines", text: $lines).fixtureTarget("settingsLineLimit")
                TextField("Maximum bytes", text: $bytes)
            }.disabled(!enabled)
        }
    }

    @ViewBuilder private func runLimits(_ settings: AgentSettings) -> some View {
        if settings.limits != nil {
            if let limits = settings.effectiveLimits {
                Section {
                    if place.id != 1, let inherited = settings.inheritedLimits {
                        LabeledContent("Inherited", value: inherited.summary)
                    }
                    LabeledContent("Effective", value: limits.summary)
                }
            }
            Section {
                TextField("Maximum requests", text: $run.requests)
                TextField("Active minutes", text: $run.minutes)
                TextField("Token threshold", text: $run.tokens, prompt: Text("Optional"))
            } footer: {
                Text("The lowest limits apply. Retries and verification count. Approval pauses active time. Lower limits apply to running turns. Increases apply to new turns.")
                Text("Leave tokens blank to inherit. The agent checks reported usage, estimated input and reserved output before sending. Missing counts stop further requests. Actual usage can exceed the threshold.")
            }
        } else {
            Text("This server does not support run limits.")
        }
    }

    private func reset(_ settings: AgentSettings) {
        run = RunLimitFields(settings.limits)
        edited = settings
        original = settings
        lines = String(settings.coding.maxLines)
        bytes = String(settings.coding.maxBytes)
        failure = nil
        saved = false
        navigation?.dirty = false
    }

    private func load() async {
        failure = nil
        do {
            let settings = try await store.api.settings(for: place)
            if !Task.isCancelled { reset(settings) }
        } catch {
            if !Task.isCancelled { failure = error.localizedDescription }
        }
    }

    private func save() async {
        guard !saving, var value = edited else { return }
        saving = true
        navigation?.working = true
        var committed = false
        defer {
            saving = false
            navigation?.finishSave(success: committed)
        }
        do {
            if page == .runLimits {
                let command = try run.command(for: place)
                try await store.configure(command)
                value.commitRunLimits(command.limits)
            } else if page == .tools {
                if value.coding.own {
                    guard let lineLimit = Int(lines), (100...100000).contains(lineLimit),
                          let byteLimit = Int(bytes), (4096...10485760).contains(byteLimit) else {
                        throw ClientError.rejected("Enter 100–100,000 lines and 4,096–10,485,760 bytes.")
                    }
                    value.coding.maxLines = lineLimit
                    value.coding.maxBytes = byteLimit
                }
                try await store.configure(value.toolsCommand(for: place))
            } else {
                if let state = store.snapshot, let message = value.choiceError(in: state),
                   value.model != original?.model || value.thinking != original?.thinking {
                    throw ClientError.rejected(message)
                }
                if place.kind == "project" && value.checks != original?.checks {
                    try await store.configure(value.checksCommand(for: place))
                }
                try await store.configure(value.defaultsCommand(for: place))
            }
            // Keep controls bound to the committed values during the read-back.
            committed = true
            reset(value)
            do {
                reset(try await store.api.settings(for: place))
                saved = true
            } catch {
                failure = "Saved. Reopen settings to refresh the values."
            }
        } catch { failure = error.localizedDescription + " Check the values and try again." }
    }
}

struct ThinkingPicker: View {
    @Binding var level: String
    let levels: [String]
    let inherited: String?

    var body: some View {
        Picker("Thinking", selection: $level) {
            if !levels.contains(level) {
                Text("Unsupported · " + AgentSettings.label(level)).tag(level).disabled(true)
            }
            ForEach(levels, id: \.self) { choice in
                if choice.isEmpty {
                    Text("Inherit · " + AgentSettings.label((inherited?.isEmpty == false ? inherited : nil) ?? "default")).tag(choice)
                } else {
                    Text(AgentSettings.label(choice)).tag(choice)
                }
            }
        }
    }
}
