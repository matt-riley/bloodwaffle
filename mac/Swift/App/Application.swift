import AppKit
import SwiftUI
import WaffleCore

#if compiler(>=6.3)
@c(waffle_window)
#else
@_cdecl("waffle_window")
#endif
public func waffleWindow(_ bytes: UnsafePointer<UInt8>?, _ count: UInt, _ smoke: Int32, _ owner: Int32) -> Int32 {
    guard Thread.isMainThread, let bytes, count <= 4096,
          let link = String(bytes: UnsafeBufferPointer(start: bytes, count: Int(count)), encoding: .utf8),
          let api = WorkspaceAPI(link: link) else {
        if owner != 0 { ServerQuit.abortLaunch() }
        return 1
    }
    return MainActor.assumeIsolated {
        if smoke != 0 { Application.report("Desktop starting AppKit") }
        let app = NSApplication.shared
        let host = Application(api: api, mode: smoke, owner: owner != 0)
        app.setActivationPolicy(host.hidden ? .accessory : .regular)
        app.delegate = host
        app.run()
        app.delegate = nil
        return host.status
    }
}

@MainActor
private final class WorkspaceWindow: NSWindow {
    weak var store: WorkspaceStore?
    var workspaceToolbar: WorkspaceToolbar?
    var enteringFullScreen = false

    func recordFrame() {
        guard let store, store.api.localOwner, (store.snapshot?.who ?? 1) == 1,
              !enteringFullScreen, !styleMask.contains(.fullScreen), store.windowFrame != frame else { return }
        store.windowFrame = frame
        store.workspaceChanged?()
    }

    func fitToScreens(_ position: NSRect) {
        guard !enteringFullScreen, !styleMask.contains(.fullScreen),
              let visible = WorkspaceGeometry.restoredFrame(position, screens: NSScreen.screens.map(\.visibleFrame)),
              frame != visible else { return }
        setFrame(visible, display: true)
    }

    // Untargeted menu items travel through the focused control first.
    // The app delegate also handles a widget sheet and offscreen smoke tests.
    @objc func command(_ item: NSMenuItem) {
        guard let app = delegate as? Application, app.activeWindow === self else { return }
        app.command(item)
    }

    @objc func setConversationTextSize(_ item: NSMenuItem) {
        guard let app = delegate as? Application, app.activeWindow === self else { return }
        app.setConversationTextSize(item)
    }

    override func validateMenuItem(_ item: NSMenuItem) -> Bool {
        if item.action == #selector(command(_:)) || item.action == #selector(setConversationTextSize(_:)) {
            guard let app = delegate as? Application, app.activeWindow === self else { return false }
            return app.validateMenuItem(item)
        }
        return super.validateMenuItem(item)
    }

    override func swipe(with event: NSEvent) {
        guard isKeyWindow, attachedSheet == nil, NSApp.modalWindow == nil, let store,
              abs(event.deltaX) > abs(event.deltaY) else { super.swipe(with: event); return }
        let command: WorkspaceCommand = event.deltaX > 0 ? .back : .forward
        command.perform(in: store)
    }
}

@MainActor
private final class Application: NSObject, NSApplicationDelegate, NSWindowDelegate, NSMenuItemValidation {
    let api: WorkspaceAPI
    private let mode: Int32
    private let serverQuit: ServerQuit
    private var replyingToQuit = false
    var smoke: Bool { mode != 0 }
    // A loginwindow test needs the same foreground application policy as
    // a normal launch. Other automated tests leave the desktop undisturbed.
    var hidden: Bool { smoke && !(mode == 3 && CommandLine.arguments.contains("--show-window")) }
    var status: Int32 = 1
    private var windows: [NSWindow: WorkspaceStore] = [:]
    private var nextWindowNumber = 1
    private var ready = false
    private var stopping = false
    private var cleanupStarted = false
    private var launchTask: Task<Void, Never>?
    private var savingToQuit = false
    private var checkpoint: Task<Void, Never>?
    private let archive = WorkspaceArchive.local
    private lazy var messages = ConversationArchive(directory: archive.url.deletingLastPathComponent())
    private var cleanup: [Task<Void, Never>] = []

