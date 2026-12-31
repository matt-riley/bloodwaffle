import AppKit
import WaffleCore

extension NativeIntegration {
    static func verifyDraftRecovery(api: WorkspaceAPI, code: ProjectDraft, nextToken: String) async throws {
        let difference = SourceJump.firstDifference(disk: "one\n🧇 café\nthree", draft: "one\n🧀 café\nthree")
        precondition(difference.disk.range == NSRange(location: 4, length: 8))
        precondition(difference.draft.range == NSRange(location: 4, length: 0))
        precondition(SourceJump.firstDifference(disk: "", draft: "🧇").disk.range.length == 0)
        let fm = FileManager.default
        let temp = fm.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        try fm.createDirectory(at: temp, withIntermediateDirectories: false, attributes: [.posixPermissions: 0o700])
        defer { try? fm.removeItem(at: temp) }
        let layout = WorkspaceArchive(directory: temp)
        let archive = layout.drafts
        let empty = archive.restore([])
        precondition(empty.windows.isEmpty && empty.warning == nil)

        func launch(_ window: RestoredWindow) async throws -> WorkspaceStore {
            let store = WorkspaceStore(api: api, restoring: window.layout, recovery: archive, drafts: window.drafts)
            store.refresh()
            for _ in 0..<150 {
                if store.detail != nil && !store.restoring { return store }
                try await Task.sleep(for: .milliseconds(30))
            }
            store.close()
            throw ClientError.rejected("Draft recovery timed out")
        }
        func copies() -> [FileRecovery] { archive.restore([]).windows.flatMap(\.drafts) }
        func contents(_ file: ProjectDraft) async throws -> String {
            try await api.files(id: file.id, path: file.path, folder: file.folder).text
        }
        let source = try await api.files(id: code.id, path: "recovery.swift", folder: code.folder)
        guard let file = ProjectDraft(id: code.id, folder: code.folder, path: "recovery.swift", file: source)
        else { preconditionFailure("Missing recovery fixture") }
        func project(_ id: UInt64, _ parent: UInt64) -> Place {
            Place(id: id, parent: parent, role: 4, updated: 0, pending: 0, version: 1,
                  name: "Cycle", kind: "project", active: true, running: false, pinned: false, archived: false)
        }
        let cycle = [project(1, 2), project(2, 1)]
        precondition(Snapshot.writableScopes(cycle, from: 1).map(\.id) == [1, 2])
        precondition(Snapshot.writableScopes([project(3, 9)], from: 3).map(\.id) == [3])
        // Swift considers these strings equal. The remote filesystem can have
        // two different files, so recovery and editor history must not.
        let composed = "caf\u{e9}.swift", decomposed = "cafe\u{301}.swift"
        let one = ProjectDraft(id: code.id, folder: code.folder, path: composed, file: source)!
        let two = ProjectDraft(id: code.id, folder: code.folder, path: decomposed, file: source)!
        let variants = EditorTabs(one)
        variants.enableRecovery(archive)
        variants.active.text = "first spelling"
        variants.toggleSplit()
        variants.open(two)
        precondition(variants.tabs.count == 2, "Distinct UTF-8 paths must not reuse one tab")
        variants.active.text = "second spelling"
        precondition(variants.finishRecovery(discard: false))
        let spellings = archive.restore([WindowLayout(who: 1, selection: file.id, editor: variants.layout)])
        precondition(spellings.warning == nil && spellings.windows.first?.drafts.count == 2)
        let exact = EditorTabs(restoring: variants.layout, files: [two, one], drafts: spellings.windows[0].drafts)!
        precondition(exact.left.path.utf8.elementsEqual(composed.utf8) && exact.left.text == "first spelling")
        precondition(exact.active.path.utf8.elementsEqual(decomposed.utf8) && exact.active.text == "second spelling")
        precondition(variants.finishRecovery(discard: true) && copies().isEmpty)
        // A paused writer must not stall typing. Bound the queue by identity
        // and retain a single replacement for an edit already in flight.
        let entered = DispatchSemaphore(value: 0), gate = DispatchSemaphore(value: 0)
        let writer = DraftWriter(capacity: 2) {
            precondition(!Thread.isMainThread)
            entered.signal()
            _ = gate.wait(timeout: .now() + 2)
        }
        let delayed = DraftArchive(directory: temp, writer: writer)
        let pending = EditorTabs(file)
        pending.enableRecovery(delayed)
        pending.active.text = "first"
        precondition(entered.wait(timeout: .now() + 1) == .success)
        for i in 1...25 { pending.active.text = "draft \(i)" }
        precondition(writer.pendingCount == 1)
        for _ in 0..<4 { gate.signal() }
        precondition(pending.finishRecovery(discard: false))
        precondition(delayed.restore([]).windows.first?.drafts.first?.text == "draft 25")
        pending.active.text = "discard even if pending"
        precondition(pending.finishRecovery(discard: true) && delayed.restore([]).windows.isEmpty)

        func waitForFailure(_ tab: EditorTab) async throws {
            for _ in 0..<100 {
                if tab.recoveryError != nil { return }
                try await Task.sleep(for: .milliseconds(10))
            }
            preconditionFailure("Draft write failure was not reported")
        }
        let session = WindowLayout(who: 1, selection: file.id, frame: NSRect(x: 10, y: 50, width: 810, height: 520))
        let original = try await launch(RestoredWindow(layout: session))
        defer { original.close() }
        let tabs = EditorTabs(file)
        original.fileEditor = tabs
        let first = tabs.active
        let text = "// café 🧇\n" + file.text
        let view = first.surface.view
        view.insertText("// café 🧇\n", replacementRange: NSRange(location: 0, length: 0))
        view.breakUndoCoalescing()
        precondition(first.recoveryError == nil && copies().first?.text == text)
        view.undo(nil)
        precondition(!first.dirty && copies().isEmpty)
        view.redo(nil)
        precondition(first.dirty && copies().first?.text == text)
        let item = archive.directory.appendingPathComponent(first.id.uuidString + ".json")
        let permissions = try fm.attributesOfItem(atPath: item.path)[.posixPermissions] as? Int
        let folderMode = try fm.attributesOfItem(atPath: archive.directory.path)[.posixPermissions] as? Int
        let stored = try String(contentsOf: item, encoding: .utf8)
        precondition(permissions == 0o600 && folderMode == 0o700 && !stored.contains(file.token))

        // Crash before layout persistence, then after a second tab was added
        // but before the new tab appeared in the saved metadata.
        let orphan = archive.restore([]).windows
        precondition(orphan.count == 1 && orphan.first?.layout.editor?.active == file.path)
        let stale = original.windowLayout
        precondition(archive.restore([session]).windows.count == 1)
        view.setSelectedRange(NSRange(location: 0, length: 0))
        view.insertText("x", replacementRange: view.selectedRange())
        view.breakUndoCoalescing()
        let newer = archive.restore([stale]).windows[0]
        let caret = view.selectedRange().location
        precondition(stale.editor?.tabs.first?.offset != caret && newer.layout.editor?.tabs.first?.offset == caret,
                     "Caret \(caret), older \(stale.editor?.tabs.first?.offset ?? -1), copy \(newer.drafts[0].location.offset), restored \(newer.layout.editor?.tabs.first?.offset ?? -1)")
        view.undo(nil)
        precondition(first.text == text)
        let end = NSRange(location: (text as NSString).length, length: 0)
        view.setSelectedRange(end)
        tabs.toggleSplit()
        tabs.splitFraction = 0.38
        original.geometry.detailsVisible = true
        original.geometry.sidebarWidth = 288
        tabs.open(code)
        let second = tabs.active
        let local = "// from another pane\n" + code.text
        second.surface.view.insertText("// from another pane\n", replacementRange: NSRange(location: 0, length: 0))
        let merged = archive.restore([stale]).windows
        precondition(merged.count == 1 && merged[0].layout.editor?.tabs.count == 2)
        precondition(merged[0].drafts.count == 2)
        let other = EditorTabs(file)
        other.enableRecovery(archive)
        other.active.text = "Other window"
        let secondFrame = NSRect(x: -1250, y: 90, width: 1190, height: 780)
        let secondLayout = WindowLayout(who: 1, selection: file.id, editor: other.layout, frame: secondFrame)
        try layout.save([original.windowLayout, secondLayout])
        let saved = archive.restore(layout.load())
        precondition(saved.windows.count == 2 && saved.warning == nil)
        precondition(saved.windows[0].drafts.count == 2 && saved.windows[1].drafts.first?.text == "Other window")
        precondition(saved.windows.map(\.layout.frame) == [session.frame, secondFrame])
        // Retry one group after skipping automatic restore. The next group's
        // records must still be discoverable without restarting the app.
        let both = try await launch(RestoredWindow(layout: session, drafts: saved.windows.flatMap(\.drafts)))
        precondition(both.recoverableFiles.count == 3)
        both.recoverFiles()
        try await eventually("first recovery group") { both.fileEditor?.id == tabs.id }
        both.fileEditor = nil
        precondition(both.recoverableFiles.count == 1 && both.recoverableFiles[0].group == other.id)
        both.recoverFiles()
        try await eventually("second recovery group") { both.fileEditor?.id == other.id }
        precondition(both.fileEditor?.active.text == "Other window" && copies().count == 3)
        both.close()
        precondition(other.finishRecovery(discard: true) && copies().count == 2)
        original.close()

        // The first file is unchanged, but another writer changed code on disk.
        let resumed = try await launch(saved.windows[0])
        defer { resumed.close() }
        guard let reopened = resumed.fileEditor, let right = reopened.right else { preconditionFailure() }
        let left = reopened.left
        precondition(reopened.split && reopened.active === right && reopened.canGoBack)
        precondition(resumed.windowLayout.frame == session.frame && resumed.hasUnsavedWork)
        precondition(reopened.splitFraction == 0.38 && resumed.geometry.detailsVisible && resumed.geometry.sidebarWidth == 288)
        let compact = resumed.geometry.placement(width: 810, files: true, editor: true, split: true)
        precondition(compact.details == 0 && compact.work < WorkspaceGeometry.minimumSplit)
        precondition(resumed.windowLayout.geometry == original.geometry && resumed.windowLayout.editor?.fraction == 0.38)
        precondition(left.recovered && left.text == text && left.selection == end && left.canSave(resumed))
        precondition(right.recovered && right.text == local && right.latest?.token == nextToken)
        precondition(right.latest?.jump?.range.location == 0 && right.showDifference()?.range.location == 0)
        precondition(!right.canSave(resumed) && right.error != nil && right.surface.view.string == local)
        let disk = try await contents(file)
        precondition(disk == source.text)
        await reopened.save(resumed, all: true)
        precondition(!left.recovered && !left.dirty && reopened.active === right && right.dirty)
        precondition(copies().count == 1 && copies().first?.id == right.id)
        let written = try await contents(file)
        let external = try await contents(code)
        precondition(written == file.encoded(text) && external.contains("count = 43") && !external.contains("another pane"))

        // Continuing to type and quitting again must not implicitly accept
        // the fresh token. Only explicit review changes the draft's base.
        right.surface.view.insertText("// revised\n", replacementRange: NSRange(location: 0, length: 0))
        precondition(reopened.finishRecovery(discard: false))
        let again = archive.restore([resumed.windowLayout]).windows[0]
        resumed.close()
        let revisited = try await launch(again)
        defer { revisited.close() }
        guard let review = revisited.fileEditor, let conflict = review.right else { preconditionFailure() }
        precondition(conflict.latest != nil && conflict.text == "// revised\n" + local)
        await conflict.save(revisited)
        let untouched = try await contents(code)
        precondition(untouched == external && !conflict.canSave(revisited))
        conflict.acceptDiskBase(token: conflict.base.token)
        precondition(conflict.canSave(revisited) && conflict.dirty)
        precondition(copies().first?.version == FileRecovery.version(of: conflict.base))
        let reviewed = try await launch(archive.restore([revisited.windowLayout]).windows[0])
        defer { reviewed.close() }
        guard let approved = reviewed.fileEditor else { preconditionFailure() }
        precondition(approved.active.canSave(reviewed) && approved.active.text == conflict.text)
        approved.remove(approved.active)
        precondition(copies().isEmpty && !approved.hasChanges)
        precondition(!reviewed.hasUnsavedWork)

        // An intervening write after reopening must still fail the server's
        // token check. The new draft is retained even when a save fails.
        let tab = approved.active
        tab.surface.view.insertText("// unsaved\n", replacementRange: NSRange(location: 0, length: 0))
        let newDiskText = "// updated again\n" + text
        _ = try await reviewed.saveFile(tab.base, text: newDiskText)
        await approved.save(reviewed, all: false)
        let newest = try await contents(file)
        precondition(newest == file.encoded(newDiskText) && tab.latest?.text == newDiskText)
        precondition(tab.dirty && !tab.canSave(reviewed) && copies().first?.text == tab.text)
        tab.acceptDiskBase(token: tab.base.token)
        // Simulate a crash just after the server saved, while the old copy still exists.
        _ = try await reviewed.saveFile(tab.base, text: tab.text)
        let interrupted = try await launch(archive.restore([reviewed.windowLayout]).windows[0])
        defer { interrupted.close() }
        precondition(interrupted.fileEditor?.hasChanges == false && copies().isEmpty)

        // Empty edits are real edits. Never recreate a deleted file or write
        // through a now-binary or unavailable path.
        let old = ProjectFiles(directory: false, files: [], text: "before", preview: "", root: nil, editToken: "old")
        let missing = ProjectDraft(id: file.id, folder: file.folder, path: "Samples/missing", file: old)!
        let binary = ProjectDraft(id: file.id, folder: file.folder, path: "Samples/binary", file: old)!
        let unavailable = EditorTabs(missing)
        unavailable.enableRecovery(archive)
        unavailable.active.text = ""
        unavailable.open(binary)
        unavailable.active.text = "copy me"
        let fallback = archive.restore([]).windows[0]
        let rescue = try await launch(fallback)
        defer { rescue.close() }
        guard let rescueTabs = rescue.fileEditor else { preconditionFailure() }
        precondition(rescueTabs.tabs.count == 2 && rescueTabs.tabs.allSatisfy { $0.copyOnly && !$0.canSave(rescue) })
        precondition(Set(rescueTabs.tabs.map(\.text)) == ["", "copy me"])
        await rescueTabs.save(rescue, all: true)
        precondition(copies().count == 2 && rescueTabs.hasChanges)
        precondition(rescueTabs.finishRecovery(discard: true) && copies().isEmpty)

        // One damaged record, a skipped restore or a changed folder must
        // never destroy a valid record or reveal it in another project.
        let vim = EditorTabs(file)
        vim.enableRecovery(archive)
        let buffer = vim.active.surface.view
        buffer.setVim(true, focus: false)
        buffer.handle("x")
        precondition(vim.active.dirty && copies().first?.text == String(file.text.dropFirst()))
        buffer.handle("u")
        precondition(!vim.active.dirty && copies().isEmpty)

        let guarded = EditorTabs(file)
        guarded.enableRecovery(archive)
        guarded.active.text = "guarded"
        let broken = archive.directory.appendingPathComponent(UUID().uuidString + ".json")
        try Data("{".utf8).write(to: broken)
        let partial = archive.restore([])
        precondition(partial.warning != nil && partial.windows.count == 1)
        let correct = partial.windows[0]
        let offline = WorkspaceStore(api: api, restoring: WindowLayout(who: 1, selection: 99116),
                                     recovery: archive, drafts: correct.drafts)
        defer { offline.close() }
        offline.refresh()
        try await eventually("offline restore can be skipped") { offline.offline != nil && offline.canSkipRestore }
        offline.skipRestore()
        try await eventually("home after unavailable restore") { offline.detail?.selected == 2 }
        precondition(!offline.canSkipRestore && copies().first?.text == "guarded")
        offline.select(file.id)
        try await eventually("saved copy after skip") { offline.recoverableFiles.first?.text == "guarded" }
        var wrong = correct
        wrong.layout = WindowLayout(who: 9, selection: file.id, editor: correct.layout.editor)
        let inaccessible = try await launch(wrong)
        defer { inaccessible.close() }
        precondition(inaccessible.fileEditor == nil && inaccessible.restoreNotice != nil)
        let skipped = WorkspaceStore(api: api, restoring: correct.layout, recovery: archive, drafts: correct.drafts)
        skipped.skipRestore()
        skipped.close()
        precondition(copies().first?.text == "guarded" && fm.fileExists(atPath: broken.path))
        try fm.setAttributes([.posixPermissions: 0o755], ofItemAtPath: archive.directory.path)
        // On a first-write failure there is no file to delete. The user
        // can still explicitly discard the unprotected edit.
        let blocked = EditorTabs(file)
        blocked.enableRecovery(archive)
        blocked.active.text = "first failed write"
        try await waitForFailure(blocked.active)
        precondition(blocked.active.recoveryError != nil && blocked.finishRecovery(discard: true))
        guarded.active.text = "retry"
        try await waitForFailure(guarded.active)
        precondition(guarded.active.recoveryError != nil && !guarded.finishRecovery(discard: false))
        try fm.setAttributes([.posixPermissions: 0o700], ofItemAtPath: archive.directory.path)
        precondition(copies().first?.text == "guarded")
        precondition(guarded.finishRecovery(discard: false) && guarded.active.recoveryError == nil)
        precondition(copies().first?.text == "retry")
        guarded.active.text = String(repeating: "a", count: 4 * 1024 * 1024 + 1)
        try await waitForFailure(guarded.active)
        precondition(guarded.active.recoveryError != nil && copies().first?.text == "retry")
        precondition(guarded.finishRecovery(discard: true) && copies().isEmpty)
    }
}
