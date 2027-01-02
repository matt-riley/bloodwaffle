import AppKit
import SwiftUI
import WaffleCore

// In a hidden fixture, mark the bounds of real SwiftUI controls. Events
// stay inside this process. No screen coordinates or Accessibility access.
final class FixtureMarker: NSView {
    var name = ""
    var enabled = false
    override func hitTest(_ point: NSPoint) -> NSView? { nil }
}

private struct FixtureTarget: NSViewRepresentable {
    let name: String
    @Environment(\.isEnabled) var enabled
    func makeNSView(context: Context) -> FixtureMarker { FixtureMarker() }
    func updateNSView(_ view: FixtureMarker, context: Context) {
        view.name = name
        view.enabled = enabled
    }
}

extension View {
    @ViewBuilder func fixtureTarget(_ name: String) -> some View {
        if BundleInteraction.enabled {
            background { FixtureTarget(name: name).allowsHitTesting(false) }
        } else { self }
    }
}

@MainActor
struct BundleInteraction {
    static let enabled = CommandLine.arguments.contains("--smoke-test") &&
        ProcessInfo.processInfo.environment["BLOODWAFFLE_SMOKE_INTERACTION"] != nil

    let window: NSWindow
    let store: WorkspaceStore

    func wait(_ message: @autoclosure () -> String, until condition: () -> Bool) async throws {
        for _ in 0..<667 {
            window.contentView?.layoutSubtreeIfNeeded()
            if condition() { return }
            try await Task.sleep(for: .milliseconds(15))
        }
        throw ClientError.rejected(message())
    }

    func find(_ name: String, in view: NSView?, visible: Bool = true) -> FixtureMarker? {
        guard let view, !view.isHidden else { return nil }
        if let marker = view as? FixtureMarker, marker.name == name, marker.enabled,
           !visible || !marker.visibleRect.isEmpty { return marker }
        for child in view.subviews {
            if let found = find(name, in: child, visible: visible) { return found }
        }
        return nil
    }

    private func host(_ view: some View, width: CGFloat = 940, height: CGFloat = 680) {
        window.alphaValue = 0
        window.ignoresMouseEvents = true
        window.contentView = NSHostingView(rootView: view.frame(width: width, height: height))
        window.orderBack(nil)
        window.display()
    }

    private func press(_ name: String) async throws {
        try await wait("Control unavailable: " + name) { find(name, in: window.contentView) != nil }
        // SwiftUI publishes a marker while it is still installing the
        // enclosing button's event handlers. Wait for the next display pass.
        try await Task.sleep(for: .milliseconds(100))
        window.displayIfNeeded()
        guard let marker = find(name, in: window.contentView) else { throw ClientError.malformed }
        let point = marker.convert(NSPoint(x: marker.bounds.midX, y: marker.bounds.midY), to: nil)
        func event(_ type: NSEvent.EventType) throws -> NSEvent {
            guard let event = NSEvent.mouseEvent(with: type, location: point, modifierFlags: [],
                timestamp: ProcessInfo.processInfo.systemUptime, windowNumber: window.windowNumber,
                context: nil, eventNumber: 1, clickCount: 1, pressure: 1) else { throw ClientError.malformed }
            return event
        }
        // Some controls track the mouse synchronously until the button comes up.
        NSApp.postEvent(try event(.leftMouseUp), atStart: true)
        window.sendEvent(try event(.leftMouseDown))
        if let up = NSApp.nextEvent(matching: .leftMouseUp, until: nil, inMode: .default, dequeue: true) {
            window.sendEvent(up)
        }
    }

    func control<T: NSView>(_ type: T.Type, in root: NSView?, matching: (T) -> Bool = { _ in true }) -> T? {
        guard let root, !root.isHidden else { return nil }
        if let match = root as? T, (match as? NSTextField)?.isEditable != false, matching(match) { return match }
        for child in root.subviews {
            if let match = control(type, in: child, matching: matching) { return match }
        }
        return nil
    }