    init(api: WorkspaceAPI, mode: Int32, owner: Bool) {
        self.api = api
        self.mode = mode
        var choices = (ProcessInfo.processInfo.environment["BLOODWAFFLE_SMOKE_CHOICES"] ?? "").split(separator: ",")
        serverQuit = ServerQuit(owner: owner) { alert in
            if mode == 0 { return alert.runModal() }
            let retry = alert.buttons.count == 2
            let choice = choices.isEmpty ? (retry ? "stop" : "keep") : String(choices.removeFirst())
            Self.report(alert.buttons[0].title)
            Self.report("Desktop choice " + choice)
            if retry { return choice == "retry" ? .alertFirstButtonReturn : .alertSecondButtonReturn }
            if choice == "cancel" { return .alertSecondButtonReturn }
            return choice == "stop" ? .alertThirdButtonReturn : .alertFirstButtonReturn
        }
    }

    fileprivate static func report(_ message: String) {
        FileHandle.standardOutput.write(Data((message + "\n").utf8))
    }

    func applicationDidFinishLaunching(_ notification: Notification) {
        if smoke { Self.report("Desktop signing in") }
        installMenus()
        if mode == 2 { listenForTestCommands() }
        launchTask = Task { [self] in
            defer { launchTask = nil }
            do {
                try await api.signIn()
                guard !stopping, !Task.isCancelled else { return }
                StartupReport.record(.ready)
                ready = true
                if !smoke {
                    let resume = archive.restore()
                    let restored = messages.addingOrphans(to: resume.windows)
                    if restored.isEmpty { newWindow() }
                    // Order back-to-front so the previously focused window wins.
                    for window in restored.reversed() { openWindow(restoring: window) }
                    if let warning = resume.warning, let first = orderedWindows.first {
                        windows[first]?.restoreNotice = warning
                    }
                    status = 0
                    NSApp.activate(ignoringOtherApps: true)
                    return
                }
                Self.report("Desktop signed in, opening workspace")
                newWindow()
                guard let (window, store) = windows.first else { stop(); return }
                for _ in 0..<640 {
                    guard !stopping, !Task.isCancelled else { return }
                    if let state = store.detail, !state.rows.isEmpty, state.current != nil {
                        window.contentView?.layoutSubtreeIfNeeded()
                        if let view = window.contentView, !view.bounds.isEmpty, !view.subviews.isEmpty {
                            status = 0
                            break
                        }
                    }
                    if store.offline != nil { break }
                    try await Task.sleep(for: .milliseconds(25))
                }
                if status != 0 { Self.report(store.offline ?? "The native workspace did not load.") }
                else { Self.report("Desktop workspace loaded") }
                if status == 0, mode == 1,
                   let scenario = ProcessInfo.processInfo.environment["BLOODWAFFLE_SMOKE_INTERACTION"] {
                    status = 1
                    do {
                        try await BundleInteraction(window: window, store: store).run(scenario) {
                            smokeAnswers = [.discard, .cancel]
                            return !windowShouldClose(window) && smokeAnswers.isEmpty && windows[window] === store
                        }
                        status = 0
                        Self.report("Desktop interaction passed " + scenario)
                    } catch ClientError.rejected(let message) {
                        Self.report("Desktop interaction failed. " + message)
                    }
                } else if status == 0, mode == 1, ProcessInfo.processInfo.environment["BLOODWAFFLE_SMOKE_NAVIGATION"] == "1" {
                    status = 1
                    try await verifyCommands(store)
                    status = 0
                    Self.report("Desktop View menu passed")
                }
                guard status == 0, mode == 2 || mode == 3 else { stop(); return }
                Self.report("Desktop ready")
            } catch {
                guard !stopping, !Task.isCancelled else { return }
                StartupReport.record(.signIn)
                if smoke { print("Desktop sign-in failed") }
                else { NSAlert(error: error).runModal() }
                stop()
            }
        }
    }

    // Install before sign-in so a fixture can exercise a quit during launch.
    private func listenForTestCommands() {
        let handle: @MainActor @Sendable (String) -> Void = { [weak self] command in
            if command == "close" { self?.orderedWindows.first?.performClose(nil) }
            else { NSApp.terminate(nil) }
        }
        DispatchQueue.global().async {
            while let command = readLine() {
                DispatchQueue.main.async { handle(command) }
            }
        }
    }

    @objc private func newWindow() {
        if let source = commandTarget {
            guard !source.closed, !source.reviewingClose else { return }
            openWindow(restoring: nil, connection: WorkspaceConnection(api: source.api, destination: source.selection))
        } else if windows.isEmpty || smoke && NSApp.keyWindow == nil { openWindow(restoring: nil) }
    }

