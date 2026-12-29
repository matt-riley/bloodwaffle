import SwiftUI
import GhosttyTerminal

struct TerminalPane: View {
    let store: WorkspaceStore
    let session: TerminalSession

    var body: some View {
        VStack(spacing: 0) {
            HStack {
                Label("Terminal", systemImage: "terminal").font(.headline)
                Text(verbatim: session.folder).lineLimit(1).truncationMode(.middle)
                    .foregroundStyle(.secondary).help(session.folder)
                Spacer()
                if session.ended {
                    Text("Exited").foregroundStyle(.secondary)
                    Button("Restart") { store.openTerminal() }.disabled(store.offline != nil)
                } else if session.retry > 0 {
                    Label("Retrying \(session.retry) of 3", systemImage: "arrow.clockwise")
                        .foregroundStyle(.secondary)
                } else if !session.connected {
                    ProgressView().controlSize(.small)
                }
                Button { store.closeTerminal() } label: { Image(systemName: "xmark") }
                    .buttonStyle(.borderless).help("Close shell").accessibilityLabel("Close shell")
            }.padding(.horizontal, 14).frame(height: 34)
            if let failure = session.failure {
                Label(failure, systemImage: "exclamationmark.triangle")
                    .foregroundStyle(.secondary).padding(6)
            }
            GhosttySurface(session: session)
                .frame(maxWidth: .infinity, maxHeight: .infinity)
                .padding(6).background(Color(nsColor: .textBackgroundColor))
        }
        .frame(minHeight: 135, idealHeight: 240)
    }
}

// Configure host-managed I/O before creating the surface. Ghostty's default
// backend would start a second shell outside Blood's PTY lifecycle.
private struct GhosttySurface: View {
    let session: TerminalSession
    @StateObject private var terminal: TerminalViewState

    init(session: TerminalSession) {
        self.session = session
        _terminal = StateObject(wrappedValue: Self.makeTerminal(for: session))
    }

    private static func makeTerminal(for session: TerminalSession) -> TerminalViewState {
        let transport = InMemoryTerminalSession(
            write: { [weak session] bytes in
                DispatchQueue.main.async { session?.send(String(decoding: bytes, as: UTF8.self)) }
            },
            resize: { [weak session] viewport in
                DispatchQueue.main.async {
                    session?.resize(columns: Int(viewport.columns), rows: Int(viewport.rows))
                }
            },
            suppressesPixelOnlyResizes: true
        )
        let terminal = TerminalViewState(configSource: .generated("clipboard-read = deny\nclipboard-write = deny"))
        terminal.configuration = TerminalSurfaceOptions(backend: .inMemory(transport), fontSize: 13)
        session.output = { transport.receive($0) }
        return terminal
    }

    var body: some View {
        TerminalSurfaceView(context: terminal)
            .onAppear {
                session.start()
                terminal.requestFocus()
            }
    }
}
