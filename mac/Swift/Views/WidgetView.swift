import SwiftUI
import WaffleCore

struct NewWidgetMenu: View {
    let store: WorkspaceStore
    let parent: Place

    var body: some View {
        Menu("New Widget", systemImage: "square.grid.2x2") {
            Button("Shared Checklist…") { create(Checklist.html) }
            Button("Custom HTML…") { create("") }
        }
        .disabled(!store.canNavigate || store.busy || store.offline != nil)
    }

    private func create(_ text: String) {
        guard store.canNavigate, !store.busy, store.offline == nil, let place = store.detail?.current,
              place.id == parent.id, place.canCreateDocument else { return }
        store.editor = DocumentDraft(id: parent.id, kind: .widget, text: text)
    }
}

struct WidgetSource: View {
    let text: String

    var body: some View {
        EditorTextView(text: .constant(text), vim: false, mode: .constant(""), focusOnOpen: false,
                       path: "widget.html", readOnly: true)
            .id(Data(text.utf8))
    }
}

struct WidgetView: View {
    let store: WorkspaceStore
    let state: Snapshot

    var body: some View {
        if let context = store.checklistContext, let data = state.data, let version = state.dataVersion {
            ChecklistView(store: store, state: state, context: context, data: data, version: version)
                .id(context)
        } else {
            BrowserWidget(store: store, reason: "Choose Source to inspect the HTML. Open the web client to run it in a sandbox.")
        }
    }
}

private struct BrowserWidget: View {
    let store: WorkspaceStore
    let reason: String

    var body: some View {
        ContentUnavailableView {
            Label("HTML widget", systemImage: "chevron.left.forwardslash.chevron.right")
        } description: {
            Text(reason)
        } actions: {
            Button("Open web client", systemImage: "arrow.up.forward.app") { Task { await store.openBrowser() } }
                .disabled(store.busy || store.offline != nil)
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
    }
}

private struct ChecklistView: View {
    let store: WorkspaceStore
    let state: Snapshot
    let context: Checklist.Context
    let data: String
    let version: UInt64

    @Environment(\.appearsActive) private var active
    @State private var list: Checklist?
    @State private var loaded: UInt64?
    @State private var input = ""
    @State private var addition: Checklist.Change?
    @State private var failure: String?
    @State private var pending: [String: Bool] = [:]
    @State private var adding = false
    @State private var queue: [Checklist.Change] = []
    @State private var operation: Task<Void, Never>?

    private var unavailable: Bool {
        store.offline != nil || (store.busy && operation == nil) || !store.canNavigate
    }

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 12) {
                if let list {
                    Text("Shared checklist").font(.title2.bold())
                    if !state.people.isEmpty, store.offline == nil {
                        Text("Viewing · " + state.people.map(\.name).joined(separator: ", "))
                            .font(.callout).foregroundStyle(Reading.secondary)
                    }
                    HStack {
                        TextField("Add a task", text: $input).textFieldStyle(.roundedBorder)
                            .accessibilityLabel("Add a task").onSubmit(add).onChange(of: input) { addition = nil }
                        Button(adding ? "Adding…" : "Add", action: add).buttonStyle(.borderedProminent)
                            .disabled(adding || input.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
                    }
                    if let failure {
                        Text(verbatim: failure).foregroundStyle(Reading.danger).textSelection(.enabled)
                    }
                    if list.items.isEmpty {
                        Text("No tasks yet. Add the first task to share it with everyone who has access.")
                            .foregroundStyle(Reading.secondary).readingProse()
                    } else {
                        LazyVStack(alignment: .leading, spacing: 0) {
                            ForEach(list.items) { item in
                                let done = pending[item.id] ?? item.done
                                Divider()
                                Toggle(isOn: Binding(get: { done }, set: { submit(.set(item, $0)) })) {
                                    HStack {
                                        Text(verbatim: item.name).strikethrough(done)
                                            .foregroundStyle(done ? Reading.secondary : Reading.text)
                                            .readingProse().fixedSize(horizontal: false, vertical: true)
                                        Spacer(minLength: 0)
                                        if pending[item.id] != nil {
                                            Text("Saving…").font(.callout).foregroundStyle(Reading.running)
                                        }
                                    }
                                    .frame(minHeight: 44)
                                    .contentShape(Rectangle())
                                }
                                .toggleStyle(.checkbox)
                                .accessibilityLabel(Text(verbatim: item.name))
                                .disabled(pending[item.id] != nil)
                            }
                            Divider()
                        }
                    }
                    Text("Shared data v\(version) · Visible to everyone with access")
                        .font(.caption).foregroundStyle(Reading.secondary)
                } else if loaded == version {
                    BrowserWidget(store: store, reason: "This checklist contains custom data. Open the web client to inspect it.")
                } else { ProgressView() }
            }
            .padding(24)
            .frame(maxWidth: 720, alignment: .leading)
            .frame(maxWidth: .infinity)
        }
        .foregroundStyle(Reading.text)
        .background(Reading.canvas)
        .disabled(unavailable)
        .task(id: version) {
            list = try? Checklist(data: data)
            loaded = version
        }
        .onChange(of: active) { if !active { operation?.cancel() } }
        .onDisappear { operation?.cancel() }
    }

    private func add() {
        guard !adding, !input.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else { return }
        let edit = addition ?? Checklist.Change.adding(input)
        addition = edit
        submit(edit)
    }

    private func submit(_ edit: Checklist.Change) {
        guard active, !unavailable, loaded == version, let window = NSApp.keyWindow,
              window.attachedSheet == nil else { return }
        switch edit {
        case .add:
            adding = true
        case .set(let item, let done):
            guard pending[item.id] == nil else { return }
            pending[item.id] = done
        }
        failure = nil
        queue.append(edit)
        guard operation == nil else { return }
        operation = Task {
            defer {
                operation = nil
                pending.removeAll()
                adding = false
                queue.removeAll()
            }
            while !queue.isEmpty, !Task.isCancelled {
                let next = queue.removeFirst()
                let item: Checklist.Item
                switch next {
                case .set(let task, _): item = task
                case .add(let task): item = task
                }
                do {
                    try await store.changeChecklist(next, in: context) { [weak window] in
                        NSApp.isActive && window?.isKeyWindow == true && window?.attachedSheet == nil
                    }
                    if case .add = next, input.trimmingCharacters(in: .whitespacesAndNewlines) == item.name {
                        input = ""
                        addition = nil
                    }
                    AccessibilityNotification.Announcement("Saved " + item.name).post()
                } catch {
                    if Task.isCancelled { return }
                    let message = "Could not save " + item.name + ". " + error.localizedDescription
                    failure = message
                    AccessibilityNotification.Announcement(message).post()
                }
                pending[item.id] = nil
                if case .add = next { adding = false }
            }
        }
    }
}
