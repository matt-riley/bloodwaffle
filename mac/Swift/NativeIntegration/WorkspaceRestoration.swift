import AppKit
import WaffleCore

extension NativeIntegration {
    static func verifyWorkspaceRestoration(api: WorkspaceAPI, code: ProjectDraft, nextToken: String,
                                           notes: ProjectDraft, blank: ProjectDraft, match: SourceJump,
                                           line: SourceJump) async throws {
        try PrivateRecordChecks.run()
        verifyTabLabels()
        try verifyGeometry(api: api)
        let temp = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        try FileManager.default.createDirectory(at: temp, withIntermediateDirectories: true,
                                                attributes: [.posixPermissions: 0o700])
        defer { try? FileManager.default.removeItem(at: temp) }
        let archive = WorkspaceArchive(directory: temp)
        precondition(archive.load().isEmpty)

        let tabs = EditorTabs(notes)
        let left = tabs.active
        let leftCursor = NSRange(location: 1, length: 0)
        left.surface.view.setSelectedRange(leftCursor)
        tabs.toggleSplit()
        var other = blank
        other.jump = SourceJump(range: NSRange(location: 2, length: 0))
        tabs.open(other)
        tabs.active.pendingScrollY = 618
        tabs.open(code)
        let right = tabs.active
        tabs.select(right, jump: match)
        tabs.select(right, jump: line)
        tabs.travel(backwards: true)
        tabs.splitFraction = 0.38
        left.surface.view.insertText("private unsaved text", replacementRange: leftCursor)
        left.surface.view.setSelectedRange(leftCursor)
        precondition(left.dirty && tabs.canGoForward && tabs.canGoBack)

        let window = WindowLayout(who: 1, selection: code.id, editor: tabs.layout,
                                  frame: NSRect(x: -1200, y: 80, width: 900, height: 640))
        let otherWindow = WindowLayout(who: 1, selection: 1,
                                       frame: NSRect(x: 80, y: 40, width: 1190, height: 780))
        try archive.save([window, otherWindow])
        let archiveText = try String(contentsOf: archive.url, encoding: .utf8)
        let permissions = try FileManager.default.attributesOfItem(atPath: archive.url.path)[.posixPermissions] as? Int
        precondition(permissions == 0o600)
        precondition(!archiveText.contains("private unsaved text") && !archiveText.contains("let title"))
        precondition(!archiveText.contains(code.token) && !archiveText.contains(notes.token))
        let layouts = archive.load()
        precondition(layouts == [window, otherWindow])
        try FileManager.default.setAttributes([.posixPermissions: 0o644], ofItemAtPath: archive.url.path)
        precondition(archive.load().isEmpty, "A world-readable layout is not a trusted recovery record")
        precondition(archive.restore().warning?.contains("native-workspace-v1.json") == true)
        try FileManager.default.setAttributes([.posixPermissions: 0o600], ofItemAtPath: archive.url.path)
        precondition(archive.load() == layouts)

        // Always use current, authenticated file reads, even for hidden tabs.
        let restored = WorkspaceStore(api: api, restoring: layouts[0])
        defer { restored.close() }
        precondition(restored.windowLayout == window)
        restored.refresh()
        for _ in 0..<150 where restored.fileEditor == nil {
            try await Task.sleep(for: .milliseconds(30))
        }
        guard let reopened = restored.fileEditor else { preconditionFailure("Editor not restored") }
        precondition(!reopened.hasChanges && reopened.layout == window.editor)
        precondition(restored.windowLayout.frame == window.frame)
        precondition(reopened.active === reopened.right && reopened.active.path == code.path)
        precondition(reopened.left.selection == leftCursor && reopened.active.selection == match.range)
        precondition(reopened.left.text == "One " + notes.text)
        precondition(reopened.active.base.token == nextToken && reopened.active.text.contains("count = 43"))
        precondition(reopened.tabs[1].text == "Two" && reopened.tabs[1].selection == other.jump?.range)
        precondition(reopened.tabs[1].pendingScrollY == 618)
        reopened.travel(backwards: false)
        precondition(reopened.active.selection == line.range)
        reopened.travel(backwards: true)
        precondition(reopened.active.selection == match.range)
        reopened.travel(backwards: true)
        precondition(reopened.active.path == code.path && reopened.active.selection.location == 0)
        reopened.travel(backwards: true)
        precondition(reopened.active.path == other.path && reopened.active.selection == other.jump?.range)
        precondition(reopened.active.pendingScrollY == nil, "A history jump supersedes a saved viewport")
        reopened.remove(reopened.active)
        precondition(!reopened.layout.back.contains { $0.path == other.path })
        precondition(!reopened.layout.forward.contains { $0.path == other.path })
        precondition(restored.showingEditor)
        restored.editorSelected = false
        restored.openFile(reopened.left.base)
        precondition(restored.showingEditor && restored.fileEditor === reopened && reopened.active === reopened.left)
        restored.fileEditor = nil
        precondition(restored.windowLayout.editor == nil)

        let tooFar = NSRange(location: Int.max, length: Int.max)
        let bad = ["../outside", "/absolute", "Samples/binary", "Samples/large", "Samples/missing",
                   "Samples", "Samples//empty", "./Samples/empty", ""].map { EditorLocation(path: $0, range: tooFar) }
        let kept = EditorLocation(path: other.path, range: tooFar)
        let stale = EditorLayout(folder: code.folder, tabs: bad + [kept, kept], active: "Samples/missing",
                                 left: "Samples/missing", right: other.path, split: true, fraction: 1.5,
                                 back: bad, forward: [kept])
        let files = try await stale.loadFiles(api: api, id: code.id)
        let partial = EditorTabs(restoring: stale, files: files)
        precondition(files.count == 1 && partial?.active.path == other.path && partial?.split == false)
        precondition(partial?.active.selection == NSRange(location: 3, length: 0))
        precondition(partial?.canGoBack == false && partial?.canGoForward == false)
        precondition(EditorTabs(restoring: stale, files: []) == nil)
        let repeating = EditorTabs(notes)
        repeating.open(blank)
        let removed = repeating.active
        repeating.cycle(-1)
        repeating.remove(removed)
        precondition(!repeating.canGoBack && !repeating.canGoForward)
        let missing = WorkspaceStore(api: api, restoring: WindowLayout(who: 1, selection: code.id, editor: stale))
        defer { missing.close() }
        missing.refresh()
        for _ in 0..<150 where missing.fileEditor == nil { try await Task.sleep(for: .milliseconds(30)) }
        precondition(missing.restoreNotice != nil && missing.fileEditor?.tabs.count == 1)
        let inside = EditorLocation(path: other.path, range: NSRange(location: 1, length: 0))
        precondition(inside.range(in: "🧇x") == NSRange(location: 0, length: 0))
        let negative = EditorLocation(path: other.path, range: NSRange(location: -1, length: -1))
        precondition(negative.range(in: "") == NSRange(location: 0, length: 0))

        let moved = EditorLayout(folder: code.folder + "/elsewhere", tabs: [kept], active: other.path,
                                 left: other.path, right: nil, split: false, fraction: 0.5, back: [], forward: [])
        let mismatch = WorkspaceStore(api: api, restoring: WindowLayout(who: 1, selection: code.id, editor: moved))
        defer { mismatch.close() }
        mismatch.refresh()
        for _ in 0..<150 where mismatch.detail == nil { try await Task.sleep(for: .milliseconds(30)) }
        precondition(mismatch.fileEditor == nil && mismatch.restoreNotice != nil && mismatch.windowLayout.editor == nil)

        let skipped = WorkspaceStore(api: api, restoring: window)
        defer { skipped.close() }
        skipped.refresh()
        skipped.skipRestore()
        for _ in 0..<150 where skipped.detail == nil { try await Task.sleep(for: .milliseconds(30)) }
        precondition(skipped.detail != nil && skipped.fileEditor == nil && skipped.windowLayout.editor == nil)

        // An in-flight load must never win a race with a session switch.
        let switched = WorkspaceStore(api: api, restoring: window)
        defer { switched.close() }
        switched.refresh()
        switched.select(otherWindow.selection)
        for _ in 0..<150 where switched.detail == nil { try await Task.sleep(for: .milliseconds(30)) }
        precondition(switched.detail?.selected == 1 && switched.windowLayout.selection == otherWindow.selection)
        precondition(switched.windowLayout.frame == window.frame)
        try archive.save([WindowLayout(who: 9, selection: code.id, editor: tabs.layout), otherWindow])
        precondition(archive.load() == [otherWindow])
        try Data("not JSON".utf8).write(to: archive.url)
        precondition(archive.load().isEmpty)
        try archive.save([otherWindow])
        precondition(archive.load() == [otherWindow])
    }