    func run(_ scenario: String, cancelClose: () -> Bool) async throws {
        let env = ProcessInfo.processInfo.environment
        guard Self.enabled, let folder = env["BLOODWAFFLE_FOLDER"],
              let id = UInt64(env["BLOODWAFFLE_SMOKE_SELECTION"] ?? ""),
              let dir = env["BLOODWAFFLE_DIR"], store.api.localOwner else { throw ClientError.malformed }
        let root = URL(fileURLWithPath: dir).deletingLastPathComponent()
        guard root.lastPathComponent.hasPrefix("bloodwaffle-integration-"),
              dir == root.appendingPathComponent("data").path,
              folder == root.appendingPathComponent("project").path else { throw ClientError.malformed }
        store.select(id)
        try await wait("Fixture selection did not load.") {
            store.detail?.selected == id && store.detail?.folder.utf8.elementsEqual(folder.utf8) == true
        }
        guard let state = store.detail else { throw ClientError.malformed }
        defer { window.orderOut(nil) }
        switch scenario {
        case "terminal":
            window.alphaValue = 0
            window.ignoresMouseEvents = true
            window.orderBack(nil)
            window.setFrame(NSRect(origin: window.frame.origin, size: NSSize(width: 1190, height: 780)), display: true)
            WorkspaceCommand.terminal.perform(in: store)
            guard let shell = store.terminal else { throw ClientError.malformed }
            try await wait("Terminal did not connect.") { shell.connected && find("terminalSurface", in: window.contentView) != nil }
            shell.send("export BW_PROOF=kept\r")
            try await press("terminalLarger")
            try await wait("Terminal zoom did not reach Ghostty.") { find("terminalSize-14", in: window.contentView) != nil }
            try await press("terminalMaximise")
            try await wait("Terminal did not maximise.") {
                shell.maximised && (find("terminalSurface", in: window.contentView)?.bounds.height ?? 0) > 400
            }
            window.setFrame(NSRect(origin: window.frame.origin, size: NSSize(width: 810, height: 520)), display: true)
            try await wait("The maximised terminal did not fit the smaller window.") {
                guard shell === store.terminal, shell.maximised, window.frame.width == 810,
                      let surface = find("terminalSurface", in: window.contentView) else { return false }
                let area = surface.convert(surface.bounds, to: nil)
                return area.height > 300 && window.contentLayoutRect.contains(area)
            }
            try await press("terminalSize-14")
            try await wait("Terminal zoom did not reset.") { find("terminalSize-13", in: window.contentView) != nil }
            try await press("terminalMaximise")
            try await wait("Terminal did not restore.") {
                !shell.maximised && (find("terminalSurface", in: window.contentView)?.bounds.height ?? 500) < 220
            }
            try await press("terminalEnd")
            try await wait("End shell omitted review.") { shell.confirmEnd }
            shell.confirmEnd = false
            try await wait("Terminal did not cancel End shell.") { window.attachedSheet == nil && !shell.confirmEnd }
            guard shell === store.terminal, !shell.ended else { throw ClientError.malformed }
            shell.send("echo $BW_PROOF >> terminal-session; exit\r")
            try await wait("Terminal did not exit.") { shell.ended && shell.failure == nil }
            store.closeTerminal()
        case "reading":
            guard state.current?.kind == "session", state.events.contains(where: { $0.kind == "assistant" }) else {
                throw ClientError.rejected("The mixed reply was missing.")
            }
            store.draft?.text = "Review the examples."
            window.alphaValue = 0
            window.ignoresMouseEvents = true
            window.orderBack(nil)
            for width in [810, 876, 1190, 1440, 810] {
                let size = NSSize(width: width, height: width < 1190 ? 520 : 780)
                window.setFrame(NSRect(origin: window.frame.origin, size: size), display: true)
                try await wait("The session title, activity or transcript was clipped.") {
                    guard let items = window.toolbar?.visibleItems,
                          let location = items.first(where: { $0.itemIdentifier.rawValue == "Workspace.location" }),
                          let title = find("sessionTitle", in: location.view),
                          let activity = find("sessionActivity", in: location.view),
                          let entry = find("transcriptEntry", in: window.contentView),
                          window.title.contains(state.current?.name ?? ""),
                          items.contains(where: { $0.tag == WorkspaceCommand.details.rawValue && $0.isEnabled }),
                          items.contains(where: { $0.tag == WorkspaceCommand.changes.rawValue && $0.isEnabled })
                    else { return false }
                    let bounds = entry.convert(entry.visibleRect, to: nil)
                    return title.visibleRect.width >= 60 && activity.visibleRect.width >= 40 &&
                        window.contentLayoutRect.contains(bounds)
                }
                guard store.draft?.text == "Review the examples." else { throw ClientError.malformed }
                try await verifyReadingSize()
            }
            try await verifyWorkspacePanes()
            try await verifySearchSelection()
            guard let first = state.events.first else { throw ClientError.malformed }
            store.go(to: WorkspaceHit(id: id, event: first.id, name: "", kind: "session", snippet: ""))
            try await wait("The first search hit was outside the transcript.") {
                guard store.revealedEvent == first.id,
                      let row = find("revealedEntry", in: window.contentView),
                      let clip = row.enclosingScrollView?.contentView else { return false }
                return row.convert(row.bounds, to: clip).intersects(clip.bounds)
            }
        case "layout": try await verifyLayout(root: root)
        case "rename": try await verifySessionRename()
        case "composer": try await verifyComposer()
        case "readingAnchor":
            guard state.events.count >= 32 else { throw ClientError.malformed }
            let hit = state.events[state.events.count / 2].id
            window.alphaValue = 0
            window.ignoresMouseEvents = true
            window.orderBack(nil)
            var previousViewport: NSSize?
            for (width, height) in [(1440, 900), (810, 520), (1190, 700), (810, 520), (1190, 780)] {
                let size = NSSize(width: width, height: height)
                window.setFrame(NSRect(origin: window.frame.origin, size: size), display: true)
                if width == 1440 {
                    store.go(to: WorkspaceHit(id: id, event: hit, name: "", kind: "session", snippet: ""))
                }
                var geometry = "No visible result."
                try await wait("The selected search result left the reading area at \(width) pt. \(geometry)") {
                    geometry = "No visible result in \(window.frame.size)."
                    guard store.revealedEvent == hit,
                          let row = find("revealedEntry", in: window.contentView),
                          let latest = find("latest", in: window.contentView),
                          let clip = row.enclosingScrollView?.contentView else { return false }
                    let frame = row.convert(row.bounds, to: clip)
                    geometry = "Window \(window.frame.size), row \(frame), viewport \(clip.bounds)."
                    if latest.convert(latest.bounds, to: clip).intersects(clip.bounds) {
                        geometry += " Latest overlaps the transcript."
                        return false
                    }
                    // AppKit can constrain the height to fit a short display.
                    // Require the new viewport and a settled, fully visible hit.
                    guard window.frame.width == size.width, clip.bounds.size != previousViewport,
                          clip.bounds.contains(frame),
                          abs(frame.midY - clip.bounds.midY) < clip.bounds.height / 3 else { return false }
                    previousViewport = clip.bounds.size
                    return true
                }
            }
        case "grouping", "groupingCompact":
            let reads = state.events.filter { $0.kind == "tool" && $0.name == "read" }
            guard reads.count == 20, let first = reads.first else { throw ClientError.malformed }
            window.alphaValue = 0
            window.ignoresMouseEvents = true
            window.orderBack(nil)
            let tool = "tool-\(first.id)", result = "result-\(first.id)"
            let size = scenario == "groupingCompact" ? NSSize(width: 810, height: 520) : NSSize(width: 1190, height: 780)
            window.setFrame(NSRect(origin: window.frame.origin, size: size), display: true)
            try await wait("Expected a single read disclosure.") {
                find("toolGroup", in: window.contentView) != nil && find(tool, in: window.contentView) == nil
            }
            try await press("toolGroup")
            var geometry = ""
            try await wait("The first read was not reachable. " + geometry) {
                guard let marker = find(tool, in: window.contentView),
                      let clip = marker.enclosingScrollView?.contentView else {
                    geometry = "The first read is missing from the \(window.frame.size) window."
                    return false
                }
                let frame = marker.convert(marker.bounds, to: clip)
                geometry = "Read \(frame), visible \(marker.visibleRect), viewport \(clip.bounds)."
                return marker.visibleRect.contains(marker.bounds) && clip.bounds.contains(frame)
            }
            try await press(tool)
            try await wait("A read did not disclose its own result.") {
                find(result, in: window.contentView) != nil
            }
            _ = try await store.api.perform(Command(op: "message", id: id, text: "One more comment"))
            store.refresh()
            try await wait("The refreshed transcript lost the disclosed result.") {
                guard let last = store.detail?.events.last, last.text == "One more comment",
                      last.id != state.events.last?.id else { return false }
                return find(result, in: window.contentView) != nil
            }
        case "code": try await verifyCode()
        case "stream": try await verifyStream(state)
        case "document": try await verifyDocument(id: id)
        case "split": try await verifySplit(id: id, folder: folder)
        case "decision": try await verifyDecision(compact: true)
        case "decisionInline": try await verifyDecision(compact: false)
        case "requestReview": try await verifyRequestReview()
        case "planReview": try await verifyPlanReview()
        case "approval":
            // Never approve an arbitrary tool, even inside a fixture.
            guard let decision = state.pendingDecision, decision.method == "confirm", state.live.tool == "bash",
                  let args = try? JSONDecoder().decode([String: String].self, from: Data(decision.message.utf8)),
                  args == ["command": "printf interaction-fixture"] else {
                throw ClientError.rejected("The pending command was missing.")
            }
            // ApprovalView dismisses its host after the decision. Keep the
            // workspace alive to observe the server acknowledgement.
            let panel = NSPanel(contentRect: NSRect(x: 0, y: 0, width: 660, height: 490),
                                styleMask: [.titled, .nonactivatingPanel], backing: .buffered, defer: false)
            panel.isReleasedWhenClosed = false
            defer { panel.orderOut(nil) }
            let sheet = BundleInteraction(window: panel, store: store)
            sheet.host(ApprovalView(store: store, review: ToolDecisionReview(state)!),
                       width: 660, height: 490)
            try await sheet.press("approve")
            try await wait("The approval did not resolve the decision.") {
                store.detail?.selected == id && store.detail?.pendingDecision == nil && !store.busy
            }
        case "staging":
            var cancellations = 0
            store.stagingPrompt = { alert in
                if alert.messageText == "Stage this file?", alert.informativeText.hasPrefix("note.txt\n"),
                   alert.buttons.first?.title == "Cancel" { cancellations += 1 }
                return .alertFirstButtonReturn
            }
            let board = NSPasteboard.withUniqueName()
            defer { board.releaseGlobally() }
            window.contentView = NSHostingView(rootView: WorkspaceView(store: store).environment(\.codePasteboard, board.name))
            store.draft?.text = "Discuss this change"
            store.commitMessage = "Keep this message"
            window.alphaValue = 0
            window.ignoresMouseEvents = true
            window.orderBack(nil)
            window.setContentSize(NSSize(width: 810, height: 520))
            WorkspaceCommand.changes.perform(in: store)
            try await wait("Changes did not open in the compact workspace.") {
                find("changes", in: window.contentView) != nil && window.attachedSheet == nil
            }
            try await press("viewPatch")
            try await press("copyPatchLine")
            guard board.string(forType: .string) == "Old line" else {
                throw ClientError.rejected("The copied line included a gutter, sign or unrelated source.")
            }
            try await press("stage")
            try await wait("Stage cancellation lost the reviewed path.") { cancellations == 1 }
            try await press("branches")
            try await wait("Local inspection was not requested in Changes.") {
                find("inspectLocal", in: window.contentView) != nil && window.attachedSheet == nil
            }
            try await press("backToChanges")
            try await press("stage")
            try await wait("Returning from Branches lost the reviewed path.") { cancellations == 2 }
            try await press("prepareCommit")
            try await press("backToFiles")
            store.closeChanges()
            WorkspaceCommand.changes.perform(in: store)
            try await wait("Reopening Changes lost work.") {
                find("viewPatch", in: window.contentView) != nil && store.commitMessage == "Keep this message" &&
                    store.draft?.text == "Discuss this change"
            }
        case "close":
            store.draft?.text = "Unsent"
            store.editor = DocumentDraft(id: id, name: "Unsaved")
            guard cancelClose(), store.draft?.text == "Unsent", store.editor?.dirty == true else {
                throw ClientError.rejected("Cancelling close lost an edit.")
            }
        case "settings":
            try await verifySettings()
        case "account":
            store.draft?.text = "Unsent"
            host(AccountView(store: store))
            try await press("signOut")
            try await wait("The blocked sign-out did not show an explanation.") {
                find("accountError", in: window.contentView) != nil
            }
            guard !store.expired, store.draft?.text == "Unsent" else { throw ClientError.malformed }
        default: throw ClientError.malformed
        }
    }
}