    private func openWindow(restoring windowState: RestoredWindow?, connection: WorkspaceConnection? = nil) {
        guard ready, !savingToQuit, !stopping else { return }
        let endpoint = connection?.api ?? api
        let persistent = !smoke && endpoint === api
        let store = WorkspaceStore(api: endpoint, restoring: windowState?.layout, recovery: persistent ? archive.drafts : nil,
                                   drafts: windowState?.drafts ?? [], messages: persistent ? messages : nil)
        store.accountWindows = { [weak self] in self.map { Array($0.windows.values) } ?? [] }
        store.openConnection = { [weak self] session in self?.openWindow(restoring: nil, connection: session) }
        store.recoveryChanged = { [weak self] in
            self?.windows.values.forEach { $0.updateConversationRecovery() }
        }
        store.workspaceChanged = { [weak self] in self?.scheduleCheckpoint() }
        store.otherGitDrafts = { [weak self, weak store] folder in
            self?.windows.values.contains { other in
                other !== store && other.fileEditor?.tabs.contains {
                    $0.base.folder.utf8.elementsEqual(folder.utf8) && $0.dirty
                } == true
            } == true
        }
        let window = WorkspaceWindow(contentRect: NSRect(x: 0, y: 0, width: 1190, height: 780),
                              styleMask: [.titled, .closable, .miniaturizable, .resizable],
                              backing: .buffered, defer: false)
        window.isReleasedWhenClosed = false
        window.store = store
        store.window = window
        window.workspaceToolbar = WorkspaceToolbar(window: window, store: store, number: nextWindowNumber)
        nextWindowNumber += 1
        window.contentView = NSHostingView(rootView: WorkspaceView(store: store))
        window.minSize = WorkspaceGeometry.minimumWindow
        if let saved = store.windowFrame,
           let restored = WorkspaceGeometry.restoredFrame(saved, screens: NSScreen.screens.map(\.visibleFrame)) {
            window.setFrame(restored, display: true)
        } else {
            window.center()
            if let previous = NSApp.keyWindow {
                window.cascadeTopLeft(from: NSPoint(x: previous.frame.minX + 22, y: previous.frame.maxY - 22))
            }
            window.fitToScreens(window.frame)
        }
        window.delegate = self
        windows[window] = store
        window.workspaceToolbar?.resize()
        window.recordFrame()
        if !hidden { window.makeKeyAndOrderFront(nil) }
        updatePolling(window)
        if let id = connection?.destination, id != 0 { store.openAccepted(id) }
        else { store.refresh() }
    }

    private var orderedWindows: [NSWindow] {
        let visible = NSApp.orderedWindows.filter { windows[$0] != nil }
        return visible + windows.keys.filter { !visible.contains($0) }
    }

    private func scheduleCheckpoint() {
        guard ready, !smoke else { return }
        checkpoint?.cancel()
        checkpoint = Task { [weak self] in
            do { try await Task.sleep(for: .milliseconds(500)) } catch { return }
            self?.saveLayout()
        }
    }

    @discardableResult
    private func saveLayout() -> Bool {
        guard ready, !smoke, !windows.isEmpty else { return true }
        do {
            let layouts = orderedWindows.compactMap { window -> WindowLayout? in
                guard let store = windows[window], store.api === api, !store.expired else { return nil }
                return store.windowLayout
            }
            if !layouts.isEmpty { try archive.save(layouts) }
            return true
        } catch {
            return false
        }
    }

    func applicationDidBecomeActive(_ notification: Notification) {
        guard ready, !smoke else { return }
        for window in windows.keys { updatePolling(window) }
        for store in windows.values where store.fileEditor != nil {
            Task { await store.fileEditor?.checkFiles(store) }
        }
    }

    func applicationDidResignActive(_ notification: Notification) {
        for window in windows.keys { updatePolling(window) }
        saveLayout()
    }

    func windowDidResize(_ notification: Notification) {
        guard let window = notification.object as? WorkspaceWindow else { return }
        window.workspaceToolbar?.resize()
        window.recordFrame()
    }

    func windowDidMove(_ notification: Notification) {
        (notification.object as? WorkspaceWindow)?.recordFrame()
    }

    func windowWillEnterFullScreen(_ notification: Notification) {
        (notification.object as? WorkspaceWindow)?.enteringFullScreen = true
    }

    func windowDidExitFullScreen(_ notification: Notification) {
        guard let window = notification.object as? WorkspaceWindow else { return }
        window.enteringFullScreen = false
        window.fitToScreens(window.frame)
        window.recordFrame()
    }

