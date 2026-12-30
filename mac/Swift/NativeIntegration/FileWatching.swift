import AppKit
import CoreServices
import WaffleCore

extension NativeIntegration {
    static func verifyTreeWatching() async throws {
        let files = FileManager.default
        let base = files.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        let folder = base.appendingPathComponent("Project")
        let moved = base.appendingPathComponent("Moved")
        try files.createDirectory(at: folder, withIntermediateDirectories: true)
        defer { try? files.removeItem(at: base) }
        typealias Root = ProjectFileWatcher.TreeRoot
        typealias Status = ProjectFileWatcher.TreeStatus
        let batch = ProjectFileWatcher.TreeEvents()
        let edit = FSEventStreamEventFlags(kFSEventStreamEventFlagItemModified)
        let changed = FSEventStreamEventFlags(kFSEventStreamEventFlagRootChanged)
        for _ in 0..<24 { [edit].withUnsafeBufferPointer(batch.receive) }
        var iterator = batch.channel.stream.makeAsyncIterator()
        let ordinary = await iterator.next()
        [edit, changed | edit, edit].withUnsafeBufferPointer(batch.receive)
        [edit].withUnsafeBufferPointer(batch.receive)
        let invalidation = await iterator.next()
        let finished = await iterator.next()
        precondition(ordinary == .live && invalidation == .invalidated && finished == nil)
        let original = Root(folder.path)!
        let file = folder.appendingPathComponent("ordinary.txt")
        try files.createSymbolicLink(at: base.appendingPathComponent("Link"), withDestinationURL: folder)
        precondition(Root(base.appendingPathComponent("Link").path) == nil)
        func wait(_ label: String, until ready: () -> Bool) async throws {
            let deadline = ContinuousClock.now + .seconds(10)
            while !ready() {
                precondition(ContinuousClock.now < deadline, "Missing watcher event: \(label)")
                try await Task.sleep(for: .milliseconds(20))
            }
        }
        var updates = [Status]()
        var running = 0, started = 0
        func watch(_ root: Root) -> Task<Void, Never> {
            updates = []
            return Task {
                running += 1
                started += 1
                defer { running -= 1 }
                await ProjectFileWatcher.observeTree(root) { event in updates.append(event) }
            }
        }
        let first = watch(original)
        try await wait("initial observation") { updates.first == .live }
        for i in 0..<24 { try Data("edit \(i)".utf8).write(to: file, options: .atomic) }
        try await wait("ordinary edits") { updates.count > 1 }
        precondition(updates.allSatisfy { $0 == .live } && original.current)
        try files.moveItem(at: folder, to: moved)
        try files.createDirectory(at: folder, withIntermediateDirectories: false)
        try Data("replacement".utf8).write(to: file)
        try await wait("rename and replacement") { updates.last == .invalidated && running == 0 }
        await first.value
        precondition(!original.current)
        // A selection change must not attach to the replacement.
        await watch(original).value
        precondition(updates == [.invalidated])
        try files.removeItem(at: folder)
        try files.moveItem(at: moved, to: folder)
        precondition(original.current)
        let second = watch(original)
        try await wait("original folder restored") { updates.first == .live }
        try files.removeItem(at: folder)
        try await wait("removed root") { updates.last == .invalidated && running == 0 }
        await second.value
        try files.createDirectory(at: folder, withIntermediateDirectories: false)
        await watch(original).value
        precondition(updates == [.invalidated])
        let recreated = Root(folder.path)!
        let cancelled = watch(recreated)
        cancelled.cancel()
        await cancelled.value
        precondition(updates.isEmpty)
        for _ in 0..<12 {
            let next = watch(recreated)
            try await wait("selection change") { updates.first == .live }
            next.cancel()
            await next.value
            precondition(running == 0)
        }
        precondition(started == 17 && running == 0)
    }

