import SwiftUI

struct PlanControls: View {
    let store: WorkspaceStore
    let state: Snapshot
    var focus: () -> Void = {}
    @State private var review: Review?

    private struct Review: Identifiable {
        let action: PlanAction
        let text: String
        var id: UInt64 { action.subject }
    }

    var body: some View {
        if !state.status.isEmpty {
            Label(state.status, systemImage: "info.circle").font(.callout).foregroundStyle(.secondary)
        }
        if !state.actions.isEmpty {
            ViewThatFits {
                HStack { controls }
                VStack(alignment: .leading) { controls }
            }
            .controlSize(.small)
            .disabled(store.busy || store.offline != nil || store.waitingForRevision)
            .sheet(item: $review) { item in
                VStack(alignment: .leading, spacing: 14) {
                    Text("Implement plan v\(item.action.version)?").font(.title2.bold())
                    Text("The agent will receive this exact text and use the session’s normal tool permissions.")
                    SourceText(text: item.text)
                    let current = store.detail?.actions.contains(item.action) == true &&
                        store.detail?.text.utf8.elementsEqual(item.text.utf8) == true
                    if !current {
                        Label("The plan changed. Close this review and check the latest version.",
                              systemImage: "exclamationmark.triangle")
                    }
                    HStack {
                        Spacer()
                        Button("Cancel") { review = nil }.keyboardShortcut(.cancelAction)
                        Button(item.action.label) {
                            review = nil
                            Task { await store.planAction(item.action, reviewedText: item.text) }
                        }
                        .buttonStyle(.borderedProminent)
                        .disabled(!current || store.busy || store.offline != nil)
                    }
                }
                .padding(20).frame(width: 650, height: 510)
            }
        }
    }

    @ViewBuilder private var controls: some View {
        ForEach(state.actions, id: \.op) { action in
            switch action.op {
            case "compose":
                if store.draft?.plan != action || store.draft?.audience != .agent {
                    Button(action.label, systemImage: "list.bullet.clipboard") {
                        store.composePlan(action)
                        focus()
                    }.disabled(state.models.isEmpty)
                }
            case "approve-plan":
                Button(action.label) { review = Review(action: action, text: state.text) }
                    .buttonStyle(.borderedProminent)
            case "open", "cancel-plan":
                Button(action.label) { Task { await store.planAction(action) } }
            default: EmptyView()
            }
        }.fixedSize()
    }
}

struct DocumentView: View {
    let store: WorkspaceStore
    let state: Snapshot
    let place: Place
    @State private var history = false
    @State private var source = false
    private var widget: Bool { place.kind == "widget" }

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            HStack {
                Text(widget ? "Source v\(place.version)" : "v\(place.version)").monospacedDigit().foregroundStyle(.secondary)
                Button("History", systemImage: "clock.arrow.circlepath") { history = true }
                    .disabled(store.offline != nil)
                Spacer()
                Toggle("Source", isOn: $source).toggleStyle(.button)
                if place.canEditSource {
                    Button("Edit", systemImage: "pencil") {
                        store.editor = DocumentDraft(id: place.id, kind: widget ? .widget : .document,
                                                     version: place.version, name: place.name, text: state.text)
                    }.keyboardShortcut("e").disabled(store.busy)
                }
            }
            if !widget { PlanControls(store: store, state: state) }
        }
        .padding(.horizontal, 18).padding(.vertical, 10)
        .sheet(isPresented: $history) { HistoryView(store: store, place: place) }
        Divider()
        if widget && source {
            WidgetSource(text: state.text)
        } else if widget {
            WidgetView(store: store, state: state)
        } else if source {
            SourceText(text: state.text)
        } else {
            ScrollView {
                MarkdownText(source: state.text)
                    .frame(maxWidth: .infinity, alignment: .leading).padding(24)
            }
        }
    }
}

struct SourceText: View {
    let text: String
    var body: some View {
        ScrollView {
            Text(verbatim: text).font(.system(.body, design: .monospaced)).textSelection(.enabled)
                .frame(maxWidth: .infinity, alignment: .leading).padding(12)
        }.background(.background)
    }
}

struct HistoryView: View {
    let store: WorkspaceStore
    let place: Place
    @Environment(\.dismiss) private var dismiss
    @State private var version: UInt64?
    @State private var versions: [DocumentHistory.Edition] = []
    @State private var text: String?
    @State private var failure: String?
    @State private var confirming = false
    @State private var restore: Restore?
    @State private var saving = false

    private struct Restore {
        let version, target: UInt64
        let text: String
    }

    private var current: Place? {
        guard let item = store.detail?.current, item.id == place.id, item.active else { return nil }
        return item
    }

    var body: some View {
        VStack(spacing: 14) {
            HStack {
                Text(current?.name ?? "History").font(.headline).lineLimit(1)
                Spacer()
                if !versions.isEmpty, let item = current {
                    Picker("Version", selection: Binding(get: { version ?? item.version }, set: { version = $0 })) {
                        ForEach(versions.reversed(), id: \.version) { edition in
                            let date = Date(timeIntervalSince1970: Double(edition.time) / 1000)
                            Text("v\(edition.version) · \(date.formatted())").tag(edition.version)
                        }
                    }.fixedSize().disabled(saving)
                }
                Button("Done") { dismiss() }.keyboardShortcut(.cancelAction).disabled(saving)
            }
            if current == nil { ContentUnavailableView("Item unavailable", systemImage: "lock") }
            else if let text {
                if place.kind == "widget" { WidgetSource(text: text) }
                else { SourceText(text: text) }
            }
            else if failure == nil { ProgressView(); Spacer() }
            if let failure { Text(failure).foregroundStyle(.red).textSelection(.enabled) }
            if let item = current, item.canEditSource, let text, let version, version < item.version {
                HStack {
                    Text("Current revision is v\(item.version)").foregroundStyle(.secondary)
                    Spacer()
                    Button("Restore as New Revision…") {
                        restore = Restore(version: version, target: item.version, text: text)
                        confirming = true
                    }.disabled(store.busy || store.waitingForRevision || saving || store.offline != nil)
                }
            }
        }
        .padding(20).frame(width: 640, height: 480)
        .interactiveDismissDisabled(saving)
        .alert("Restore an earlier revision?", isPresented: $confirming, presenting: restore) { selection in
            Button("Cancel", role: .cancel) {}
            Button("Restore as New Revision") {
                saving = true
                Task {
                    defer { saving = false }
                    do {
                        version = try await store.restoreRevision(id: place.id, from: selection.version,
                                                                  current: selection.target, text: selection.text)
                        failure = nil
                    } catch { failure = error.localizedDescription }
                }
            }
        } message: { selection in
            Text("Copy v\(selection.version) of “\(place.name)” into a new revision after v\(selection.target). All intervening versions stay in History.")
            if place.kind == "widget" {
                Text("Shared data stays at its current version. Browser participants can run the restored code.")
            } else { Text("This won’t approve or run a plan.") }
        }
        .task(id: [version ?? 0, current?.version ?? 0]) {
            failure = nil
            text = nil
            guard let item = current else { return }
            do {
                let result = try await store.api.history(id: item.id, version: version ?? item.version)
                guard !Task.isCancelled, current?.id == item.id else { return }
                versions = result.versions
                text = result.text
            } catch {
                if !Task.isCancelled { failure = error.localizedDescription }
            }
        }
    }
}
