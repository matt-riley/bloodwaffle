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
            BrowserWidget(store: store, reason: "This widget uses custom HTML. Inspect its source here or run it in the browser sandbox.")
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
    @State private var operation: Task<Void, Never>?

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            if let list {
                HStack {
                    Label("Shared checklist", systemImage: "checklist").font(.headline)
                    Spacer()
                    Text("\(list.items.filter(\.done).count) of \(list.items.count) done")
                        .monospacedDigit().foregroundStyle(.secondary)
                }
                if !state.people.isEmpty, store.offline == nil {
                    let names = state.people.map(\.name).joined(separator: ", ")
                    Label(names, systemImage: "person.2").lineLimit(1).help(names)
                        .font(.callout).foregroundStyle(.secondary)
                }
                HStack {
                    TextField("Add a task", text: $input).textFieldStyle(.roundedBorder)
                        .onSubmit(add).onChange(of: input) { addition = nil }
                    Button("Add", action: add).buttonStyle(.borderedProminent)
                        .disabled(input.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
                }
                if let failure {
                    Text(verbatim: failure).foregroundStyle(.red).textSelection(.enabled)
                }
                if list.items.isEmpty {
                    ContentUnavailableView("No tasks yet", systemImage: "checklist",
                                           description: Text("Everyone with access can add and check off tasks."))
                } else {
                    List(list.items) { item in
                        Toggle(isOn: Binding(get: { item.done }, set: { submit(.set(item, $0)) })) {
                            Text(verbatim: item.name).strikethrough(item.done)
                                .foregroundStyle(item.done ? .secondary : .primary)
                                .fixedSize(horizontal: false, vertical: true)
                        }.toggleStyle(.checkbox).padding(.vertical, 4)
                    }.listStyle(.inset)
                }
                Text("Shared data v\(version) · Visible to everyone with access")
                    .font(.caption).foregroundStyle(.secondary)
            } else if loaded == version {
                BrowserWidget(store: store, reason: "This checklist contains custom data. Open the web client to inspect it.")
            } else { ProgressView().frame(maxWidth: .infinity, maxHeight: .infinity) }
        }
        .padding(18)
        .disabled(operation != nil || store.busy || store.offline != nil || loaded != version)
        .task(id: version) {
            list = try? Checklist(data: data)
            loaded = version
        }
        .onChange(of: active) { if !active { operation?.cancel() } }
        .onDisappear { operation?.cancel() }
    }

    private func add() {
        guard !input.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else { return }
        let edit = addition ?? Checklist.Change.adding(input)
        addition = edit
        submit(edit)
    }

    private func submit(_ edit: Checklist.Change) {
        guard active, operation == nil, loaded == version, let window = NSApp.keyWindow,
              window.attachedSheet == nil else { return }
        failure = nil
        operation = Task {
            defer { operation = nil }
            do {
                try await store.changeChecklist(edit, in: context) { [weak window] in
                    NSApp.isActive && window?.isKeyWindow == true && window?.attachedSheet == nil
                }
                if case .add = edit { input = ""; addition = nil }
            } catch {
                if !Task.isCancelled { failure = error.localizedDescription }
            }
        }
    }
}