private extension BundleInteraction {
    func verifySettings() async throws {
        store.draft?.text = "Keep this message"
        store.openSettings(.providers)
        guard let first = store.settings?.window, first !== window, window.attachedSheet == nil,
              store.canNavigate else { throw ClientError.rejected("Settings blocked workspace navigation.") }
        defer { first.close() }
        store.openSettings()
        guard store.settings?.window === first, store.draft?.text == "Keep this message" else {
            throw ClientError.rejected("Reopening Settings changed the workspace or opened a duplicate.")
        }
        let panel = try await store.api.sharing(store.selection)
        let invite = try await store.api.issueLink(.invite, id: store.selection, role: 1, stamp: panel.stamp, host: "")
        let guest = try await WorkspaceAPI.connect(invite, name: "Settings guest")
        let other = WorkspaceStore(api: guest.api)
        defer { other.close() }
        guard let destination = guest.destination else { throw ClientError.malformed }
        other.openAccepted(destination)
        try await wait("Second workspace unavailable.") { other.detail != nil }
        other.openSettings(.account)
        guard let second = other.settings?.window, second !== first else {
            throw ClientError.rejected("Two workspaces shared a Settings window.")
        }
        other.openSettings(.providers)
        guard other.settings?.page == .account else { throw ClientError.malformed }
        _ = try await guest.api.perform(Command(op: "logout"))
        other.refresh()
        try await wait("Sign-out left the guest’s Settings visible.") {
            other.expired && other.settings == nil && second.contentView == nil
        }
        store.openSettings(.tools)
        store.settings?.select(.tools, scope: 1)
        let settings = BundleInteraction(window: first, store: store)
        try await settings.press("settingsLineLimit")
        guard let field = first.firstResponder as? NSTextView else { throw ClientError.malformed }
        field.selectAll(nil)
        field.insertText("12x", replacementRange: field.selectedRange())
        try await settings.wait("Tools edit was lost.") { store.settings?.dirty == true }
        first.performClose(nil)
        try await settings.wait("Dirty close did not ask for review.") { first.attachedSheet != nil }
        guard let sheet = first.attachedSheet else { throw ClientError.malformed }
        guard let escape = NSEvent.keyEvent(with: .keyDown, location: .zero, modifierFlags: [],
            timestamp: ProcessInfo.processInfo.systemUptime, windowNumber: sheet.windowNumber, context: nil,
            characters: "\u{1b}", charactersIgnoringModifiers: "\u{1b}", isARepeat: false, keyCode: 53) else {
            throw ClientError.malformed
        }
        sheet.sendEvent(escape)
        try await settings.wait("Close was not cancelled.") { first.attachedSheet == nil }
        try await settings.press("settingsSave")
        try await settings.wait("Invalid limits did not explain recovery.") {
            settings.find("settingsFailure", in: first.contentView) != nil
        }
        try await settings.press("settingsLineLimit")
        guard (first.firstResponder as? NSTextView)?.string == "12x", store.settings?.dirty == true else {
            throw ClientError.rejected("Failed save replaced the exact edit.")
        }
        store.draft?.text = ""
        do {
            try store.checkSignOut(everywhere: false)
            throw ClientError.malformed
        } catch ClientError.rejected {}
        try await settings.press("settingsDiscard")
        try await settings.wait("Discard did not clear the edit.") { store.settings?.dirty == false }
        first.performClose(nil)
        try await settings.wait("Settings did not close.") { store.settings == nil }
        try store.checkSignOut(everywhere: false)
        store.openSettings()
        guard store.settings?.page == .tools else { throw ClientError.malformed }
        store.settings?.window?.close()
    }

    func verifyPlanReview() async throws {
        window.alphaValue = 0
        window.ignoresMouseEvents = true
        window.orderBack(nil)
        func resize(_ width: CGFloat, _ height: CGFloat) {
            window.setFrame(NSRect(origin: window.frame.origin, size: NSSize(width: width, height: height)), display: true)
        }
        resize(810, 520)
        let draft = "Keep my discussion"
        store.draft?.text = draft
        try await wait("Plan route unavailable.") {
            find("reviewPlan", in: window.contentView) != nil && store.detail?.planDocument?.version == 2
        }
        guard let prompt = control(PromptText.self, in: window.contentView), window.makeFirstResponder(prompt)
        else { throw ClientError.malformed }
        let selection = NSRange(location: 1, length: 3)
        prompt.setSelectedRange(selection)
        try await press("reviewPlan")
        try await wait("The compact plan did not expose both revision and source controls.") {
            find("plan", in: window.contentView) != nil && find("planSource", in: window.contentView) != nil &&
                find("planCompare", in: window.contentView) != nil && find("planReview", in: window.contentView) != nil
        }
        try await press("planSource")
        resize(1190, 780)
        try await wait("The plan and conversation did not share the work area.") {
            find("plan", in: window.contentView) != nil && find("conversation", in: window.contentView) != nil
        }
        try await press("planReview")
        try await wait("The plan confirmation did not show the exact revision.") {
            find("code-Plan source v2", in: window.attachedSheet?.contentView) != nil &&
                find("approvePlan", in: window.attachedSheet?.contentView) != nil
        }
        guard let review = store.planReview?.approval, review.draft == "# Release\n## Verification\n- Check v2",
              let sheet = window.attachedSheet else { throw ClientError.malformed }
        _ = try await store.api.perform(Command(op: "edit", id: review.target.document, version: 2,
                                               text: "# Release\n## Verification\n- Check v3"))
        store.refresh()
        try await wait("The stale plan remained approvable.") {
            find("planStale", in: sheet.contentView) != nil && find("approvePlan", in: sheet.contentView) == nil
        }
        guard let escape = NSEvent.keyEvent(with: .keyDown, location: .zero, modifierFlags: [],
              timestamp: ProcessInfo.processInfo.systemUptime, windowNumber: sheet.windowNumber,
              context: nil, characters: "\u{1b}", charactersIgnoringModifiers: "\u{1b}", isARepeat: false,
              keyCode: 53) else { throw ClientError.malformed }
        sheet.sendEvent(escape)
        try await wait("Escape did not return to the current plan.") {
            window.attachedSheet == nil && store.planReview == nil && store.currentPlan?.current?.version == 3
        }
        try await press("closePlan")
        try await wait("Closing the plan lost the discussion draft or selection.") {
            store.planPane == nil && window.firstResponder === prompt && prompt.selectedRange() == selection &&
                prompt.string == draft && store.draft?.text == draft
        }
    }