    private static func verifyTabLabels() {
        let paths = ["main.swift", "src/main.swift", "Tests/src/main.swift", "lib/main.swift"] +
            (1...11).map { "src/file-\($0).swift" }
        let files = paths.map {
            ProjectDraft(id: 1, folder: "/project", path: $0,
                         file: ProjectFiles(directory: false, files: [], text: "", preview: "", root: nil,
                                            editToken: "fixture"))!
        }
        let tabs = EditorTabs(files[0])
        for file in files.dropFirst() { tabs.open(file) }
        precondition(tabs.tabs.count == 15)
        let labels = tabs.labels
        precondition(tabs.tabs.prefix(4).map { labels[$0.id] } ==
                     ["main.swift — /", "main.swift — /src", "main.swift — Tests/src", "main.swift — lib"])
        precondition(labels[tabs.active.id] == "file-11.swift")
        let source = tabs.tabs[1]
        tabs.select(source)
        tabs.openBeside(tabs.tabs[2])
        precondition(tabs.left === source && tabs.right?.path == "Tests/src/main.swift")
        tabs.remove(tabs.active)
        precondition(tabs.labels[source.id] == "main.swift — src")
        precondition(tabs.tabs.count == 14)
    }

    private static func verifyGeometry(api: WorkspaceAPI) throws {
        let primary = NSRect(x: 0, y: 40, width: 1440, height: 820)
        let secondary = NSRect(x: -1600, y: -200, width: 1600, height: 980)
        let saved = NSRect(x: -1500, y: -120, width: 1190, height: 780)
        precondition(WorkspaceGeometry.restoredFrame(saved, screens: [primary, secondary]) == saved)
        precondition(WorkspaceGeometry.restoredFrame(saved, screens: [primary]) == NSRect(x: 0, y: 40, width: 1190, height: 780))
        let tooSmall = NSRect(x: 1280, y: 800, width: 300, height: 200)
        precondition(WorkspaceGeometry.restoredFrame(tooSmall, screens: [primary]) ==
                     NSRect(x: 630, y: 340, width: 810, height: 520))
        let oversized = NSRect(x: -50, y: 0, width: 2200, height: 900)
        precondition(WorkspaceGeometry.restoredFrame(oversized, screens: [primary]) == primary)
        precondition(WorkspaceGeometry.restoredFrame(.zero, screens: [primary]) == nil)
        precondition(WorkspaceGeometry.restoredFrame(.infinite, screens: [primary]) == nil)
        let tiny = NSRect(x: 0, y: 40, width: 780, height: 500)
        precondition(WorkspaceGeometry.restoredFrame(saved, screens: [tiny]) ==
                     NSRect(x: 0, y: 20, width: 810, height: 520))
        precondition(WorkspaceGeometry.restoredFrame(saved, screens: []) == nil)
        let corrupt = Data(#"{"who":1,"selection":2,"frame":"broken","geometry":false}"#.utf8)
        let decoded = try JSONDecoder().decode(WindowLayout.self, from: corrupt)
        precondition(decoded.selection == 2 && decoded.frame == nil && decoded.geometry == nil)
        let fresh = WorkspaceStore(api: api)
        defer { fresh.close() }
        precondition(fresh.sidebarVisible && !fresh.detailsVisible && !fresh.showFiles)
        precondition(fresh.windowLayout.geometry == nil)
        let geometry = WorkspaceGeometry(detailsVisible: true)
        let regular = geometry.placement(width: 1440, files: true)
        precondition(regular.sidebar == 240 && regular.details == 264)
        precondition(regular.conversation >= 420 && regular.review >= 360)
        let work = geometry.placement(width: 1190, files: true)
        precondition(work.details == 0 && work.review >= 360 && work.conversation >= 420)
        let compact = geometry.placement(width: 810, files: true)
        precondition(compact.sidebar == 240 && compact.details == 0 && compact.review == 0)
        precondition(geometry.placement(width: 1440, files: true) == regular)
        precondition(geometry.placement(width: 628, files: true).sidebar == 0)
        precondition(geometry.placement(width: 629, files: true).sidebar == 208)
        precondition(geometry.placement(width: 1021, files: true).review == 0)
        precondition(geometry.placement(width: 1022, files: true).review == 360)
        precondition(geometry.placement(width: 1262, files: true).details == 0)
        precondition(geometry.placement(width: 1263, files: true).details == 240)

        let single = geometry.placement(width: 1190, files: true, editor: true)
        precondition(single.review >= 420 && single.conversation >= 420 && single.details == 0)
        let split = geometry.placement(width: 1190, files: true, editor: true, split: true)
        precondition(split.review == 0 && split.work >= 841)
        let wide = geometry.placement(width: 1600, files: true, editor: true, split: true)
        precondition(wide.review >= 841 && wide.conversation >= 420)
        let narrow = geometry.placement(width: 810, files: true, editor: true, split: true)
        precondition(narrow.review == 0 && narrow.work >= 420 && narrow.work < 841)

        let custom = WorkspaceGeometry(sidebarVisible: false, detailsVisible: true,
                                       sidebarWidth: 276, detailsWidth: 312)
        fresh.geometry = custom
        fresh.showFiles = true
        let bytes = try JSONEncoder().encode(fresh.windowLayout)
        let restored = WorkspaceStore(api: api, restoring: try JSONDecoder().decode(WindowLayout.self, from: bytes))
        defer { restored.close() }
        precondition(restored.geometry == custom && !restored.showFiles)
        fresh.geometry.sidebarVisible = true
        precondition(!restored.sidebarVisible && fresh.sidebarVisible)
        let unsafe = WindowLayout(who: 1, selection: 2, geometry: WorkspaceGeometry(sidebarWidth: -10, detailsWidth: 10000))
        let clamped = WorkspaceStore(api: api, restoring: unsafe)
        defer { clamped.close() }
        precondition(clamped.geometry.sidebarWidth == 208 && clamped.geometry.detailsWidth == 320)
        let other = WorkspaceStore(api: api, restoring: WindowLayout(who: 9, selection: 2, geometry: custom, frame: saved))
        defer { other.close() }
        precondition(other.geometry == WorkspaceGeometry() && other.windowLayout.frame == nil)
    }
}
