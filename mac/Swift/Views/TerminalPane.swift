import SwiftUI
import GhosttyTerminal
import WaffleCore

struct TerminalPane: View {
    let store: WorkspaceStore
    @Bindable var session: TerminalSession
    @StateObject private var terminal: TerminalViewState
    @Environment(\.colorScheme) private var colorScheme

    init(store: WorkspaceStore, session: TerminalSession) {
        self.store = store
        self.session = session
        _terminal = StateObject(wrappedValue: Self.makeTerminal(for: session))
    }

    private var size: Int { Int(terminal.fontSize ?? 13) }

    private func zoom(_ points: Int) {
        _ = terminal.performBindingAction("set_font_size:\(min(26, max(10, points)))")
        terminal.requestFocus()
    }

    private var controls: some View {
        HStack(spacing: 8) {
            Button("Return to Work", systemImage: "arrow.uturn.backward") { store.returnFromTerminal() }
                .labelStyle(.iconOnly).help("Return to Work (⌃\u{60})")
            HStack(spacing: 5) {
                Button("Smaller", systemImage: "minus") { zoom(size - 1) }
                    .labelStyle(.iconOnly).disabled(size <= 10).help("Decrease terminal text")
                Button("\(size)") { zoom(13) }.monospacedDigit()
                    .accessibilityLabel("Reset terminal text, now \(size) points").fixtureTarget("terminalSize-\(size)")
                Button("Larger", systemImage: "plus") { zoom(size + 1) }
                    .labelStyle(.iconOnly).disabled(size >= 26).help("Increase terminal text")
                    .fixtureTarget("terminalLarger")
            }.controlSize(.small)
            Button(session.maximised ? "Restore terminal" : "Maximise terminal",
                   systemImage: session.maximised ? "arrow.down.right.and.arrow.up.left" : "arrow.up.left.and.arrow.down.right") {
                session.maximised.toggle()
                terminal.requestFocus()
            }
            .labelStyle(.iconOnly).fixtureTarget("terminalMaximise")
            .help(session.maximised ? "Restore terminal" : "Maximise terminal")
            if session.ended {
                Button("Restart") { store.openTerminal() }.disabled(store.offline != nil)
                Button("Close", systemImage: "xmark") { store.closeTerminal() }.labelStyle(.iconOnly)
            } else {
                Button("End shell…") { session.confirmEnd = true }.fixtureTarget("terminalEnd")
            }
        }
        .buttonStyle(.borderless)
    }

    private var heading: some View {
        HStack(spacing: 6) {
            Label("Terminal", systemImage: "terminal").font(.headline).fixedSize()
            Text(verbatim: session.folder).lineLimit(1).truncationMode(.middle)
                .foregroundStyle(.secondary).help(session.folder)
            Spacer(minLength: 0)
            Text(session.status).foregroundStyle(.secondary).fixedSize()
        }
    }

    var body: some View {
        VStack(spacing: 0) {
            ViewThatFits(in: .horizontal) {
                HStack(spacing: 14) { heading; controls }
                VStack(alignment: .leading, spacing: 6) { heading; controls }
            }
            .padding(.horizontal, 12).padding(.vertical, 7)
            if let failure = session.failure {
                ScrollView {
                    Label(failure, systemImage: "exclamationmark.triangle")
                        .textSelection(.enabled).frame(maxWidth: .infinity, alignment: .leading)
                }.frame(maxHeight: 52).padding(.horizontal, 12).padding(.bottom, 6)
            }
            TerminalSurfaceView(context: terminal)
                .frame(maxWidth: .infinity, maxHeight: .infinity)
                .background(Color(terminal.backgroundColor))
                .accessibilityElement(children: .contain)
                .accessibilityLabel("Terminal in " + session.folder)
                .accessibilityValue(session.status)
                .accessibilityAction(named: "Focus Terminal") { terminal.requestFocus() }
                .fixtureTarget("terminalSurface")
        }
        .onAppear {
            session.start()
            terminal.requestFocus()
        }
        .onChange(of: colorScheme, initial: true) { terminal.adopt(colorScheme: colorScheme) }
        .onChange(of: terminal.isFocused) { session.focused = terminal.isFocused }
        .onChange(of: session.focusRequest) { terminal.requestFocus() }
        .onChange(of: session.status) { AccessibilityNotification.Announcement("Terminal. " + session.status).post() }
        .alert("End shell?", isPresented: $session.confirmEnd) {
            Button("Cancel", role: .cancel) { terminal.requestFocus() }.keyboardShortcut(.cancelAction)
            Button("End shell", role: .destructive) {
                if store.terminal === session { store.closeTerminal() }
            }
        } message: {
            Text("This stops running jobs in \(session.folder) and discards pending input. Return to Work to leave the shell running.")
        }
    }

