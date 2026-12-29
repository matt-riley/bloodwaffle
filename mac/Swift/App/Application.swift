import AppKit
import SwiftUI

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
private final class Application: NSObject, NSApplicationDelegate, NSWindowDelegate {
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
    private var ready = false
    private var stopping = false
    private var savingToQuit = false
    private var checkpoint: Task<Void, Never>?
    private let archive = WorkspaceArchive.local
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
        Task { [self] in
            do {
                try await api.signIn()
                ready = true
                if !smoke {
                    let resume = archive.drafts.restore(archive.load())
                    if resume.windows.isEmpty { newWindow() }
                    // Order back-to-front so the previously focused window wins.
                    for window in resume.windows.reversed() { openWindow(restoring: window) }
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
                for _ in 0..<160 {
                    if let state = store.detail, !state.rows.isEmpty, state.current != nil {
                        window.contentView?.layoutSubtreeIfNeeded()
                        if let view = window.contentView, !view.bounds.isEmpty, !view.subviews.isEmpty {
                            status = 0
                            break
                        }
                    }
                    if store.offline != nil { break }
                    try await Task.sleep(for: .milliseconds(100))
                }
                if status != 0 { Self.report(store.offline ?? "The native workspace did not load.") }
                else { Self.report("Desktop workspace loaded") }
                guard status == 0, mode == 2 || mode == 3 else { stop(); return }
                Self.report("Desktop ready")
                if mode == 2 {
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
            } catch {
                if smoke { print(error.localizedDescription) }
                else { NSAlert(error: error).runModal() }
                stop()
            }
        }
    }

    @objc private func newWindow() {
        openWindow(restoring: nil)
    }

    private func openWindow(restoring windowState: RestoredWindow?) {
        guard ready, !savingToQuit else { return }
        let store = WorkspaceStore(api: api, restoring: windowState?.layout, recovery: smoke ? nil : archive.drafts,
                                   drafts: windowState?.drafts ?? [])
        store.workspaceChanged = { [weak self] in self?.scheduleCheckpoint() }
        store.otherGitDrafts = { [weak self, weak store] folder in
            self?.windows.values.contains { other in
                other !== store && other.fileEditor?.tabs.contains {
                    $0.base.folder.utf8.elementsEqual(folder.utf8) && $0.dirty
                } == true
            } == true
        }
        let window = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 1190, height: 780),
                              styleMask: [.titled, .closable, .miniaturizable, .resizable],
                              backing: .buffered, defer: false)
        window.title = "Bloodwaffle"
        window.isReleasedWhenClosed = false
        window.delegate = self
        window.contentView = NSHostingView(rootView: WorkspaceView(store: store))
        window.minSize = NSSize(width: 810, height: 520)
        window.center()
        if let previous = NSApp.keyWindow {
            window.cascadeTopLeft(from: NSPoint(x: previous.frame.minX + 22, y: previous.frame.maxY - 22))
        }
        windows[window] = store
        if !hidden { window.makeKeyAndOrderFront(nil) }
        store.refresh()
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
            try archive.save(orderedWindows.compactMap { windows[$0]?.windowLayout })
            return true
        } catch {
            return false
        }
    }

    func applicationDidBecomeActive(_ notification: Notification) {
        guard ready, !smoke else { return }
        for store in windows.values where store.fileEditor != nil {
            Task { await store.fileEditor?.checkFiles(store) }
        }
    }

    func applicationDidResignActive(_ notification: Notification) {
        saveLayout()
    }

    func windowShouldClose(_ sender: NSWindow) -> Bool {
        guard !savingToQuit, !stopping, let store = windows[sender], !store.gitBusy, store.editor == nil,
              store.fileEditor?.saving != true, store.fileEditor?.hasChanges != true else { return false }
        return serverQuit.confirm(remainingWindows: windows.count - 1)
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

    // AppKit can cancel terminate: before asking the delegate while the
    // project editor is up. Keep normal AppKit dismissal rules for other sheets.
    @objc private func quitFromMenu() {
        if windows.values.contains(where: { $0.fileEditor != nil }),
           !windows.contains(where: { $0.key.attachedSheet != nil && $0.value.fileEditor == nil }) {
            requestQuit()
        } else {
            NSApp.terminate(nil)
        }
    }

    private func requestQuit() {
        guard !savingToQuit, !stopping else { return }
        if let entry = windows.first(where: { $0.value.gitBusy || $0.value.editor != nil || $0.value.fileEditor?.saving == true || $0.value.fileEditor?.review != nil }) {
            entry.key.makeKeyAndOrderFront(nil)
            NSSound.beep()
            return
        }
        let dirty = orderedWindows.filter { windows[$0]?.fileEditor?.hasChanges == true }
        if !dirty.isEmpty {
            let prompt = NSAlert()
            prompt.messageText = "Keep unsaved changes?"
            let paths = dirty.flatMap { windows[$0]?.fileEditor?.tabs.filter(\.dirty).map(\.path) ?? [] }
            prompt.informativeText = "Keep drafts to continue editing next time. Only Save All changes the project files. Discard deletes your local drafts.\n\n"
                + paths.prefix(8).joined(separator: "\n") + (paths.count > 8 ? "\n…" : "")
            prompt.addButton(withTitle: "Keep Drafts and Quit")
            prompt.addButton(withTitle: "Save All and Quit")
            prompt.addButton(withTitle: "Discard Changes and Quit").hasDestructiveAction = true
            prompt.addButton(withTitle: "Cancel").keyEquivalent = "\u{1b}"
            switch prompt.runModal() {
            case .alertFirstButtonReturn: break
            case .alertSecondButtonReturn:
                savingToQuit = true
                Task {
                    defer {
                        savingToQuit = false
                        if !stopping && replyingToQuit {
                            replyingToQuit = false
                            NSApp.reply(toApplicationShouldTerminate: false)
                        }
                    }
                    for window in dirty {
                        guard let store = windows[window], let editor = store.fileEditor else { continue }
                        await editor.save(store, all: true)
                        if editor.hasChanges {
                            window.makeKeyAndOrderFront(nil)
                            return
                        }
                    }
                    // A second window could have been edited while awaiting a save.
                    guard !windows.values.contains(where: { $0.editor != nil || $0.settingsPage != nil || $0.fileEditor?.hasChanges == true })
                    else { return }
                    quit()
                }
                return
            case .alertThirdButtonReturn:
                quit(discardDrafts: true)
                return
            default: return
            }
        }
        quit()
    }

    private func quit(discardDrafts: Bool = false) {
        if !saveLayout() {
            let prompt = NSAlert()
            prompt.messageText = "Couldn’t save the workspace layout."
            prompt.informativeText = "Check disk space and permissions. If you quit now, the latest tabs and positions may not reopen."
            prompt.addButton(withTitle: "Cancel")
            prompt.addButton(withTitle: "Quit Anyway")
            guard prompt.runModal() == .alertSecondButtonReturn else { return }
        }
        guard serverQuit.confirm() else { return }
        // Canceling any of the prompts above must leave every copy intact.
        for window in orderedWindows {
            guard let editor = windows[window]?.fileEditor else { continue }
            if !editor.finishRecovery(discard: discardDrafts) {
                if discardDrafts {
                    for store in windows.values where store.fileEditor !== editor {
                        _ = store.fileEditor?.finishRecovery(discard: false)
                    }
                }
                window.makeKeyAndOrderFront(nil)
                return
            }
        }
        stop()
    }

    // Drain terminal sessions before asking Blood to detach or reap its server.
    private func stop() {
        guard !stopping else { return }
        stopping = true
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
        guard stopping else { return }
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
        guard let window = NSApp.keyWindow, let store = windows[window], store.canConfigure else { return }
        store.settingsPage = .providers
    }

    @objc private func closeTabOrWindow() {
        guard let key = NSApp.keyWindow else { return }
        if let parent = key.sheetParent, let store = windows[parent], store.fileEditor != nil {
            store.closeTabRequest += 1
        } else {
            key.performClose(nil)
        }
    }

    private func installMenus() {
        let bar = NSMenu()
        func menu(_ title: String) -> NSMenu {
            let item = NSMenuItem()
            let menu = NSMenu(title: title)
            bar.addItem(item)
            item.submenu = menu
            return menu
        }
        let app = menu("Bloodwaffle")
        app.addItem(withTitle: "About Bloodwaffle", action: #selector(NSApplication.orderFrontStandardAboutPanel(_:)), keyEquivalent: "")
        app.addItem(.separator())
        app.addItem(withTitle: "Settings…", action: #selector(showSettings), keyEquivalent: ",").target = self
        app.addItem(.separator())
        app.addItem(withTitle: "Hide Bloodwaffle", action: #selector(NSApplication.hide(_:)), keyEquivalent: "h")
        app.addItem(withTitle: "Quit Bloodwaffle", action: #selector(quitFromMenu), keyEquivalent: "q").target = self
        let file = menu("File")
        file.addItem(withTitle: "New Window", action: #selector(newWindow), keyEquivalent: "n").target = self
        file.addItem(withTitle: "Close", action: #selector(closeTabOrWindow), keyEquivalent: "w").target = self
        let edit = menu("Edit")
        edit.addItem(withTitle: "Undo", action: Selector(("undo:")), keyEquivalent: "z")
        edit.addItem(withTitle: "Redo", action: Selector(("redo:")), keyEquivalent: "Z")
        edit.addItem(.separator())
        edit.addItem(withTitle: "Cut", action: #selector(NSText.cut(_:)), keyEquivalent: "x")
        edit.addItem(withTitle: "Copy", action: #selector(NSText.copy(_:)), keyEquivalent: "c")
        edit.addItem(withTitle: "Paste", action: #selector(NSText.paste(_:)), keyEquivalent: "v")
        edit.addItem(withTitle: "Select All", action: #selector(NSText.selectAll(_:)), keyEquivalent: "a")
        let window = menu("Window")
        window.addItem(withTitle: "Minimize", action: #selector(NSWindow.performMiniaturize(_:)), keyEquivalent: "m")
        window.addItem(withTitle: "Zoom", action: #selector(NSWindow.performZoom(_:)), keyEquivalent: "")
        NSApp.windowsMenu = window
        NSApp.mainMenu = bar
    }
}
