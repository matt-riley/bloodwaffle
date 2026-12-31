import SwiftUI
import WaffleCore

struct PlanControls: View {
    let store: WorkspaceStore
    let state: Snapshot
    var body: some View {
        if !state.status.isEmpty && !(state.current?.running == true && state.status == "Planning · Read-only tools") {
            Label(state.status, systemImage: "info.circle").font(.callout).foregroundStyle(.secondary)
        }
        if state.actions.contains(where: { $0.op != "compose" }) {
            ViewThatFits {
                HStack { controls }
                VStack(alignment: .leading) { controls }
            }
            .controlSize(.small)
            .disabled(store.busy || store.offline != nil || store.waitingForRevision)
        }
    }

    @ViewBuilder private var controls: some View {
        if let plan = state.planDocument, let open = state.actions.first(where: { $0.op == "open" }) {
            Button("Review plan · v\(plan.version)", systemImage: "list.bullet.clipboard") {
                store.openPlan(open)
            }
            .fixtureTarget("reviewPlan")
            .disabled(store.planPane != nil)
        } else {
            PlanReviewButton(store: store, source: state)
            ForEach(state.actions.filter { $0.op == "open" || $0.op == "cancel-plan" }, id: \.op) { action in
                Button(action.label) { Task { await store.planAction(action) } }
            }
        }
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
                if !widget {
                    Text(verbatim: place.name).font(.title2.bold()).lineLimit(1).accessibilityAddTraits(.isHeader)
                }
                Text(widget ? "Source v\(place.version)" : "v\(place.version)").monospacedDigit().foregroundStyle(Reading.secondary)
                Spacer()
                if widget {
                    Button("History", systemImage: "clock.arrow.circlepath") { history = true }
                        .disabled(store.offline != nil)
                    Toggle("Source", isOn: $source).toggleStyle(.button)
                }
                if place.canEditSource {
                    Button("Edit", systemImage: "pencil", action: edit)
                        .keyboardShortcut("e").disabled(store.busy || store.offline != nil)
                }
            }
            if !widget {
                Picker("Document pane", selection: $source) {
                    Text("Preview").tag(false)
                    Text("Source").tag(true)
                }
                .pickerStyle(.segmented).labelsHidden()
                .accessibilityLabel("Document pane")
                Button(history ? "Close history" : "History", systemImage: "clock.arrow.circlepath") { history.toggle() }
                    .disabled(store.offline != nil && !history)
                PlanControls(store: store, state: state)
            }
        }
        .padding(.horizontal, 18).padding(.vertical, 10)
        .sheet(isPresented: Binding(get: { widget && history }, set: { history = $0 })) {
            HistoryView(store: store, place: place)
        }
        Divider()
        if widget && source {
            WidgetSource(text: state.text)
        } else if widget {
            WidgetView(store: store, state: state)
        } else if history {
            HistoryView(store: store, place: place, inline: true)
        } else if state.text.isEmpty {
            VStack(alignment: .leading, spacing: 12) {
                Text("This document is empty.").foregroundStyle(Reading.secondary)
                if place.canEditSource {
                    Button("Start writing", action: edit).disabled(store.busy || store.offline != nil)
                }
            }.padding(24).frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
        } else if source {
            SourceText(text: state.text, label: "Source v\(place.version)")
        } else {
            DocumentPreview(text: state.text)
        }
    }

    private func edit() {
        guard store.canNavigate, !store.busy, store.offline == nil,
              store.detail?.current?.id == place.id, place.canEditSource else { return }
        store.editor = DocumentDraft(id: place.id, kind: widget ? .widget : .document,
                                     version: place.version, name: place.name, text: state.text)
    }
}

struct DocumentPreview: View {
    let text: String
    var body: some View {
        ScrollView {
            MarkdownText(source: text, document: true)
                .frame(maxWidth: .infinity, alignment: .leading).padding(24)
        }
        .accessibilityLabel("Preview")
        .background(Reading.canvas)
    }
}

struct SourceText: View {
    let text: String
    var label = "Source"

    var body: some View {
        EditorTextView(text: .constant(text), vim: false, mode: .constant(""), focusOnOpen: false,
                       readOnly: true, markdown: true, label: label)
    }
}

struct HistoryView: View {
    let store: WorkspaceStore
    let place: Place
    var inline = false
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
                if !inline { Text(current?.name ?? "History").font(.headline).lineLimit(1) }
                Spacer()
                if !versions.isEmpty, let item = current {
                    Picker("Revision", selection: Binding(get: { version ?? item.version }, set: { version = $0 })) {
                        ForEach(versions.reversed(), id: \.version) { edition in
                            let date = Date(timeIntervalSince1970: Double(edition.time) / 1000)
                            Text("v\(edition.version) · \(date.formatted())").tag(edition.version)
                        }
                    }.monospacedDigit().disabled(saving)
                }
                if !inline { Button("Done") { dismiss() }.keyboardShortcut(.cancelAction).disabled(saving) }
            }
            if current == nil { ContentUnavailableView("Item unavailable", systemImage: "lock") }
            else if let text {
                if place.kind == "widget" { WidgetSource(text: text) }
                else { SourceText(text: text, label: "History v\(version ?? current?.version ?? 0)") }
            }
            else if failure == nil { ProgressView(); Spacer() }
            if let failure { Text(failure).foregroundStyle(.red).textSelection(.enabled) }
            if let item = current, item.canEditSource, let text, let version, version < item.version, !store.editing {
                HStack {
                    Text("Current revision is v\(item.version)").monospacedDigit().foregroundStyle(.secondary)
                    Spacer()
                    Button("Restore as new revision…") {
                        restore = Restore(version: version, target: item.version, text: text)
                        confirming = true
                    }.disabled(store.busy || store.waitingForRevision || saving || store.offline != nil)
                }
            }
        }
        .padding(inline ? 8 : 20).frame(width: inline ? nil : 640, height: inline ? nil : 480)
        .interactiveDismissDisabled(saving)
        .alert("Restore an earlier revision?", isPresented: $confirming, presenting: restore) { selection in
            Button("Cancel", role: .cancel) {}
            Button("Restore as new revision") {
                saving = true
                Task {
                    defer { saving = false }
                    do {
                        version = try await store.restoreRevision(id: place.id, from: selection.version,
                                                                  current: selection.target, text: selection.text)
                        failure = nil
                    } catch { failure = "Could not confirm the restore. Reopen History to check the latest revision." }
                }
            }
        } message: { selection in
            Text("Copy v\(selection.version) of “\(place.name)” into a new revision after v\(selection.target). All intervening revisions stay in History.")
            if place.kind == "widget" {
                Text("Shared data stays in place. Browser participants can run the restored code.")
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
                if !Task.isCancelled { failure = "Could not load history. Reopen History to try again." }
            }
        }
    }
}