    // Configure host-managed I/O before creating the surface. Changing
    // configuration to zoom would discard the running terminal's scrollback.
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
        let terminal = TerminalViewState(
            configSource: .generated("clipboard-read = deny\nclipboard-write = deny"),
            theme: TerminalTheme(light: colors(dark: false), dark: colors(dark: true)),
            terminalConfiguration: TerminalConfiguration().fontSize(13).backgroundOpacity(1)
                .windowPaddingX(8).windowPaddingY(8).cursorStyleBlink(false).minimumContrast(4.5)
        )
        terminal.configuration = TerminalSurfaceOptions(backend: .inMemory(transport), fontSize: 13)
        session.output = { transport.receive($0) }
        return terminal
    }

    private static func colors(dark: Bool) -> TerminalConfiguration {
        let background = dark ? "1B161B" : "FCF9F5"
        let foreground = dark ? "FAF3EF" : "271A21"
        let colors = dark
            ? ["8E828D", "FF8797", "78D5A3", "EFC36C", "8BBDFF", "D2A4ED", "71D6DB", "E5DCE1",
               "A99FA9", "FFADBC", "A1EFBF", "FFE199", "B0D1FF", "ECC2FF", "A3F4F4", "FFFFFF"]
            : ["211A20", "A4213B", "14603A", "79510B", "23558C", "734089", "026166", "776C74",
               "534651", "C02844", "00744C", "925E00", "1867B1", "9244A4", "00767A", "62585D"]
        return TerminalConfiguration { builder in
            builder.withForeground(foreground)
            builder.withBackground(background)
            builder.withCursorColor(foreground)
            builder.withCursorText(background)
            builder.withSelectionForeground(foreground)
            builder.withSelectionBackground(dark ? "543755" : "F8D9CB")
            for (index, color) in colors.enumerated() { builder.withPalette(index, color: "#" + color) }
        }
    }
}

struct TerminalDivider: View {
    let session: TerminalSession
    let height: CGFloat
    @State private var start: CGFloat?
    @FocusState private var focused: Bool
    private var limit: CGFloat { session.maximumDockHeight(in: height) }
    private func move(_ size: CGFloat) { session.preferredHeight = min(limit, max(140, size)) }

    var body: some View {
        Divider().frame(height: 1)
            .overlay {
                Rectangle().fill(focused ? Color.accentColor : .clear)
                    .frame(height: focused ? 3 : 8).contentShape(Rectangle())
                    .gesture(DragGesture(minimumDistance: 1, coordinateSpace: .global)
                        .onChanged { gesture in
                            if start == nil { start = session.dockHeight(in: height) }
                            move((start ?? 220) - gesture.translation.height)
                        }.onEnded { _ in start = nil })
            }
            .focusable().focused($focused)
            .onKeyPress(.upArrow) { move(session.dockHeight(in: height) + 8); return .handled }
            .onKeyPress(.downArrow) { move(session.dockHeight(in: height) - 8); return .handled }
            .accessibilityRepresentation {
                Slider(value: Binding(get: { session.dockHeight(in: height) }, set: { move($0) }), in: 140...limit) {
                    Text("Terminal height")
                }
                .accessibilityValue("\(Int(session.dockHeight(in: height))) points")
            }
    }
}