    static func verifyMergeRules() {
        func merged(_ original: String, _ local: String, _ disk: String, _ expected: String?) {
            let plan = ThreeWayMerge(base: original, mine: local, disk: disk)
            let result = plan.result([:])
            precondition((expected == nil && result == nil) || (expected != nil && result?.utf8.elementsEqual(expected!.utf8) == true))
            for change in plan.changes {
                for (input, range, expected) in [(original, change.originalRange, change.original),
                                                 (local, change.mineRange, change.mine),
                                                 (disk, change.diskRange, change.disk)] {
                    precondition((input as NSString).substring(with: range).utf8.elementsEqual(expected.utf8))
                }
            }
            // Every partition must reproduce each input exactly, including
            // empty files, deleted lines and absent final newlines.
            for (choice, input) in [(ThreeWayMerge.Choice.base, original), (.mine, local), (.disk, disk)] {
                let choices = Dictionary(uniqueKeysWithValues: plan.changes.map { ($0.id, choice) })
                precondition(plan.result(choices)?.utf8.elementsEqual(input.utf8) == true)
            }
        }
        let point = EditorLocation(path: "a", range: NSRange(location: 7, length: 2))
        let mapped = point.relocated(from: "long\nA 🧇", to: "x\nA 🧇")
        precondition(mapped == NSRange(location: 4, length: 2))
        merged("", "", "", "")
        merged("", "mine", "disk", nil)
        merged("a\nb\n", "A\nb\n", "a\nB\n", "A\nB\n")
        merged("a\nb\nc", "a\nc", "a\nb\nC", "a\nC")
        merged("a\nb\n", "a\nM\nb\n", "a\nD\nb\n", nil)
        merged("a\nb\n", "a\nM\nb\n", "a\nD\n", "a\nM\nD\n")
        merged("a\nb", "a\nb\n", "A\nb", "A\nb\n")
        merged("a\n", "A", "a\nb\n", nil)
        merged("a\n", "a\nb\n", "A", nil)
        merged("a\n", "A\n", "a\nb\n", "A\nb\n")
        let crossing = ThreeWayMerge(base: "a\nb\n", mine: "X", disk: "A\nb\nC\n")
        precondition(crossing.changes.count == 1 && crossing.result([:]) == nil)
        merged("a\nb\nc\n", "A\nb\nC\n", "replacement\n", nil)
        merged("a\nb\n", "a\n", "a\nB\n", nil)
        merged("one\n", "", "", "")
        merged("original\n", "same\n", "same\n", "same\n")
        merged("é\n🧇\n", "e\u{301}\n🧇\n", "é\nλ\n", "e\u{301}\nλ\n")
        merged("x\nx\nx", "m\nx\nx", "x\nx\nd", "m\nx\nd")
        let long = (1...4_000).map { "line \($0)\n" }.joined()
        let mine = long.replacingOccurrences(of: "line 1\n", with: "start\n")
            .replacingOccurrences(of: "line 4000\n", with: "end\n")
        merged(long, mine, long.replacingOccurrences(of: "line 2222\n", with: "middle\n"),
               mine.replacingOccurrences(of: "line 2222\n", with: "middle\n"))
        let both = ThreeWayMerge(base: "base\r\n", mine: "local\r\n", disk: "external\r\n")
        precondition(both.result([0: .both]) == "local\r\nexternal\r\n")
        for separator in ["\r\n", "\n"] {
            let prefix = "first" + separator
            let noEnd = ThreeWayMerge(base: prefix + "base", mine: prefix + "mine", disk: prefix + "disk")
            precondition(noEnd.result([0: .both]) == prefix + "mine" + separator + "disk")
        }
        let mixed = "a\nb\r\n"
        let mixedEnd = ThreeWayMerge(base: mixed + "base", mine: mixed + "mine", disk: mixed + "disk")
        precondition(mixedEnd.result([0: .both]) == mixed + "mine\r\ndisk")
        let onlyLine = ThreeWayMerge(base: "base\r\n", mine: "mine", disk: "disk")
        precondition(onlyLine.result([0: .both]) == "mine\r\ndisk")
        let plan = ThreeWayMerge(base: "1\n2\n3", mine: "L\n2\nX", disk: "R\n2\nY")
        precondition(plan.unresolved([:]) == [0, 1] && plan.result([0: .disk]) == nil)
        precondition(plan.result([0: .mine, 1: .both]) == "L\n2\nX\nY")
        precondition(plan.result([0: .disk, 1: .base]) == "R\n2\n3")
        let original = "head\n---\n1\n2\n3", local = "head\n---\nL\n2\nX"
        let before = ThreeWayMerge(base: original, mine: local, disk: "head\n---\nR\n2\né")
        let after = ThreeWayMerge(base: original, mine: local, disk: "new\n---\nR\n2\ne\u{301}")
        let retained = after.retained([0: .both, 1: .disk], from: before)
        precondition(retained == [1: .both] && after.unresolved(retained) == [2])
        let preview = plan.preview([0: .both], at: 1)
        precondition(preview.text == "L\nR\n2\nX" && preview.range == NSRange(location: 6, length: 1))

        let coordinator = EditorTextView.Coordinator()
        let (scroll, view) = EditorTextView.makeBuffer(text: long, path: nil, editable: false, delegate: coordinator)
        scroll.frame = NSRect(x: 0, y: 0, width: 420, height: 240)
        scroll.layoutSubtreeIfNeeded()
        view.frame.size.width = scroll.contentSize.width
        view.layoutManager?.ensureLayout(for: view.textContainer!)
        let clip = scroll.contentView
        clip.scroll(to: NSPoint(x: 0, y: 850))
        let position = clip.bounds.origin
        precondition(position.y > 0)
        for choice in [ThreeWayMerge.Choice.both, .mine, .disk] {
            let result = long + plan.preview([0: .disk, 1: choice], at: 1).text
            view.updatePreview(result, in: scroll)
            precondition(view.string.utf8.elementsEqual(result.utf8) && clip.bounds.origin == position)
        }
    }