    func verifyRequestReview() async throws {
        window.alphaValue = 0
        window.ignoresMouseEvents = true
        window.orderBack(nil)
        window.setFrame(NSRect(origin: window.frame.origin, size: NSSize(width: 810, height: 520)), display: true)
        store.draft?.text = "Keep this draft"
        try await wait("Collaborator request missing.") {
            store.detail?.pendingRequest?.name == "Reviewer" && find("reviewRequest", in: window.contentView) != nil
        }
        guard let request = store.detail?.pendingRequest, let prompt = control(PromptText.self, in: window.contentView),
              window.makeFirstResponder(prompt) else { throw ClientError.malformed }
        try await press("reviewRequest")
        try await wait("The run request did not open with its evidence and action.") {
            find("requestEvidence", in: window.attachedSheet?.contentView) != nil &&
                find("approveRequest", in: window.attachedSheet?.contentView) != nil
        }
        // A second reviewer may resolve the request while this sheet is open.
        _ = try await store.api.perform(Command(op: "dismiss", id: store.selection, subject: request.id))
        store.refresh()
        try await wait("A resolved request still displayed a run action or the old evidence.") {
            store.detail?.pendingRequest == nil && find("requestEvidence", in: window.attachedSheet?.contentView) == nil &&
                find("approveRequest", in: window.attachedSheet?.contentView) == nil && store.draft?.text == "Keep this draft"
        }
    }

    func pressReturn(_ flags: NSEvent.ModifierFlags = [], repeated: Bool = false) throws {
        guard let event = NSEvent.keyEvent(with: .keyDown, location: .zero, modifierFlags: flags,
            timestamp: ProcessInfo.processInfo.systemUptime, windowNumber: window.windowNumber,
            context: nil, characters: "\r", charactersIgnoringModifiers: "\r", isARepeat: repeated,
            keyCode: 36) else { throw ClientError.malformed }
        window.sendEvent(event)
    }

    func verifyDecision(compact: Bool) async throws {
        window.alphaValue = 0
        window.ignoresMouseEvents = true
        window.orderBack(nil)
        func resize(_ width: CGFloat, _ height: CGFloat) {
            window.setFrame(NSRect(origin: window.frame.origin, size: NSSize(width: width, height: height)), display: true)
        }
        if compact { resize(810, 520) } else { resize(1190, 780) }
        store.draft?.text = "Review this write"
        await store.send()
        try await wait("The initial prompt was not sent.") { store.draft?.text == "" && !store.busy }
        guard let prompt = control(PromptText.self, in: window.contentView), window.makeFirstResponder(prompt)
        else { throw ClientError.malformed }
        prompt.insertText("Draft", replacementRange: prompt.selectedRange())
        try await wait("The write decision did not arrive.") { store.detail?.pendingDecision != nil }
        try pressReturn()
        prompt.insertText("text", replacementRange: prompt.selectedRange())
        try await wait("Return failed in an active decision.") { store.draft?.text == "Draft\ntext" }
        try pressReturn(.command)
        let selection = NSRange(location: 1, length: 3)
        prompt.setSelectedRange(selection)
        guard let decision = store.detail?.pendingDecision, store.detail?.live.tool == "write",
              ToolInput.parse(decision.message)?.path == "long.txt",
              window.firstResponder === prompt, prompt.selectedRange() == selection, window.attachedSheet == nil
        else { throw ClientError.rejected("The pending review disturbed the active prompt.") }
        try await press("reviewDecision")
        if compact {
            try await wait("The small window did not present a review sheet.") { window.attachedSheet != nil }
            guard let sheet = window.attachedSheet else { throw ClientError.malformed }
            try await wait("The long review did not have reachable actions and scrollable evidence.") {
                guard let evidence = find("evidence", in: sheet.contentView)?.enclosingScrollView,
                      let document = evidence.documentView else { return false }
                return document.frame.height > evidence.contentView.bounds.height &&
                    find("approve", in: sheet.contentView) != nil && find("decline", in: sheet.contentView) != nil
            }
            guard let escape = NSEvent.keyEvent(with: .keyDown, location: .zero, modifierFlags: [],
                  timestamp: ProcessInfo.processInfo.systemUptime, windowNumber: sheet.windowNumber,
                  context: nil, characters: "\u{1b}", charactersIgnoringModifiers: "\u{1b}", isARepeat: false,
                  keyCode: 53) else { throw ClientError.malformed }
            sheet.sendEvent(escape)
            try await wait("Escape lost the pending review or the draft selection.") {
                window.attachedSheet == nil && window.firstResponder === prompt && prompt.selectedRange() == selection &&
                    store.detail?.pendingDecision == decision && store.draft?.text == "Draft\ntext"
            }
            try await press("reviewDecision")
            try await wait("Review later dismissed the decision instead of the sheet.") {
                find("decline", in: window.attachedSheet?.contentView) != nil
            }
        } else {
            try await wait("The wider window did not expand the review in place.") {
                window.attachedSheet == nil && find("decline", in: window.contentView) != nil
            }
        }
        let host = window.attachedSheet ?? window
        let button = control(NSButton.self, in: host.contentView) { $0.title == "Decline" }
        guard let button, button.isEnabled, !button.visibleRect.isEmpty, button.keyEquivalent.isEmpty else {
            throw ClientError.rejected("The native decline button was not reachable.")
        }
        button.performClick(nil)
        try await wait("Declining the decision lost the draft or focus.") {
            store.detail?.pendingDecision == nil && store.draft?.text == "Draft\ntext" &&
                window.firstResponder === prompt && prompt.selectedRange() == selection
        }
    }