    func windowDidFailToEnterFullScreen(_ window: NSWindow) {
        (window as? WorkspaceWindow)?.enteringFullScreen = false
    }

    func applicationDidChangeScreenParameters(_ notification: Notification) {
        for case let window as WorkspaceWindow in windows.keys {
            window.fitToScreens(window.frame)
        }
    }

    func windowDidChangeOcclusionState(_ notification: Notification) {
        if let window = notification.object as? NSWindow { updatePolling(window) }
    }

    private func updatePolling(_ window: NSWindow) {
        guard !smoke else { return }
        windows[window]?.setVisible(NSApp.isActive && window.occlusionState.contains(.visible))
    }

    func windowShouldClose(_ sender: NSWindow) -> Bool {
        reviewClosing(window: sender)
    }

    func windowWillClose(_ notification: Notification) {
        guard let window = notification.object as? NSWindow else { return }
        if windows.count == 1 { saveLayout() }
        if let task = windows.removeValue(forKey: window)?.close() { cleanup.append(task) }
        if windows.isEmpty { stop() } else { scheduleCheckpoint() }
    }

    func applicationShouldTerminate(_ sender: NSApplication) -> NSApplication.TerminateReply {
        if smoke {
            // kAEQuitReason ('why?') distinguishes loginwindow logout from
            // an ordinary app quit in disposable-session test logs.
            let reason = NSAppleEventManager.shared().currentAppleEvent?
                .paramDescriptor(forKeyword: 0x7768793F)?.enumCodeValue ?? 0
            Self.report("Desktop quit callback (reason " + String(reason, radix: 16) + ")")
        }
        if replyingToQuit { return .terminateLater }
        guard !savingToQuit, !stopping else { return .terminateCancel }
        requestQuit()
        guard stopping || savingToQuit else {
            if smoke { Self.report("Desktop cancelled termination") }
            return .terminateCancel
        }
        replyingToQuit = true
        return .terminateLater
    }

    func applicationWillTerminate(_ notification: Notification) {
        if smoke { Self.report("Desktop approved termination") }
    }

    // AppKit may decline terminate: before asking the delegate when an
    // editor sheet is attached. Review those buffers from the menu directly.
    @objc private func quitFromMenu() {
        if windows.values.contains(where: \.editing) { requestQuit() }
        else { NSApp.terminate(nil) }
    }

    private func requestQuit() {
        _ = reviewClosing(window: nil)
    }

    private var smokeAnswers: [CloseReview.Choice] = []

    private func ask(_ item: CloseReview.Question) -> CloseReview.Choice {
        if smoke { return smokeAnswers.isEmpty ? .cancel : smokeAnswers.removeFirst() }
        let alert = NSAlert()
        alert.messageText = item.kind == .messages ? "Keep unsent messages?" : "Save changes to “\(item.name)”?"
        var detail = "Window \(item.window) · \(item.workspace)\n\n"
        var answers: [CloseReview.Choice] = []
        func button(_ title: String, _ choice: CloseReview.Choice) {
            let button = alert.addButton(withTitle: title)
            if choice == .cancel { button.keyEquivalent = "\u{1b}" }
            if choice == .discard { button.hasDestructiveAction = true }
            answers.append(choice)
        }
        if item.kind == .commit {
            alert.messageText = "Discard commit messages?"
            detail += "Closing this window removes its unsaved commit messages for all projects. Cancel to continue editing."
        } else if item.kind == .messages {
            if item.canKeep { button("Keep Drafts", .keep) }
            detail += item.canKeep ? "Your private drafts can reopen on this Mac." :
                "Some drafts are only in memory. Cancel to continue editing or copy them before closing."
            detail += " Nothing will be sent. Discard removes all unsent messages in this window."
        } else {
            if item.canKeep { button("Keep Draft", .keep) }
            button("Save", .save)
            detail += item.kind == .document ? "Saving writes a shared document revision." :
                item.kind == .widget ? "Saving publishes new widget source. Shared data is kept separately." :
                "Saving writes the project file. Discard also deletes its recovery copy."
        }
        button("Cancel", .cancel)
        button("Discard", .discard)
        alert.informativeText = detail
        let index = alert.runModal().rawValue - NSApplication.ModalResponse.alertFirstButtonReturn.rawValue
        return answers.indices.contains(index) ? answers[index] : .cancel
    }

