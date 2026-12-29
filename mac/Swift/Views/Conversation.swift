import SwiftUI

struct Conversation: View {
    let store: WorkspaceStore
    let state: Snapshot
    let place: Place
    @State private var follow = true
    @State private var scrolling = false

    var body: some View {
        if place.kind == "document" {
            DocumentView(store: store, state: state, place: place)
        } else if place.kind == "widget" {
            ContentUnavailableView {
                Label("HTML widget", systemImage: place.icon)
            } description: {
                Text("Interactive widgets run in the web client.")
            } actions: {
                Button("Open web client") { Task { await store.openBrowser() } }
            }
        } else {
            if state.events.isEmpty && !place.running {
                VStack(spacing: 10) {
                    Image(nsImage: NSApp.applicationIconImage).resizable().frame(width: 62, height: 62)
                    Text(place.isSpace ? "Start a session" : "Start the conversation")
                        .font(.title2.bold())
                    Text(place.isSpace ? "Your first message creates a session in \(place.name)." : "Messages are visible to everyone in this session.")
                        .foregroundStyle(.secondary).multilineTextAlignment(.center)
                }
                .padding(24).frame(maxWidth: .infinity, maxHeight: .infinity)
            } else {
                ScrollViewReader { proxy in
                    ScrollView {
                        LazyVStack(alignment: .leading, spacing: 22) {
                            ForEach(state.events) { entry in
                                EntryView(store: store, state: state, entry: entry)
                            }
                            if place.running {
                                VStack(alignment: .leading, spacing: 10) {
                                    HStack {
                                        if state.pendingDecision != nil {
                                            Label("Waiting for review", systemImage: "pause.circle")
                                        } else {
                                            ProgressView().controlSize(.small)
                                            Text(state.live.tool.isEmpty ? "Working…" : state.live.tool).font(.headline)
                                        }
                                    }
                                    if !state.live.partial.isEmpty {
                                        Text(verbatim: state.live.partial).textSelection(.enabled)
                                    }
                                    if !state.live.progress.isEmpty {
                                        CodeSection(title: "Live output", text: state.live.progress)
                                    }
                                }
                            }
                            Color.clear.frame(height: 1).id("latest")
                        }.padding(.horizontal, 24).padding(.top, 22).padding(.bottom, 8)
                    }
                    .defaultScrollAnchor(.bottom, for: .initialOffset)
                    .onScrollGeometryChange(for: Bool.self) { g in
                        g.contentSize.height - g.visibleRect.maxY < 90
                    } action: { _, nearEnd in
                        // A large streamed chunk can grow the view by a full
                        // screen. Only a reader's scroll turns following off.
                        if scrolling || nearEnd { follow = nearEnd }
                    }
                    .onScrollPhaseChange { _, phase, context in
                        scrolling = phase != .idle && phase != .animating
                        if scrolling || phase == .idle {
                            follow = context.geometry.contentSize.height - context.geometry.visibleRect.maxY < 90
                        }
                    }
                    .onChange(of: state.revision) {
                        if follow && !scrolling { proxy.scrollTo("latest", anchor: .bottom) }
                    }
                    .overlay(alignment: .bottomTrailing) {
                        if !follow {
                            Button { follow = true; proxy.scrollTo("latest", anchor: .bottom) } label: {
                                Label("Latest", systemImage: "arrow.down")
                            }.padding(12)
                        }
                    }
                }
            }
            if let decision = state.pendingDecision {
                ApprovalPrompt(store: store, state: state, decision: decision).id(decision.id)
            }
            if place.canWrite {
                Composer(store: store, state: state, place: place)
            } else {
                PlanControls(store: store, state: state)
                Label("Read only", systemImage: "lock").foregroundStyle(.secondary).padding()
            }
        }
    }
}

private struct EntryView: View {
    let store: WorkspaceStore
    let state: Snapshot
    let entry: Entry

    var body: some View {
        if entry.kind == "tool" || entry.kind == "tool-error" {
            ToolCallView(entry: entry)
        } else {
            HStack(alignment: .top, spacing: 10) {
                if entry.author == 0 {
                    Image(nsImage: NSApp.applicationIconImage).resizable().frame(width: 27, height: 27)
                } else {
                    Text(String(entry.name.prefix(1)).uppercased()).font(.headline)
                        .frame(width: 26, height: 26).background(.quaternary, in: Circle())
                }
                VStack(alignment: .leading, spacing: 6) {
                    HStack(alignment: .firstTextBaseline) {
                        Text(entry.name).font(.headline)
                        if entry.kind != "assistant" && entry.kind != "message" {
                            Text(entry.kind.replacingOccurrences(of: "_", with: " ").capitalized)
                                .font(.caption).foregroundStyle(.secondary)
                        }
                        Spacer()
                        Text(entry.date, style: .time).font(.caption).foregroundStyle(.secondary)
                            .help(entry.date.formatted())
                    }
                    if entry.kind == "assistant" {
                        MarkdownText(source: entry.text)
                    } else {
                        Text(verbatim: entry.text).textSelection(.enabled)
                            .foregroundStyle(entry.kind == "error" ? Color.red : Color.primary)
                    }
                    if entry.kind == "request" && state.canReview {
                        HStack {
                            Button("Decline", role: .destructive) { review(false) }
                            Button("Run request") { review(true) }
                                .disabled(state.current?.running == true || state.models.isEmpty)
                        }
                        .disabled(store.busy || store.offline != nil)
                    }
                    if entry.kind == "prompt" && !entry.detail.isEmpty {
                        Text(entry.detail).font(.caption).foregroundStyle(.secondary)
                    }
                }
            }
            .contextMenu {
                Button("Copy message") {
                    NSPasteboard.general.clearContents()
                    NSPasteboard.general.setString(entry.text, forType: .string)
                }
            }
        }
    }
    private func review(_ run: Bool) {
        Task { await store.reviewRequest(in: state.selected, event: entry.id, run: run) }
    }
}

// Preserve line breaks and fenced code. Never render server HTML or load remote images.
struct MarkdownText: View {
    let source: String

    private var content: AttributedString {
        var output = AttributedString()
        var fenced = false
        for line in source.components(separatedBy: "\n") {
            if line.hasPrefix("~~~") || line.hasPrefix(String(repeating: "\u{60}", count: 3)) {
                fenced.toggle()
                continue
            }
            if !output.characters.isEmpty { output += AttributedString("\n") }
            if fenced {
                var code = AttributedString(line)
                code.font = .system(.callout, design: .monospaced)
                output += code
            } else {
                let heading = line.prefix { $0 == "#" }.count
                let title = (1...6).contains(heading) && line.dropFirst(heading).first == " "
                let body = title ? String(line.dropFirst(heading + 1)) : line
                var value = (try? AttributedString(markdown: body, options: .init(
                    interpretedSyntax: .inlineOnlyPreservingWhitespace))) ?? AttributedString(body)
                if title { value.font = heading == 1 ? .title2.bold() : .headline }
                output += value
            }
        }
        return output
    }

    var body: some View {
        Text(content).textSelection(.enabled).lineSpacing(3)
            .environment(\.openURL, OpenURLAction { url in
                ["http", "https", "mailto"].contains(url.scheme?.lowercased()) ? .systemAction : .discarded
            })
    }
}