    func verifySessionRename() async throws {
        guard let place = store.detail?.current, place.pinned else { throw ClientError.malformed }
        window.alphaValue = 0
        window.ignoresMouseEvents = true
        window.orderBack(nil)
        window.setFrame(NSRect(origin: window.frame.origin, size: NSSize(width: 810, height: 520)), display: true)
        func edit() async throws -> NSTextView {
            try await wait("The selected session was missing from the sidebar.") {
                (control(NSTableView.self, in: window.contentView)?.selectedRow ?? -1) >= 0
            }
            guard let list = control(NSTableView.self, in: window.contentView) else { throw ClientError.malformed }
            let rect = list.rect(ofRow: list.selectedRow)
            let point = list.convert(NSPoint(x: rect.midX, y: rect.midY), to: nil)
            guard let event = NSEvent.mouseEvent(with: .rightMouseDown, location: point, modifierFlags: [],
                timestamp: ProcessInfo.processInfo.systemUptime, windowNumber: window.windowNumber, context: nil,
                eventNumber: 1, clickCount: 1, pressure: 1),
                let menu = list.menu(for: event), let index = menu.items.firstIndex(where: { $0.title == "Rename…" })
            else { throw ClientError.rejected("The session menu had no Rename action.") }
            menu.performActionForItem(at: index)
            try await wait("Rename did not select the complete title in the sidebar.") {
                guard let editor = window.firstResponder as? NSTextView else { return false }
                return editor.string == place.name && editor.selectedRange() == NSRange(location: 0, length: place.name.utf16.count)
            }
            guard let editor = window.firstResponder as? NSTextView else { throw ClientError.malformed }
            return editor
        }
        let cancelled = try await edit()
        cancelled.setMarkedText("候", selectedRange: NSRange(location: 1, length: 0), replacementRange: cancelled.selectedRange())
        guard cancelled.hasMarkedText() else { throw ClientError.malformed }
        try pressReturn()
        try await Task.sleep(for: .milliseconds(200))
        guard !store.busy, store.detail?.current?.name == place.name else {
            throw ClientError.rejected("Confirming marked text submitted the title.")
        }
        guard window.firstResponder === cancelled else { throw ClientError.rejected("Confirming marked text dismissed the editor.") }
        cancelled.unmarkText()
        cancelled.selectAll(nil)
        cancelled.insertText("Discard", replacementRange: cancelled.selectedRange())
        guard let escape = NSEvent.keyEvent(with: .keyDown, location: .zero, modifierFlags: [],
            timestamp: ProcessInfo.processInfo.systemUptime, windowNumber: window.windowNumber,
            context: nil, characters: "\u{1b}", charactersIgnoringModifiers: "\u{1b}", isARepeat: false,
            keyCode: 53) else { throw ClientError.malformed }
        window.sendEvent(escape)
        try await wait("Escape did not leave the original title.") {
            window.firstResponder is NSTableView && store.detail?.current?.name == place.name
        }
        let field = try await edit()
        let invalid = String(repeating: "é", count: 81)
        field.insertText(invalid, replacementRange: field.selectedRange())
        try pressReturn()
        try await wait("A rejected title was lost.") {
            window.firstResponder === field && field.string == invalid && store.detail?.current?.name == place.name &&
                find("renameError", in: window.contentView) != nil
        }
        field.selectAll(nil)
        field.insertText("Team review", replacementRange: field.selectedRange())
        try pressReturn()
        try await wait("The corrected title did not save or return focus to the list.") {
            store.detail?.current?.name == "Team review" && window.firstResponder is NSTableView
        }
    }

    func verifyComposer() async throws {
        window.alphaValue = 0
        window.ignoresMouseEvents = true
        window.orderBack(nil)
        window.setFrame(NSRect(origin: window.frame.origin, size: NSSize(width: 810, height: 520)), display: true)
        store.chooseMode(.team)
        try await wait("No prompt in the small window.") { control(PromptText.self, in: window.contentView) != nil }
        guard let prompt = control(PromptText.self, in: window.contentView), window.makeFirstResponder(prompt),
              let scroll = prompt.enclosingScrollView else { throw ClientError.malformed }
        prompt.insertText("First line", replacementRange: prompt.selectedRange())
        try await wait("The initial text did not reach the draft.") { store.draft?.text == "First line" }
        let initialHeight = scroll.frame.height
        try pressReturn()
        prompt.insertText("Second line", replacementRange: prompt.selectedRange())
        try await wait("Return did not insert a newline.") { store.draft?.text == "First line\nSecond line" }
        let original = prompt.string
        prompt.insertText(String(repeating: "\nMore", count: 40), replacementRange: prompt.selectedRange())
        try await wait("The composer did not grow within the available height.") {
            scroll.frame.height > initialHeight && scroll.frame.height < 175 && prompt.frame.height > scroll.frame.height
        }
        let selection = prompt.selectedRange()
        window.setFrame(NSRect(origin: window.frame.origin, size: NSSize(width: 1190, height: 780)), display: true)
        try await wait("The resized prompt lost its insertion point.") {
            window.firstResponder === prompt && prompt.selectedRange() == selection &&
                scroll.frame.height > 175 && scroll.frame.height < 270
        }
        prompt.setSelectedRange(NSRange(location: original.utf16.count, length: prompt.string.utf16.count - original.utf16.count))
        prompt.deleteBackward(nil)
        try await wait("The draft did not shrink. Text \(store.draft?.text.count ?? 0), editor \(prompt.string.count), height \(scroll.frame.height).") {
            store.draft?.text == original && scroll.frame.height < 90
        }
        prompt.setMarkedText("候", selectedRange: NSRange(location: 1, length: 0), replacementRange: prompt.selectedRange())
        guard prompt.hasMarkedText() else { throw ClientError.malformed }
        try pressReturn(.command)
        try await Task.sleep(for: .milliseconds(200))
        guard !store.busy, store.detail?.events.isEmpty == true else {
            throw ClientError.rejected("A marked input submitted the draft.")
        }
        prompt.unmarkText()
        guard prompt.string.hasPrefix(original), prompt.string.utf16.count >= original.utf16.count else {
            throw ClientError.rejected("Marked text replaced the existing draft.")
        }
        let suffix = prompt.string.utf16.count - original.utf16.count
        if suffix > 0 {
            prompt.setSelectedRange(NSRange(location: original.utf16.count, length: suffix))
            prompt.deleteBackward(nil)
        }
        try await wait("The draft did not recover from marked text.") { store.draft?.text == original }
        try pressReturn(.command, repeated: true)
        try pressReturn(.command)
        try await wait("Command-Return did not send the draft.") {
            store.detail?.events.last?.text == original && store.draft?.text == ""
        }
    }