    private func explain(_ message: String) {
        if smoke { Self.report(message); return }
        let alert = NSAlert()
        alert.messageText = "The workspace is still open."
        alert.informativeText = message
        alert.runModal()
    }

    private func blocksClose(_ window: NSWindow) -> Bool {
        windows[window]?.closeBlocked == true || window.attachedSheet?.attachedSheet != nil
    }

    private func reviewClosing(window: NSWindow?) -> Bool {
        guard !savingToQuit, !stopping else { return false }
        let targets = window.map { [$0] } ?? orderedWindows
        let stores = targets.compactMap { windows[$0] }
        guard stores.count == targets.count else { return false }
        if let blocked = targets.first(where: { blocksClose($0) }) {
            blocked.makeKeyAndOrderFront(nil)
            explain("Finish the current operation or finish the open review or settings changes before trying again.")
            return false
        }
        savingToQuit = true
        guard let review = CloseReview(stores, choose: ask) else { savingToQuit = false; return false }
        if !review.needsSave {
            defer { savingToQuit = false }
            return complete(review, window: window)
        }
        stores.forEach { $0.reviewingClose = true }
        Task {
            defer {
                savingToQuit = false
                stores.forEach { $0.reviewingClose = false }
                if !stopping && replyingToQuit {
                    replyingToQuit = false
                    NSApp.reply(toApplicationShouldTerminate: false)
                }
            }
            do {
                try await review.save()
                if complete(review, window: window) { window?.close() }
            } catch { explain(error.localizedDescription) }
        }
        return false
    }

    private func complete(_ review: CloseReview, window: NSWindow?) -> Bool {
        if (window == nil || windows.count == 1) && !saveLayout() {
            let prompt = NSAlert()
            prompt.messageText = "Couldn’t save the workspace layout."
            prompt.informativeText = "Check disk space and permissions. If you quit now, the latest tabs and positions may not reopen."
            prompt.addButton(withTitle: "Cancel")
            prompt.addButton(withTitle: "Quit Anyway")
            guard prompt.runModal() == .alertSecondButtonReturn else { return false }
        }
        guard serverQuit.confirm(remainingWindows: window == nil ? 0 : windows.count - 1) else { return false }
        do { try review.finish() }
        catch { explain(error.localizedDescription); return false }
        if window == nil { stop() }
        return true
    }

    // Drain terminal sessions before asking Blood to detach or reap its server.
    private func stop() {
        guard !stopping else { return }
        stopping = true
        launchTask?.cancel()
        checkpoint?.cancel()
        ready = false
        for store in windows.values {
            if let task = store.close() { cleanup.append(task) }
        }
        guard !cleanup.isEmpty else {
            // Let the delegate return .terminateLater before replying.
            RunLoop.main.perform(inModes: [.modalPanel, .default]) {
                MainActor.assumeIsolated { self.finish() }
            }
            return
        }
        // An attached server outlives this app. Give it a chance to reap PTYs
        // without holding up Quit indefinitely if the server is unreachable.
        Task {
            for task in cleanup { await task.value }
            finish()
        }
        Task {
            try? await Task.sleep(for: .seconds(2))
            finish()
        }
    }

    private func finish() {
        guard stopping, !cleanupStarted else { return }
        cleanupStarted = true
        if smoke { Self.report("Desktop requesting server cleanup") }
        serverQuit.begin { [self] in
            if smoke { Self.report("Desktop server cleanup complete") }
            if replyingToQuit { NSApp.reply(toApplicationShouldTerminate: true) }
            else { stopRunLoop() }
        }
    }

    private func stopRunLoop() {
        NSApp.stop(nil)
        if let event = NSEvent.otherEvent(with: .applicationDefined, location: .zero, modifierFlags: [],
            timestamp: 0, windowNumber: 0, context: nil, subtype: 0, data1: 0, data2: 0) {
            NSApp.postEvent(event, atStart: true)
        }
    }

    @objc private func showSettings() {
        guard let store = settingsTarget, !store.closed, !store.reviewingClose else { return }
        store.openSettings()
    }

    private var settingsTarget: WorkspaceStore? {
        if let key = activeWindow, key.sheetParent == nil, key.attachedSheet == nil,
           let store = windows.values.first(where: { $0.settings?.window === key }) {
            return store
        }
        return commandTarget
    }

    @objc private func joinWorkspace() {
        guard let store = commandTarget, !store.busy, !store.closed, !store.reviewingClose else { return }
        store.showJoin = true
    }

