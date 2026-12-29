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
            .disabled(store.busy || store.offline != nil)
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

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            HStack {
                Text("v\(place.version)").monospacedDigit().foregroundStyle(.secondary)
                Button("History", systemImage: "clock.arrow.circlepath") { history = true }
                    .disabled(store.offline != nil)
                Spacer()
                Toggle("Source", isOn: $source).toggleStyle(.button)
                if place.canEditDocument {
                    Button("Edit", systemImage: "pencil") {
                        store.editor = DocumentDraft(id: place.id, version: place.version, name: place.name, text: state.text)
                    }.keyboardShortcut("e").disabled(store.busy)
                }
            }
            PlanControls(store: store, state: state)
        }
        .padding(.horizontal, 18).padding(.vertical, 10)
        .sheet(isPresented: $history) { HistoryView(api: store.api, place: place) }
        Divider()
        if source {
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

private struct HistoryView: View {
    let api: WorkspaceAPI
    let place: Place
    @Environment(\.dismiss) private var dismiss
    @State private var version: UInt64?
    @State private var versions: [DocumentHistory.Edition] = []
    @State private var text: String?
    @State private var failure: String?

    var body: some View {
        VStack(spacing: 14) {
            HStack {
                Text(place.name).font(.headline).lineLimit(1)
                Spacer()
                if !versions.isEmpty {
                    Picker("Version", selection: Binding(get: { version ?? place.version }, set: { version = $0 })) {
                        ForEach(versions.reversed(), id: \.version) { edition in
                            let date = Date(timeIntervalSince1970: Double(edition.time) / 1000)
                            Text("v\(edition.version) · \(date.formatted())").tag(edition.version)
                        }
                    }.fixedSize()
                }
                Button("Done") { dismiss() }.keyboardShortcut(.cancelAction)
            }
            if let text { SourceText(text: text) }
            else if let failure { Text(failure); Spacer() }
            else { ProgressView(); Spacer() }
        }
        .padding(20).frame(width: 640, height: 480)
        .task(id: version ?? place.version) {
            failure = nil
            text = nil
            do {
                let result = try await api.history(id: place.id, version: version ?? place.version)
                guard !Task.isCancelled else { return }
                versions = result.versions
                text = result.text
            } catch {
                if !Task.isCancelled { failure = error.localizedDescription }
            }
        }
    }
}