    func verifySearchSelection() async throws {
        guard let prompt = control(PromptText.self, in: window.contentView),
              window.makeFirstResponder(prompt) else { throw ClientError.malformed }
        let selection = prompt.selectedRange()
        WorkspaceCommand.search.perform(in: store)
        try await wait("Workspace search did not focus the field.") {
            control(NSSearchField.self, in: window.attachedSheet?.contentView)?.currentEditor() != nil
        }
        guard let sheet = window.attachedSheet,
              let field = control(NSSearchField.self, in: sheet.contentView),
              let editor = field.currentEditor() as? NSTextView else { throw ClientError.malformed }
        editor.insertText(">", replacementRange: NSRange(location: 0, length: 0))
        func marker() -> NSRect? {
            sheet.contentView?.layoutSubtreeIfNeeded()
            guard let mark = find("commandSelection", in: sheet.contentView),
                  let document = mark.enclosingScrollView?.documentView else { return nil }
            let visible = mark.bounds.intersection(mark.visibleRect)
            guard !visible.isEmpty else { return nil }
            // Compare rows in the list, even if scrolling moves the viewport.
            var position = mark.convert(visible, to: document)
            if document.isFlipped { position.origin.y = -position.maxY }
            return position
        }
        var previous: NSRect?
        try await wait("The selected command had no visible marker in the focused search field.") {
            let current = marker()
            defer { previous = current }
            return current?.width == 2 && current == previous && field.stringValue == ">" && sheet.firstResponder === editor
        }
        guard let first = previous else { throw ClientError.malformed }
        editor.doCommand(by: #selector(NSResponder.moveDown(_:)))
        try await wait("Down did not move the selection while keeping the search field active.") {
            guard let next = marker() else { return false }
            return next.midY < first.midY && field.stringValue == ">" && sheet.firstResponder === editor
        }
        editor.doCommand(by: #selector(NSResponder.cancelOperation(_:)))
        try await wait("Escape did not return to the original insertion point.") {
            !store.showSearch && window.attachedSheet == nil && window.firstResponder === prompt &&
                prompt.selectedRange() == selection && prompt.string == "Review the examples."
        }
    }

    private func verifyStream(_ state: Snapshot) async throws {
        let prompts = state.events.filter(\.isPrompt)
        guard prompts.count == 2, state.current?.running == true else { throw ClientError.malformed }
        window.alphaValue = 0
        window.ignoresMouseEvents = true
        window.orderBack(nil)
        window.setFrame(NSRect(origin: window.frame.origin, size: NSSize(width: 1190, height: 780)), display: true)
        func row(_ id: UInt64) -> FixtureMarker? { find("event-\(id)", in: window.contentView) }
        try await wait("The initial response was not in view.") {
            find("liveResponse", in: window.contentView) != nil
        }
        try await press("previousPrompt")
        try await press("previousPrompt")
        try await wait("Previous prompt did not reach the long question.") {
            row(prompts[0].id) != nil && find("foldPrompt", in: window.contentView) != nil
        }
        guard let height = row(prompts[0].id)?.bounds.height else { throw ClientError.malformed }
        try await press("foldPrompt")
        try await wait("The prompt did not fold.") {
            guard let folded = row(prompts[0].id) else { return false }
            return folded.bounds.height < height
        }
        try await press("nextPrompt")
        try await wait("Next prompt did not reach the current question.") { row(prompts[1].id) != nil }
        guard let scroll = row(prompts[1].id)?.enclosingScrollView else { throw ClientError.malformed }
        // Feed only this window's scroll view, without moving the system pointer.
        for (phase, distance) in [(1, 0), (2, 160), (2, 160), (2, 160), (4, 0)] {
            guard let cg = CGEvent(scrollWheelEvent2Source: nil, units: .pixel, wheelCount: 1,
                                   wheel1: Int32(distance), wheel2: 0, wheel3: 0)
            else { throw ClientError.malformed }
            cg.setIntegerValueField(.scrollWheelEventScrollPhase, value: Int64(phase))
            guard let event = NSEvent(cgEvent: cg) else { throw ClientError.malformed }
            scroll.scrollWheel(with: event)
            try await Task.sleep(for: .milliseconds(50))
        }
        try await Task.sleep(for: .milliseconds(300))
        let clip = scroll.contentView
        func offset(_ id: UInt64) -> CGFloat? {
            guard let view = row(id) else { return nil }
            let frame = view.convert(view.bounds, to: clip)
            return clip.bounds.intersects(frame) ? frame.minY - clip.bounds.minY : nil
        }
        guard let first = state.events.first(where: { offset($0.id) != nil }), first.kind == "message",
              let before = offset(first.id) else {
            throw ClientError.rejected("The reader did not move to an earlier message.")
        }
        _ = try await store.api.perform(Command(op: "message", id: state.selected, text: "Begin stream"))
        store.refresh()
        try await wait("The midway update did not arrive.") {
            store.detail?.events.last?.text == "New team message"
        }
        window.setFrame(NSRect(origin: window.frame.origin, size: NSSize(width: 810, height: 520)), display: true)
        try await wait("The response did not reach the last fragment.") {
            store.detail?.live.partial.hasSuffix("Final fragment") == true
        }
        guard let after = offset(first.id), abs(after - before) <= 1 else {
            throw ClientError.rejected("The reader lost its place after streaming and resizing.")
        }
        try await press("latest")
        try await wait("Latest did not return to the streamed response.") {
            guard let response = find("liveResponse", in: window.contentView) else { return false }
            return response.convert(response.bounds, to: clip).maxY <= clip.bounds.maxY + 1
        }
        _ = try await store.api.perform(Command(op: "message", id: state.selected, text: "Interrupt now"))
        store.refresh()
        try await wait("The interrupted response was missing.") {
            guard let last = store.detail?.events.last, last.text == "Stopped." else { return false }
            return row(last.id) != nil && find("liveResponse", in: window.contentView) == nil
        }
    }

    private func verifyCode() async throws {
        let start = ContinuousClock.now
        var feedback = CopyFeedback()
        feedback.record(true, text: "Sample", now: start)
        let first = start.advanced(by: .milliseconds(1500))
        guard feedback.deadline == first else { throw ClientError.malformed }
        feedback.record(true, text: "Sample", now: start.advanced(by: .seconds(1)))
        feedback.expire(first)
        guard feedback.deadline == start.advanced(by: .milliseconds(2500)) else {
            throw ClientError.rejected("The first copy timer cleared the second success.")
        }
        feedback.record(false, text: "Sample")
        guard feedback.deadline == nil, feedback.fallback == "Sample" else {
            throw ClientError.rejected("Failed copying must leave selectable text without success feedback.")
        }
        let board = NSPasteboard.withUniqueName()
        defer { board.releaseGlobally() }
        let source = "\tlet label = \"λ🧇\"\n" + String(repeating: "line", count: 125) + "\n"
        let markdown = "```swift\n" + source + "\n```\n\n~~~unknown\n" + source + "\n~~~"
        host(MarkdownText(source: markdown).environment(\.codePasteboard, board.name), width: 420)
        // Measure the source separately. The system can reserve space for
        // horizontal scroll bars after the first layout pass.
        func sourceSize(_ title: String) -> NSSize? {
            guard let block = find("code-" + title, in: window.contentView),
                  block.bounds.width <= 420 else { return nil }
            return find("codeSource-" + title, in: window.contentView)?.bounds.size
        }
        try await wait("Both long lines must scroll within the column.") {
            guard let first = sourceSize("Swift"), let second = sourceSize("Code") else { return false }
            return first.width > 420 && second.width > 420
        }
        guard let original = sourceSize("Swift"), let other = sourceSize("Code") else { throw ClientError.malformed }
        try await press("wrap-Swift")
        var sizes = ""
        try await wait("Wrap must affect just the chosen code block. " + sizes) {
            guard let wrapped = sourceSize("Swift"), let unchanged = sourceSize("Code") else { return false }
            sizes = "Source sizes \(original) → \(wrapped), \(other) → \(unchanged)."
            return wrapped.width <= 420 && wrapped.height > original.height && unchanged == other
        }
        let copySize = find("copy-Swift", in: window.contentView)?.bounds.size
        try await press("copy-Swift")
        try await wait("Copy feedback should stay beside the selected block without moving the controls.") {
            find("copied-Copy Swift", in: window.contentView) != nil &&
            find("copied-Copy Code", in: window.contentView) == nil &&
            find("copy-Swift", in: window.contentView)?.bounds.size == copySize
        }
        let plain = NSTextView(frame: .zero)
        plain.isRichText = false
        guard plain.readSelection(from: board), plain.string.utf8.elementsEqual(source.utf8) else {
            throw ClientError.rejected("The pasted source changed.")
        }
        try await press("wrap-Swift")
        try await wait("Unwrapping must restore the original size.") {
            sourceSize("Swift") == original && sourceSize("Code") == other
        }
        var opened: ReviewFinding.Evidence?
        host(MarkdownText(source: "- **High** `Sources/Workspace/Navigation.swift:12` Loses the draft", evidence: { opened = $0 }), width: 420)
        try await press("evidence")
        try await wait("A review reference did not open its file and line.") {
            opened == ReviewFinding.Evidence("Sources/Workspace/Navigation.swift:12")
        }
    }

    func verifyWorkspacePanes() async throws {
        guard let prompt = control(PromptText.self, in: window.contentView),
              !store.detailsVisible, !store.showFiles, window.makeFirstResponder(prompt)
        else { throw ClientError.rejected("The workspace did not start with the conversation and sidebar.") }
        let selection = prompt.selectedRange()

        func invoke(_ command: WorkspaceCommand) async throws {
            try await wait("Toolbar route unavailable: " + command.shortcut.title) {
                let items = window.toolbar?.visibleItems ?? []
                let button = items.first { $0.tag == command.rawValue && $0.isEnabled }
                let more = items.compactMap { $0 as? NSMenuToolbarItem }.first
                let menu = more?.menu.items.first { $0.tag == command.rawValue && $0.isEnabled }
                if let button, let action = button.action {
                    return NSApp.sendAction(action, to: button.target, from: button)
                }
                if let menu, let action = menu.action {
                    return NSApp.sendAction(action, to: menu.target, from: menu)
                }
                return false
            }
        }

        try await invoke(.files)
        try await wait("Files did not open at the compact width.") {
            store.reviewSelected && find("files", in: window.contentView) != nil
        }
        window.setFrame(NSRect(origin: window.frame.origin, size: NSSize(width: 1440, height: 900)), display: true)
        try await wait("Files and the conversation did not share the work area.") {
            find("conversation", in: window.contentView) != nil && find("files", in: window.contentView) != nil
        }
        try await invoke(.details)
        try await wait("Details did not open alongside work.") {
            find("details", in: window.contentView) != nil
        }
        window.setFrame(NSRect(origin: window.frame.origin, size: NSSize(width: 810, height: 520)), display: true)
        try await wait("Details did not yield to work.") {
            store.detailsVisible && find("details", in: window.contentView) == nil &&
                store.showFiles && find("sidebar", in: window.contentView) != nil &&
                find(store.reviewSelected ? "files" : "conversation", in: window.contentView) != nil
        }
        // A focused prompt stays visible when the split collapses.
        if !store.reviewSelected {
            try await invoke(.files)
            try await wait("The Files route did not switch the compact work surface.") {
                store.reviewSelected && find("files", in: window.contentView) != nil
            }
        }
        try await invoke(.files)
        try await wait("Closing Files lost the original conversation or insertion point.") {
            !store.showFiles && find("conversation", in: window.contentView) != nil &&
                window.firstResponder === prompt && prompt.selectedRange() == selection &&
                prompt.string == "Review the examples." && store.draft?.text == prompt.string
        }
        window.setFrame(NSRect(origin: window.frame.origin, size: NSSize(width: 1190, height: 780)), display: true)
        try await wait("Details did not return after widening the window.") {
            find("details", in: window.contentView) != nil
        }
        try await invoke(.details)
        try await wait("Toggling Details disturbed the prompt.") {
            !store.detailsVisible && find("details", in: window.contentView) == nil &&
                window.firstResponder === prompt && prompt.selectedRange() == selection
        }
    }

    func verifyReadingSize() async throws {
        guard let menu = NSApp.mainMenu?.item(withTitle: "View")?.submenu?
                .item(withTitle: "Conversation Text Size")?.submenu,
              let prompt = control(PromptText.self, in: window.contentView),
              window.makeFirstResponder(prompt) else {
            throw ClientError.rejected("The conversation size menu or prompt was missing.")
        }
        let selection = NSRange(location: 7, length: 3)
        prompt.setSelectedRange(selection)
        for (name, points) in [("Large", 17.0), ("Extra Large", 20.0), ("Default", 14.0)] {
            menu.update()
            guard let item = menu.item(withTitle: name), item.isEnabled, let action = item.action,
                  NSApp.sendAction(action, to: item.target, from: item) else {
                throw ClientError.rejected("Couldn’t change the conversation text size.")
            }
            try await wait("Text size did not reach the active prompt.") {
                prompt.font?.pointSize == CGFloat(points) && find("transcriptEntry", in: window.contentView) != nil
            }
            menu.update()
            guard item.state == .on, menu.items.filter({ $0.state == .on }).count == 1,
                  window.firstResponder === prompt, prompt.selectedRange() == selection,
                  prompt.string == "Review the examples.", store.draft?.text == prompt.string else {
                throw ClientError.rejected("Changing text size disturbed the prompt or the selected size.")
            }
        }
    }

    func edit(_ key: String, in target: WorkspaceTextView) throws {
        guard let menu = NSApp.mainMenu?.item(withTitle: "Edit")?.submenu,
              let item = menu.items.first(where: { $0.keyEquivalent == key }),
              item.keyEquivalentModifierMask == .command, item.target == nil,
              let action = item.action, window.firstResponder === target, target.validateMenuItem(item) else {
            throw ClientError.rejected("Edit menu unavailable for ⌘\(key).")
        }
        // An accessory app in a hidden fixture may have no key window.
        // AppKit still has a first responder inside our fixture window.
        let recipient = NSApp.keyWindow === window ? nil : window.firstResponder
        guard NSApp.sendAction(action, to: recipient, from: item) else {
            throw ClientError.rejected("The focused editor could not perform ⌘\(key).")
        }
    }

    func verifyDocument(id: UInt64) async throws {
        let draft = DocumentDraft(id: id, name: "Original", text: "Body")
        store.editor = draft
        store.sidebarVisible = true
        store.detailsVisible = false
        window.contentView = NSHostingView(rootView: WorkspaceView(store: store))
        window.setContentSize(NSSize(width: 1190, height: 780))
        try await wait("Document fields did not load.") {
            control(NSTextField.self, in: window.contentView) { $0.placeholderString == "Document name" } != nil &&
                control(WorkspaceTextView.self, in: window.contentView)?.window === window
        }
        try await wait("New document name did not receive focus.") {
            control(NSTextField.self, in: window.contentView) { $0.placeholderString == "Document name" }?.currentEditor() != nil
        }
        guard let title = control(NSTextField.self, in: window.contentView, matching: { $0.placeholderString == "Document name" }),
              let body = control(WorkspaceTextView.self, in: window.contentView),
              let scroll = body.enclosingScrollView, window.makeFirstResponder(body) else {
            throw ClientError.rejected("Could not focus the document.")
        }
        body.insertText("Edited ", replacementRange: NSRange(location: 0, length: 0))
        body.breakUndoCoalescing()
        try await wait("Document edit did not reach the draft.") { store.editor?.text == "Edited Body" }
        let selected = NSRange(location: 2, length: 3)
        body.setSelectedRange(selected)
        for width in [CGFloat(810), CGFloat(1190)] {
            window.setContentSize(NSSize(width: width, height: 520))
            try await wait("Resizing lost the document selection or its preview.") {
                let work = store.workPlacement(width).work
                let expected = work < 768 ? work - 36 : (work - 48) / 2
                return abs(scroll.frame.width - expected) < 2 && body.window === window &&
                    window.firstResponder === body && body.selectedRange() == selected && body.tabUndo.canUndo
            }
        }
        guard window.makeFirstResponder(title), let field = title.currentEditor() as? NSTextView,
              field.undoManager !== body.undoManager, field.string == draft.name else {
            throw ClientError.rejected("The title and document share undo state.")
        }
        field.setSelectedRange(NSRange(location: 0, length: 0))
        guard let key = NSEvent.keyEvent(with: .keyDown, location: .zero, modifierFlags: [],
                                        timestamp: ProcessInfo.processInfo.systemUptime, windowNumber: window.windowNumber,
                                        context: nil, characters: "x", charactersIgnoringModifiers: "x",
                                        isARepeat: false, keyCode: 7) else { throw ClientError.malformed }
        field.keyDown(with: key)
        field.breakUndoCoalescing()
        try await wait("The title edit did not reach the draft.") { store.editor?.name == "xOriginal" }
        for (key, expected) in [("z", draft.name), ("Z", "xOriginal"), ("z", draft.name), ("Z", "xOriginal")] {
            guard let menu = NSApp.mainMenu?.item(withTitle: "Edit")?.submenu,
                  let item = menu.items.first(where: { $0.keyEquivalent == key }),
                  item.target == nil, let action = item.action, window.firstResponder === field else {
                throw ClientError.rejected("Title undo or redo unavailable.")
            }
            let recipient: AnyObject? = NSApp.keyWindow === window ? nil : (field.responds(to: action) ? field : window)
            guard NSApp.sendAction(action, to: recipient, from: item) else {
                throw ClientError.rejected("Title undo or redo action failed.")
            }
            try await wait("Title undo or redo did not preserve the document.") {
                store.editor?.name == expected && store.editor?.text == "Edited Body" &&
                    field.string == expected && body.string == "Edited Body"
            }
        }
        guard window.makeFirstResponder(body) else { throw ClientError.malformed }
        try edit("z", in: body)
        try await wait("Body undo changed the title.") {
            store.editor?.name == "xOriginal" && store.editor?.text == draft.text && title.stringValue == "xOriginal"
        }
        try edit("f", in: body)
        try await wait("Find did not open in the document.") { scroll.isFindBarVisible }
    }

    func verifySplit(id: UInt64, folder: String) async throws {
        func draft(_ path: String) async throws -> ProjectDraft {
            let file = try await store.api.files(id: id, path: path, folder: folder)
            guard let draft = ProjectDraft(id: id, folder: folder, path: path, file: file) else {
                throw ClientError.rejected("Could not open split fixture.")
            }
            return draft
        }
        let editor = EditorTabs(try await draft("Sources/main.swift"))
        editor.toggleSplit()
        editor.open(try await draft("Tests/main.swift"))
        guard let right = editor.right else { throw ClientError.rejected("No second editor pane.") }
        let left = editor.left
        store.fileEditor = editor
        window.alphaValue = 0
        window.ignoresMouseEvents = true
        window.contentView = NSHostingView(rootView: WorkspaceView(store: store))
        window.setContentSize(NSSize(width: 1190, height: 780))
        window.orderBack(nil)
        try await wait("Split panes did not attach with distinct labels.") {
            left.surface.view.window === window && right.surface.view.window === window &&
                left.surface.view.accessibilityLabel() == "Left pane, File contents, Sources/main.swift" &&
                right.surface.view.accessibilityLabel() == "Right pane, File contents, Tests/main.swift"
        }
        for tab in [left, right] {
            let view = tab.surface.view
            guard window.makeFirstResponder(view) else { throw ClientError.malformed }
            try await wait("Focus did not select the active pane.") { editor.active === tab && window.firstResponder === view }
            view.insertText("// draft\n", replacementRange: NSRange(location: 0, length: 0))
            view.breakUndoCoalescing()
            try await wait("The file draft did not change.") { tab.dirty }
        }
        let selection = NSRange(location: 3, length: 4)
        left.surface.view.setSelectedRange(selection)
        right.surface.view.resizeSource(by: 2)
        WorkspaceCommand.changes.perform(in: store)
        try await wait("Opening Changes did not hide both buffers.") {
            store.showChanges && left.surface.view.isHiddenOrHasHiddenAncestor && right.surface.view.isHiddenOrHasHiddenAncestor
        }
        store.commitMessage = "Review both files"
        WorkspaceCommand.files.perform(in: store)
        try await wait("Files unavailable while the editor is open.") { store.showFiles && !store.showChanges }
        guard store.fileEditor === editor, !store.canNavigate, store.commitMessage == "Review both files" else {
            throw ClientError.rejected("Changing work surfaces lost the editor or the commit draft.")
        }
        store.commitMessage = ""
        WorkspaceCommand.focusEditor.perform(in: store)
        try await wait("Editor visible \(store.showingEditor), review \(store.reviewSelected), right active \(editor.active === right), hidden \(right.surface.view.isHiddenOrHasHiddenAncestor), responder \(String(describing: window.firstResponder.map { type(of: $0) }))") {
            store.showingEditor && editor.active === right && window.firstResponder === right.surface.view
        }
        window.setContentSize(NSSize(width: 810, height: 520))
        try await wait("Compact editor lost its split or exposed the inactive pane.") {
            editor.split && editor.active === right && left.surface.view.isHiddenOrHasHiddenAncestor &&
                !right.surface.view.isHiddenOrHasHiddenAncestor && right.surface.view.visibleRect.width >= 300
        }
        editor.focusOther()
        try await wait("The hidden file could not be activated.") {
            editor.active === left && !left.surface.view.isHiddenOrHasHiddenAncestor &&
                right.surface.view.isHiddenOrHasHiddenAncestor && window.firstResponder === left.surface.view
        }
        window.setContentSize(NSSize(width: 1190, height: 780))
        try await wait("Split presentation did not resume.") {
            !left.surface.view.isHiddenOrHasHiddenAncestor && !right.surface.view.isHiddenOrHasHiddenAncestor &&
                left.surface.view.visibleRect.width >= 300 && right.surface.view.visibleRect.width >= 300
        }
        guard left.selection == selection, left.surface.view.sourceSize == 13, right.surface.view.sourceSize == 15,
              left.dirty, right.dirty else { throw ClientError.rejected("The split changed a draft or selection.") }
        for (tab, other) in [(left, right), (right, left)] {
            let view = tab.surface.view
            let untouched = other.text
            guard window.makeFirstResponder(view) else { throw ClientError.malformed }
            try await wait("Focus did not return to the correct pane.") { editor.active === tab && window.firstResponder === view }
            try edit("z", in: view)
            try await wait("Undo affected the other pane.") { !tab.dirty && other.text == untouched }
            try edit("f", in: view)
            try await wait("Find opened outside the active pane.") {
                tab.surface.scroll.isFindBarVisible && !other.surface.scroll.isFindBarVisible
            }
            tab.surface.scroll.isFindBarVisible = false
        }
    }
}