    @objc private func closeTabOrWindow() {
        guard let key = activeWindow, canClose(key) else { return }
        if let store = widgetTarget ?? commandTarget, store.editorFocused || store.editor != nil {
            store.closeTabRequest += 1
        } else {
            key.performClose(nil)
        }
    }

    private func canClose(_ key: NSWindow) -> Bool {
        if let store = widgetTarget ?? commandTarget { return !store.closeBlocked && !store.reviewingClose }
        guard let store = settingsTarget, let settings = store.settings, settings.window === key else { return false }
        return !store.busy && !settings.blocked
    }

    fileprivate var activeWindow: NSWindow? {
        guard !savingToQuit, !stopping, NSApp.modalWindow == nil else { return nil }
        // Only the single-window archive test runs without a key window.
        let key = NSApp.keyWindow ?? (mode == 1 && windows.count == 1 ? windows.keys.first : nil)
        guard let key, (key.firstResponder as? NSTextInputClient)?.hasMarkedText() != true else { return nil }
        return key
    }

    private var widgetTarget: WorkspaceStore? {
        guard let key = activeWindow, let parent = key.sheetParent, key.attachedSheet == nil,
              parent.attachedSheet === key, let store = windows[parent], store.editor?.isWidget == true else { return nil }
        return store
    }

    private var commandTarget: WorkspaceStore? {
        guard let window = activeWindow, window.sheetParent == nil, window.attachedSheet == nil else { return nil }
        return windows[window]
    }

