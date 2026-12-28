import SwiftUI
import UniformTypeIdentifiers

struct AgentEditor: View {
    let store: WorkspaceStore
    let place: Place
    let page: SettingsPage
    @Binding var dirty: Bool
    @State private var original: AgentSettings?
    @State private var edited: AgentSettings?
    @State private var failure: String?
    @State private var saved = false
    @State private var saving = false
    @State private var picking = false
    @State private var lines = ""
    @State private var bytes = ""

    private var changed: Bool {
        guard let original, let edited else { return false }
        return original != edited || lines != String(original.coding.maxLines) || bytes != String(original.coding.maxBytes)
    }

    var body: some View {
        VStack(spacing: 0) {
            if let original {
                let value = Binding(get: { edited ?? original }, set: { edited = $0 })
                Form {
                    if page == .defaults { defaults(value) }
                    else { tools(value.coding) }
                }
                .formStyle(.grouped)
                if changed || failure != nil || saved {
                    HStack {
                        if let failure {
                            Text(failure).font(.callout).foregroundStyle(.red).fixedSize(horizontal: false, vertical: true)
                        } else if saved && !changed {
                            Label("Saved", systemImage: "checkmark.circle").foregroundStyle(.secondary)
                        } else {
                            Text("Save or revert to switch sections.").foregroundStyle(.secondary)
                        }
                        Spacer()
                        if changed {
                            Button("Revert") { reset(original) }
                            Button("Save") { Task { await save() } }
                                .keyboardShortcut(.defaultAction).disabled(!store.canConfigure)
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
            dirty = changed
            if changed { saved = false }
        }
    }

    @ViewBuilder private func defaults(_ value: Binding<AgentSettings>) -> some View {
        let models = store.snapshot?.models ?? []
        let model = value.wrappedValue.model
        Section {
            Picker("Default model", selection: value.model) {
                Text(place.id == 1 ? "Server default" : "Inherit").tag("")
                if !model.isEmpty && !models.contains(model) {
                    Text("Unavailable · " + model).tag(model).disabled(true)
                }
                ForEach(models, id: \.self) { Text($0).tag($0) }
            }
            Picker("Thinking", selection: value.thinking) {
                ForEach(AgentSettings.levels, id: \.self) {
                    Text($0.isEmpty ? "Inherit" : $0.capitalized).tag($0)
                }
            }
        } footer: {
            Text(place.id == 1 ? "These defaults apply unless a space or session overrides them." :
                "Inherited values come from the nearest parent with a default.")
        }

        if place.kind == "project" {
            Section {
                HStack {
                    TextField("Project folder", text: Binding(get: { value.wrappedValue.folder },
                        set: { value.folder.wrappedValue = $0; value.trusted.wrappedValue = false }), prompt: Text("Inherit"))
                    Button("Choose…") { picking = true }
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

        Section {
            TextEditor(text: value.instructions).font(.body).frame(minHeight: 80)
                .accessibilityLabel("Instructions")
        } header: {
            Text("Instructions")
        } footer: {
            Text("The agent uses these alongside inherited instructions on its next turn.")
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
                Toggle("Ask before writes, edits and commands", isOn: policy.confirm)
            } footer: {
                Text("These controls apply to the agent. Bash can access files outside the project. Some actions always require approval or are blocked.")
            }.disabled(!enabled)
            Section("Tool output limits") {
                TextField("Maximum lines", text: $lines)
                TextField("Maximum bytes", text: $bytes)
            }.disabled(!enabled)
        }
    }

    private func reset(_ settings: AgentSettings) {
        edited = settings
        original = settings
        lines = String(settings.coding.maxLines)
        bytes = String(settings.coding.maxBytes)
        failure = nil
        saved = false
        dirty = false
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
        defer { saving = false }
        do {
            if page == .tools {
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
                try await store.configure(value.defaultsCommand(for: place))
            }
            // Keep controls bound to the committed values during the read-back.
            reset(value)
            do {
                reset(try await store.api.settings(for: place))
                saved = true
            } catch {
                failure = "Saved. Reopen settings to refresh the values."
            }
        } catch { failure = error.localizedDescription }
    }
}