    static func verifyWatching(api: WorkspaceAPI, code: ProjectDraft) async throws {
        let temp = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        try FileManager.default.createDirectory(at: temp, withIntermediateDirectories: false)
        defer { try? FileManager.default.removeItem(at: temp) }
        let archive = WorkspaceArchive(directory: temp).drafts
        // Two legal project texts can expand beyond 4 MiB after JSON escaping.
        let escaped = FileRecovery(id: UUID(), group: UUID(), who: 1, selection: code.id, folder: code.folder,
                                   location: EditorLocation(path: "large", range: NSRange()),
                                   version: FileRecovery.version(of: code), crlf: false,
                                   text: String(repeating: "\u{1}", count: ProjectDraft.limit),
                                   baseText: String(repeating: "\u{2}", count: ProjectDraft.limit))
        try archive.save(escaped)
        let restored = archive.restore([]).windows.first?.drafts.first
        precondition(restored?.text == escaped.text && restored?.baseText == escaped.baseText)
        try archive.remove(escaped.id)
        let store = WorkspaceStore(api: api, recovery: archive)
        store.watcherRetryDelay = .milliseconds(250)
        defer { store.close() }
        func wait(_ name: String, _ predicate: () -> Bool) async throws {
            for _ in 0..<150 {
                if predicate() { return }
                try await Task.sleep(for: .milliseconds(35))
            }
            throw ClientError.rejected("Watcher timed out waiting for \(name)")
        }
        store.refresh()
        try await wait("session") { store.detail?.selected == code.id }
        let name = "watch.swift"
        let file = try await api.files(id: code.id, path: name, folder: code.folder)
        let source = ProjectDraft(id: code.id, folder: code.folder, path: name, file: file)!
        let disk = URL(fileURLWithPath: code.folder).appendingPathComponent(name)
        func write(_ text: String, atomically: Bool = true) throws {
            try source.encoded(text).write(to: disk, atomically: atomically, encoding: .utf8)
        }
        // A fresh Quick Open read should report the change even when the
        // file notification hasn't arrived. It must keep the existing tab.
        let quick = EditorTabs(source)
        let opened = quick.active
        var fresh = source
        fresh.token = "new"
        fresh.text = "new\n"
        quick.open(fresh)
        precondition(quick.active === opened && opened.previous == source.text && opened.text == fresh.text)
        opened.text = "unsaved\n"
        quick.open(source)
        precondition(quick.active === opened && opened.latest?.text == source.text && opened.text == "unsaved\n")

        let tabs = EditorTabs(source)
        store.fileEditor = tabs
        let tab = tabs.active
        let view = tab.surface.view
        view.setSelectedRange(NSRange(location: 2, length: 0))
        let first = "one\nmiddle\nthree\n"
        try write(first, atomically: false)
        try await wait("clean reload") { tab.text == first && view.string == first }
        precondition(tab.selection.location == 2 && !tab.dirty && tab.previous == source.text)
        precondition(tab.review?.merging == false && tab.review?.original == source.text)
        tab.dismissUpdate()
        tabs.open(code)
        let updated = "updated\nmiddle\nthree\n"
        try write(updated)
        try await wait("hidden tab after replacement") { tab.text == updated }
        precondition(tabs.active !== tab && tab.previous == first && view.string == updated)
        tabs.select(tab)
        let draft = "local\nmiddle\nthree\n"
        view.insertText("local", replacementRange: NSRange(location: 0, length: 7))
        view.breakUndoCoalescing()
        precondition(tab.text == draft && tab.dirty)
        let incoming = "updated\nmiddle\nexternal\n"
        try write(incoming)
        try await wait("disjoint disk edit") { tab.latest?.text == incoming }
        precondition(tab.text == draft && view.string == draft && !tab.canSave(store))
        guard let review = tab.review else { preconditionFailure("Missing common base") }
        let clean = ThreeWayMerge(base: review.original, mine: review.mine, disk: review.disk.text)
        precondition(clean.result([:]) == "local\nmiddle\nexternal\n")
        // This write races Apply, before the next filesystem event is handled.
        try write("remote\nmiddle\nexternal\n")
        // The watcher or a focus refresh can supersede Apply's authenticated
        // read before the server replies. Exercise that overlap deliberately.
        let refresh = Task { await tab.checkDisk(store) }
        let stale = await tab.applyMerge(review, plan: clean, choices: [:], store: store)
        precondition(!stale && tab.text == draft, "A stale merge changed the draft")
        _ = await refresh.value
        try await wait("new comparison") { tab.latest?.text.hasPrefix("remote") == true }
        precondition(!review.current && tab.text == draft && !tab.canSave(store),
                     "The last read must invalidate the old comparison and preserve the draft")
        let saved = archive.restore([store.windowLayout]).windows[0]
        precondition(saved.drafts.first?.baseText == updated)
        // A pre-merge copy has a version but no recoverable ancestor. Do
        // not infer one from the latest file or allow a stale acceptance.
        var legacyCopy = saved.drafts[0]
        legacyCopy.baseText = nil
        let legacy = EditorTab(tab.base, recovering: legacyCopy)
        precondition(legacy.review == nil && legacy.latest != nil && !legacy.canSave(store))
        legacy.acceptDiskBase(token: review.disk.token)
        precondition(!legacy.canSave(store))
        legacy.acceptDiskBase(token: tab.base.token)
        precondition(legacy.canSave(store) && legacy.text == draft)
        legacy.surface.view.undo(nil)
        precondition(!legacy.canSave(store) && legacy.latest != nil && legacy.review == nil)
        store.close()
        let reopened = WorkspaceStore(api: api, restoring: saved.layout, recovery: archive, drafts: saved.drafts)
        defer { reopened.close() }
        reopened.refresh()
        try await wait("restored comparison") { reopened.fileEditor?.active.latest != nil }
        guard let editor = reopened.fileEditor, let next = editor.active.review else { preconditionFailure() }
        let current = editor.active
        // The watcher starts with its own authenticated read. Isolate the
        // successful Apply here from the superseded-read case tested above.
        current.watch(nil)
        let buffer = current.surface.view
        precondition(next.current && next.original == updated && next.mine == draft)
        let conflict = ThreeWayMerge(base: next.original, mine: next.mine, disk: next.disk.text)
        precondition(conflict.unresolved([:]) == [0])
        let rejected = await current.applyMerge(next, plan: conflict, choices: [:], store: reopened)
        precondition(!rejected && current.text == draft)
        current.pendingJump = nil
        let caret = NSRange(location: 2, length: 0)
        buffer.setSelectedRange(caret)
        let accepted = await current.applyMerge(next, plan: conflict, choices: [0: .mine], store: reopened)
        let merged = "local\nmiddle\nexternal\n"
        precondition(accepted && current.text == merged && current.canSave(reopened))
        let beforeSave = try String(contentsOf: disk, encoding: .utf8)
        precondition(beforeSave == source.encoded(next.disk.text))
        buffer.undo(nil)
        precondition(current.text == draft && current.selection == caret)
        precondition(!current.canSave(reopened) && current.review?.original == updated)
        precondition(archive.restore([]).windows.first?.drafts.first?.baseText == updated)
        buffer.redo(nil)
        precondition(current.text == merged && current.canSave(reopened) && current.selection == caret)
        await editor.save(reopened, all: true)
        precondition(!current.dirty && current.latest == nil && archive.restore([]).windows.isEmpty)
        let afterSave = try String(contentsOf: disk, encoding: .utf8)
        precondition(afterSave == source.encoded(merged))
        precondition(afterSave.utf8.elementsEqual("local\r\nmiddle\r\nexternal\r\n".utf8))

        // A successful merge save establishes a new local base. Its undo
        // changes the text, not the version the server last acknowledged.
        buffer.undo(nil)
        precondition(current.text == draft && current.latest == nil && current.canSave(reopened),
                     "Undo treated our own merged save as a conflicting writer")
        buffer.redo(nil)
        precondition(!current.dirty && current.latest == nil && current.text == merged)
        buffer.undo(nil)
        await current.save(reopened)
        let undone = try String(contentsOf: disk, encoding: .utf8)
        precondition(undone == source.encoded(draft))
        buffer.redo(nil)
        precondition(current.canSave(reopened) && current.text == merged)
        await current.save(reopened)
        buffer.undo(nil)
        current.watch(reopened)
        try write("concurrent edit\n")
        try await wait("new edit after undo") { current.latest?.text == "concurrent edit\n" }
        precondition(!current.canSave(reopened) && current.text == draft && current.review?.original == merged)
        buffer.redo(nil)
        precondition(!current.canSave(reopened) && current.text == merged && current.latest != nil)
        try write(merged)
        try await wait("merged content returned") { !current.dirty && current.latest == nil }

        let backup = disk.appendingPathExtension("held")
        try FileManager.default.moveItem(at: disk, to: backup)
        try await wait("deleted file") { current.diskIssue != nil }
        precondition(!current.canSave(reopened) && current.text == merged)
        try FileManager.default.moveItem(at: backup, to: disk)
        try await wait("file returned") { current.diskIssue == nil }
        buffer.insertText("pre-", replacementRange: NSRange(location: 0, length: 0))
        // A permission change or temporary binary replacement is not a
        // new writable base. Preserve both the live view and recovery copy.
        try FileManager.default.setAttributes([.posixPermissions: 0o400], ofItemAtPath: disk.path)
        try await wait("made read only") { current.diskIssue != nil }
        precondition(!current.canSave(reopened) && current.text == "pre-" + merged)
        try FileManager.default.setAttributes([.posixPermissions: 0o600], ofItemAtPath: disk.path)
        try await wait("write access restored") { current.canSave(reopened) }
        try Data([0, 1, 2]).write(to: disk, options: .atomic)
        try await wait("binary replacement") { current.diskIssue != nil }
        precondition(!current.canSave(reopened) && buffer.string == "pre-" + merged)
        precondition(archive.restore([]).windows.first?.drafts.first?.text == current.text)
        await current.save(reopened)
        let binary = try Data(contentsOf: disk)
        precondition(binary == Data([0, 1, 2]))
        try write("another\nmiddle\nexternal\n")
        try await wait("second conflict") {
            current.latest?.text == "another\nmiddle\nexternal\n" && current.diskIssue == nil
        }
        // As with the first Apply, a duplicate filesystem notification
        // must not supersede the authenticated read we expect to succeed.
        current.watch(nil)
        let last = current.review!
        let entire = ThreeWayMerge(base: last.original, mine: last.mine, disk: last.disk.text)
        let diskChoices = Dictionary(uniqueKeysWithValues: entire.changes.map { ($0.id, ThreeWayMerge.Choice.disk) })
        let useDisk = await current.applyMerge(last, plan: entire, choices: diskChoices, store: reopened)
        precondition(useDisk, "The current on-disk choice should be accepted")
        precondition(!current.dirty && current.text == last.disk.text)
        precondition(archive.restore([]).windows.isEmpty)
        buffer.undo(nil)
        precondition(current.text == "pre-" + merged && current.review?.original == merged)
        current.watch(reopened)
        try write("late change\n")
        try await wait("disk changed before redo") { current.latest?.text == "late change\n" }
        buffer.redo(nil)
        precondition(!current.canSave(reopened) && current.review?.original == last.disk.text)
        buffer.undo(nil)
        precondition(current.text == "pre-" + merged && current.review?.original == merged)
        try write(merged)
        try await wait("disk reverted") { current.latest == nil }
        precondition(current.text == "pre-" + merged && current.canSave(reopened))
        try write(current.text)
        try await wait("identical edits") { !current.dirty && !editor.hasChanges }
        precondition(archive.restore([]).windows.isEmpty)
        let held = current.text
        editor.remove(current)
        try write("closed\n")
        try await Task.sleep(for: .milliseconds(350))
        precondition(current.text == held && current.previous == nil)
    }
}