    func validateMenuItem(_ item: NSMenuItem) -> Bool {
        if item.action == #selector(quitFromMenu) {
            return !savingToQuit && !stopping && !windows.keys.contains { blocksClose($0) }
        }
        guard ready, !savingToQuit, !stopping else { return false }
        if item.action == #selector(newWindow) {
            return windows.isEmpty || commandTarget?.closed == false && commandTarget?.reviewingClose == false
        }
        if item.action == #selector(closeTabOrWindow) {
            return activeWindow.map(canClose) == true
        }
        if item.action == #selector(setConversationTextSize(_:)) {
            let store = commandTarget
            item.state = store?.conversationTextSize.rawValue == item.tag ? .on : .off
            return store?.canUseWorkSurface == true && store?.detail?.current != nil && store?.terminal?.maximised != true
        }
        if item.action == #selector(showSettings) {
            guard let store = settingsTarget else { return false }
            return store.snapshot != nil && !store.closed && !store.reviewingClose
        }
        if item.action == #selector(joinWorkspace) {
            guard let store = commandTarget else { return false }
            return !store.busy && !store.closed && !store.reviewingClose
        }
        guard item.action == #selector(command(_:)) else { return true }
        guard let action = WorkspaceCommand(rawValue: item.tag) else { return false }
        let store = action == .save ? widgetTarget ?? commandTarget : commandTarget
        item.title = store.map { action.label(in: $0) } ?? action.shortcut.title
        guard let store else { return false }
        return action.enabled(in: store)
    }

    @objc func command(_ item: NSMenuItem) {
        guard validateMenuItem(item), let action = WorkspaceCommand(rawValue: item.tag),
              let store = widgetTarget ?? commandTarget else { return }
        action.perform(in: store)
    }

    @objc func setConversationTextSize(_ item: NSMenuItem) {
        guard validateMenuItem(item), let store = commandTarget,
              let size = ConversationTextSize(rawValue: item.tag) else { return }
        store.conversationTextSize = size
    }

    // Exercise the real AppKit menu targets in the extracted application.
    private func verifyCommands(_ store: WorkspaceStore) async throws {
        guard let menu = NSApp.mainMenu?.item(withTitle: "View")?.submenu, let state = store.detail,
              let home = state.home?.id, let other = state.rows.first(where: { $0.active && $0.id != home }) else {
            throw ClientError.rejected("Workspace commands are unavailable.")
        }
        func invoke(_ action: WorkspaceCommand) throws {
            guard let window = store.window, let item = menu.items.first(where: {
                $0.tag == action.rawValue && $0.action == #selector(command(_:))
            }),
                  item.keyEquivalent == action.shortcut.key, item.keyEquivalentModifierMask == action.modifiers,
                  item.target == nil, let selector = item.action, window.validateMenuItem(item),
                  window.firstResponder?.tryToPerform(selector, with: item) == true else {
                throw ClientError.rejected("Couldn’t dispatch \(action.shortcut.title).")
            }
        }
        func wait(_ id: UInt64) async throws {
            for _ in 0..<120 {
                if store.detail?.selected == id { return }
                try await Task.sleep(for: .milliseconds(50))
            }
            throw ClientError.rejected("Workspace navigation did not finish.")
        }
        guard let window = store.window, let file = NSApp.mainMenu?.item(withTitle: "File")?.submenu,
              let save = file.item(withTitle: "Save"), save.target == nil, !window.validateMenuItem(save),
              let branches = menu.item(withTitle: "Branches & Sync"), !window.validateMenuItem(branches),
              let sidebar = menu.item(withTitle: "Toggle Sidebar"), let selector = sidebar.action else {
            throw ClientError.rejected("Unavailable commands must start disabled.")
        }
        let editor = NSTextView(frame: .zero)
        window.contentView?.addSubview(editor)
        guard window.makeFirstResponder(editor) else { throw ClientError.malformed }
        editor.setMarkedText("試", selectedRange: NSRange(location: 1, length: 0), replacementRange: NSRange(location: 0, length: 0))
        guard editor.hasMarkedText(), !window.validateMenuItem(sidebar) else { throw ClientError.malformed }
        _ = editor.tryToPerform(selector, with: sidebar)
        guard store.sidebarVisible, editor.hasMarkedText() else { throw ClientError.malformed }
        editor.unmarkText()
        editor.removeFromSuperview()
        guard let join = file.item(withTitle: "Open Workspace Link…"),
              join.keyEquivalent == "o", let action = join.action, !store.showJoin,
              NSApp.sendAction(action, to: join.target, from: join), store.showJoin else {
            throw ClientError.rejected("Couldn’t open the workspace link sheet.")
        }
        store.showJoin = false
        try invoke(.sidebar)
        guard !store.sidebarVisible else { throw ClientError.malformed }
        try invoke(.sidebar)
        store.select(other.id)
        try await wait(other.id)
        try invoke(.back)
        try await wait(state.selected)
        try invoke(.forward)
        try await wait(other.id)
        try invoke(.home)
        try await wait(home)
        try invoke(.reload)

        newWindow()
        guard let second = windows.first(where: { $0.value !== store }) else { throw ClientError.malformed }
        second.value.select(home)
        for _ in 0..<120 {
            if second.value.detail?.selected == home { break }
            try await Task.sleep(for: .milliseconds(50))
        }
        guard let page = second.value.detail, page.selected == home else { throw ClientError.malformed }
        guard let first = store.window, let menu = NSApp.windowsMenu else { throw ClientError.malformed }
        // AppKit only adds ordered windows to its Window menu.
        for window in [first, second.key] {
            window.alphaValue = 0
            window.ignoresMouseEvents = true
            window.orderBack(nil)
        }
        defer { first.orderOut(nil) }
        func checkWindows(edited: Bool) async throws {
            for _ in 0..<120 {
                menu.update()
                if !first.isDocumentEdited, second.key.isDocumentEdited == edited,
                   first.title != second.key.title, first.title.contains(page.current?.name ?? ""),
                   second.key.title.contains(page.current?.name ?? ""),
                   [first, second.key].allSatisfy({ window in
                       menu.items.contains {
                           $0.target === window && $0.title == window.title && $0.action == #selector(NSWindow.makeKeyAndOrderFront(_:))
                       }
                   }), !second.key.title.contains("Do not") { return }
                try await Task.sleep(for: .milliseconds(25))
            }
            throw ClientError.rejected("The Window menu did not reflect the title or unsaved work of each window.")
        }
        try await checkWindows(edited: false)
        second.value.draft?.text = "Do not send this message"
        second.value.editor = DocumentDraft(id: page.selected, name: "Do not save")
        try await checkWindows(edited: true)
        smokeAnswers = [.discard, .cancel]
        quitFromMenu()
        guard !stopping, windows.count == 2, second.value.hasUnsent, second.value.editor?.dirty == true,
              smokeAnswers.isEmpty else { throw ClientError.malformed }
        try await checkWindows(edited: true)
        second.value.editor = nil
        second.value.discardComposer()
        try await checkWindows(edited: false)
        second.value.draft?.text = "Do not send this message"
        second.value.editor = DocumentDraft(id: page.selected, name: "Do not save")
        smokeAnswers = [.discard, .discard]
        guard windowShouldClose(second.key), !second.value.hasUnsent, smokeAnswers.isEmpty else {
            throw ClientError.malformed
        }
        second.key.close()
        guard windows.count == 1 else { throw ClientError.malformed }
        Self.report("Desktop cancelled quit and reviewed a second window")
    }

    private func installMenus() {
        let bar = NSMenu()
        func menu(_ title: String) -> NSMenu {
            let item = NSMenuItem(title: title, action: nil, keyEquivalent: "")
            let menu = NSMenu(title: title)
            bar.addItem(item)
            item.submenu = menu
            return menu
        }
        let app = menu("Bloodwaffle")
        app.addItem(withTitle: "About Bloodwaffle", action: #selector(NSApplication.orderFrontStandardAboutPanel(_:)), keyEquivalent: "")
        app.addItem(.separator())
        app.addItem(withTitle: "Settings…", action: #selector(showSettings), keyEquivalent: ",")
        app.addItem(.separator())
        app.addItem(withTitle: "Hide Bloodwaffle", action: #selector(NSApplication.hide(_:)), keyEquivalent: "h")
        app.addItem(withTitle: "Quit Bloodwaffle", action: #selector(quitFromMenu), keyEquivalent: "q").target = self
        let file = menu("File")
        file.addItem(withTitle: "New Window", action: #selector(newWindow), keyEquivalent: "n").target = self
        file.addItem(withTitle: "Open Workspace Link…", action: #selector(joinWorkspace), keyEquivalent: "o")
        file.addItem(withTitle: "Close", action: #selector(closeTabOrWindow), keyEquivalent: "w")
        let edit = menu("Edit")
        edit.addItem(withTitle: "Undo", action: Selector(("undo:")), keyEquivalent: "z")
        edit.addItem(withTitle: "Redo", action: Selector(("redo:")), keyEquivalent: "Z")
        edit.addItem(.separator())
        edit.addItem(withTitle: "Cut", action: #selector(NSText.cut(_:)), keyEquivalent: "x")
        edit.addItem(withTitle: "Copy", action: #selector(NSText.copy(_:)), keyEquivalent: "c")
        edit.addItem(withTitle: "Paste", action: #selector(NSText.paste(_:)), keyEquivalent: "v")
        edit.addItem(withTitle: "Select All", action: #selector(NSText.selectAll(_:)), keyEquivalent: "a")
        edit.addItem(.separator())
        edit.addItem(WorkspaceTextView.findMenuItem())
        let view = menu("View")
        func add(_ action: WorkspaceCommand, to group: NSMenu) {
            let item = group.addItem(withTitle: action.shortcut.title, action: #selector(command(_:)),
                                     keyEquivalent: action.shortcut.key)
            item.tag = action.rawValue
            item.keyEquivalentModifierMask = action.modifiers
        }
        file.addItem(.separator())
        add(.save, to: file)
        add(.saveAll, to: file)
        file.addItem(.separator())
        for action in WorkspaceCommand.allCases {
            switch action {
            case .save, .saveAll, .branches: continue
            case .newSession, .newDocument, .checklist, .widget: add(action, to: file)
            default:
                if action == .search || action == .sidebar || action == .quickOpen { view.addItem(.separator()) }
                add(action, to: view)
                if action == .changes { add(.branches, to: view) }
            }
        }
        view.addItem(.separator())
        let sizes = NSMenu(title: "Conversation Text Size")
        view.addItem(withTitle: sizes.title, action: nil, keyEquivalent: "").submenu = sizes
        for size in ConversationTextSize.allCases {
            let item = sizes.addItem(withTitle: size.title, action: #selector(setConversationTextSize(_:)),
                                     keyEquivalent: "")
            item.tag = size.rawValue
        }
        let editorSizes = NSMenu(title: "Editor Text Size")
        view.addItem(withTitle: editorSizes.title, action: nil, keyEquivalent: "").submenu = editorSizes
        for (title, delta, key) in [("Larger", 1, "+"), ("Smaller", -1, "-"), ("Reset", 0, "")] {
            let item = editorSizes.addItem(withTitle: title, action: #selector(WorkspaceTextView.zoomSource(_:)),
                                           keyEquivalent: key)
            item.tag = delta
        }
        let window = menu("Window")
        window.addItem(withTitle: "Minimize", action: #selector(NSWindow.performMiniaturize(_:)), keyEquivalent: "m")
        window.addItem(withTitle: "Zoom", action: #selector(NSWindow.performZoom(_:)), keyEquivalent: "")
        NSApp.windowsMenu = window
        NSApp.mainMenu = bar
    }
}
