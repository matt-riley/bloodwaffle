import AppKit
import Observation

@MainActor
package struct FileReview: Identifiable {
    package let id = UUID()
    package let tab: EditorTab
    package let original, mine: String
    package let disk: ProjectDraft
    package let merging: Bool

    package var current: Bool {
        guard tab.diskIssue == nil, disk.token == tab.base.token,
              disk.text.utf8.elementsEqual(tab.base.text.utf8) else { return false }
        if merging { return tab.latest != nil && mine.utf8.elementsEqual(tab.text.utf8) }
        return tab.previous?.utf8.elementsEqual(original.utf8) == true && tab.latest == nil
    }
}

@MainActor @Observable
package final class EditorTab: Identifiable {
    package let id: UUID
    // The most recent authenticated version, including its write token.
    // During a conflict ancestor stays fixed, even across repeated writes.
    package private(set) var base: ProjectDraft
    private struct Ancestor {
        let version: Data
        let text: String? // Older recovery records have only the fingerprint.
    }
    private var ancestor: Ancestor?
    // File notifications advance base independently. Only a successful local
    // save rebases older merge undo entries onto a new common ancestor.
    @ObservationIgnored private var lastSave: (id: UUID, origin: Ancestor)?
    package private(set) var latest: ProjectDraft?
    package private(set) var previous: String?
    package private(set) var diskIssue: String?
    package var text: String {
        didSet {
            if destination != nil { draftRevision = UUID() }
            checkpoint()
        }
    }
    package private(set) var recovered = false
    package private(set) var recoveryError: String?
    @ObservationIgnored private var destination: (archive: DraftArchive, group: UUID)?
    @ObservationIgnored private var draftRevision: UUID?
    @ObservationIgnored private var hasCopy: Bool
    @ObservationIgnored private var pendingWrite: DraftWriter.Receipt?
    @ObservationIgnored private var wantsCopy = false
    @ObservationIgnored private var watcher: Task<Void, Never>?
    @ObservationIgnored private var readID = UUID()
    @ObservationIgnored private var writing = false
    package var error: String?
    package var saved = false
    package var mode = "NORMAL"
    package var position = "Ln 1, Col 1"
    package var lineCount: Int?
    @ObservationIgnored package var pendingJump: SourceJump?
    @ObservationIgnored package var pendingScrollY: Double?

    // Do not construct a text view just to update a hidden, restored tab.
    @ObservationIgnored private var buffer: ProjectEditorSurface?
    package var surface: ProjectEditorSurface {
        if let buffer { return buffer }
        let created = ProjectEditorSurface(tab: self)
        buffer = created
        return created
    }

    package init(_ draft: ProjectDraft, recovering copy: FileRecovery? = nil) {
        id = copy?.id ?? UUID()
        base = draft
        text = copy?.text ?? draft.text
        pendingJump = draft.jump
        hasCopy = copy != nil
        draftRevision = copy?.location.draftRevision
        if let copy, draft.readOnly || !draft.text.utf8.elementsEqual(copy.text.utf8) {
            recovered = true
            if draft.readOnly || copy.version != FileRecovery.version(of: draft) {
                ancestor = Ancestor(version: copy.version, text: copy.baseText)
                if !draft.readOnly { compare(draft) }
            }
        }
    }

    deinit { watcher?.cancel() }

    package var path: String { base.path }
    package var hasRecovery: Bool { destination != nil }
    package var copyOnly: Bool { recovered && base.readOnly }
    package var dirty: Bool { copyOnly || !base.text.utf8.elementsEqual(text.utf8) }
    package var bytes: Int { base.encoded(text).utf8.count }
    package var selection: NSRange { pendingJump?.range ?? surface.view.selectedRange() }

    package var bookmark: EditorLocation {
        let y = pendingJump == nil ? surface.scroll.contentView.bounds.minY : pendingScrollY
        return EditorLocation(path: path, range: selection, scrollY: y, draftRevision: draftRevision)
    }

    package func enableRecovery(_ archive: DraftArchive, group: UUID) {
        destination = (archive, group)
        // A crash can fall between a successful save and deleting its copy.
        if hasCopy != dirty { checkpoint() }
    }

    // A snapshot consists of immutable value types. Serialization, access
    // checks and atomic replacement all run on the serial recovery queue.
    package func checkpoint() {
        guard dirty else {
            if latest != nil { latest = nil; error = nil }
            recovered = false
            ancestor = nil
            draftRevision = nil
            scheduleRemoval()
            return
        }
        guard let destination else { return }
        let copy = FileRecovery(id: id, group: destination.group, who: 1, selection: base.id,
                                folder: base.folder, location: bookmark,
                                version: ancestor?.version ?? FileRecovery.version(of: base),
                                crlf: base.crlf, text: text,
                                baseText: ancestor == nil ? base.text : ancestor?.text)
        submit(copy, to: destination.archive)
    }

    private func submit(_ copy: FileRecovery?, to archive: DraftArchive) {
        let id = id
        wantsCopy = copy != nil
        // A superseded completion may have installed a file before we saw
        // its acknowledgement. Always attempt removal until it is confirmed.
        hasCopy = true
        pendingWrite = archive.writer.submit(archive.url(id), write: {
            if let copy { try archive.save(copy) }
            else { try archive.remove(id) }
        }, completion: { [weak self] receipt in
            self?.acknowledge(receipt)
        })
    }

    private func acknowledge(_ receipt: DraftWriter.Receipt) {
        guard pendingWrite === receipt else { return }
        pendingWrite = nil
        if receipt.succeeded {
            hasCopy = wantsCopy
            recoveryError = nil
        } else {
            recoveryError = wantsCopy
                ? "Couldn’t back up the latest edit. Retry or check disk space, permissions and draft size."
                : "Couldn’t clear the recovery copy. Check the recovery folder’s permissions."
        }
    }

    private func scheduleRemoval() {
        guard let destination, hasCopy else { recoveryError = nil; return }
        submit(nil, to: destination.archive)
    }

    // Closing a tab must be ordered after even a still-running first write.
    @discardableResult
    package func finishRecovery(discard: Bool) -> Bool {
        guard let destination else { return true }
        if discard { scheduleRemoval() }
        else if dirty || recoveryError != nil { checkpoint() }
        if let receipt = pendingWrite {
            destination.archive.writer.drain()
            acknowledge(receipt)
        }
        return recoveryError == nil
    }

    package func watch(_ store: WorkspaceStore?) {
        guard let store, store.canWatch(base) else {
            watcher?.cancel()
            watcher = nil
            readID = UUID()
            return
        }
        guard watcher == nil else { return }
        let folder = base.folder, path = path
        let retryDelay = store.watcherRetryDelay ?? ProjectFileWatcher.defaultRetryDelay
        watcher = Task { [weak self, weak store] in
            await ProjectFileWatcher.observe(folder: folder, path: path, retryDelay: retryDelay) {
                guard let self, let store else { return }
                await self.checkDisk(store)
            }
        }
    }

    // Never apply a stale read to a saved, closed or repurposed tab.
    @discardableResult
    package func checkDisk(_ store: WorkspaceStore) async -> Bool {
        guard !writing, store.canWatch(base), !Task.isCancelled else { return false }
        let request = UUID()
        readID = request
        do {
            let file = try await store.api.files(id: base.id, path: path, folder: base.folder)
            guard readID == request, !Task.isCancelled, store.canWatch(base) else { return false }
            guard let fresh = ProjectDraft(id: base.id, folder: base.folder, path: path, file: file, allowReadOnly: true)
            else {
                diskIssue = "The file is no longer readable as project text. Your buffer is still here."
                return false
            }
            receive(fresh)
            return diskIssue == nil
        } catch {
            guard readID == request, !Task.isCancelled, store.canWatch(base) else { return false }
            if case ClientError.expired = error { store.refresh() }
            diskIssue = "The file is missing or unavailable. Your buffer is still here."
            return false
        }
    }

    // Quick Open can finish before the filesystem notification. Route that
    // authenticated read through the same logic without replacing the tab.
    package func receive(_ file: ProjectDraft) {
        guard !writing, base.id == file.id, path.pathBytes == file.path.pathBytes,
              base.folder.pathBytes == file.folder.pathBytes else { return }
        if dirty && file.readOnly {
            diskIssue = "The file is now read only. Your edits are still here."
            return
        }
        diskIssue = nil
        guard file.token != base.token || file.crlf != base.crlf || !file.text.utf8.elementsEqual(base.text.utf8)
        else { return }
        saved = false
        error = nil
        if !dirty {
            let changed = !file.text.utf8.elementsEqual(text.utf8)
            if changed { previous = previous ?? text }
            base = file
            if changed {
                let point = bookmark.relocated(from: text, to: file.text)
                text = file.text
                if pendingJump != nil { pendingJump = SourceJump(range: point) }
                buffer?.reload(file.text, selection: point)
                if previous?.utf8.elementsEqual(file.text.utf8) == true { previous = nil }
            }
            return
        }
        previous = nil
        if ancestor == nil { ancestor = Ancestor(version: FileRecovery.version(of: base), text: base.text) }
        base = file
        if !dirty || ancestor?.version == FileRecovery.version(of: file) {
            // Both sides made the same edit, or the other writer reverted.
            latest = nil
            ancestor = nil
            checkpoint()
        } else {
            compare(file)
        }
    }

    private func compare(_ file: ProjectDraft) {
        latest = file
        showDifference()
        error = ClientError.fileChanged.localizedDescription
    }

    @discardableResult
    package func showDifference() -> SourceJump? {
        guard let disk = latest else { return nil }
        let difference = SourceJump.firstDifference(disk: disk.text, draft: text)
        latest?.jump = difference.disk
        return difference.draft
    }

    package func dismissUpdate() { previous = nil }

    package var review: FileReview? {
        if let latest, let original = ancestor?.text {
            return FileReview(tab: self, original: original, mine: text, disk: latest, merging: true)
        }
        if let previous {
            return FileReview(tab: self, original: previous, mine: previous, disk: base, merging: false)
        }
        return nil
    }

    package func acceptDiskBase(token: String) {
        guard latest?.token == token, diskIssue == nil else { return }
        installMerge(text: text, selection: selection, against: diskVersion, recovered: recovered)
    }

    // Review is an optimistic snapshot. Check the server again before
    // changing the live draft, even if a file notification is still pending.
    package func applyMerge(_ review: FileReview, plan: ThreeWayMerge, choices: [Int: ThreeWayMerge.Choice],
                    store: WorkspaceStore) async -> Bool {
        guard review.tab === self, review.merging, review.current,
              let merged = plan.result(choices), await checkDisk(store),
              review.current, store.canSave(base) else { return false }
        let position = bookmark.relocated(from: text, to: merged)
        installMerge(text: merged, selection: position, against: diskVersion, recovered: recovered)
        return true
    }

    private var diskVersion: Ancestor {
        Ancestor(version: FileRecovery.version(of: base), text: base.text)
    }

    private func installMerge(text next: String, selection point: NSRange, against origin: Ancestor, recovered wasRecovered: Bool) {
        let oldText = text, oldSelection = selection, oldOrigin = ancestor ?? diskVersion, oldRecovered = recovered
        pendingJump = nil
        pendingScrollY = nil
        let save = lastSave?.id
        surface.merge(next, selection: point) { [weak self] in
            guard let self else { return }
            let origin = lastSave?.id == save ? oldOrigin : (lastSave?.origin ?? oldOrigin)
            installMerge(text: oldText, selection: oldSelection, against: origin, recovered: oldRecovered)
        }
        // Undoing a merge must re-establish the conflict. Redo cannot grant
        // permission to overwrite a newer version that arrived meanwhile.
        let conflict = !next.utf8.elementsEqual(base.text.utf8) && origin.version != diskVersion.version
        ancestor = conflict ? origin : nil
        recovered = wasRecovered
        latest = nil
        error = nil
        previous = nil
        text = next
        if conflict { compare(base) }
    }

    package func canSave(_ store: WorkspaceStore) -> Bool {
        dirty && latest == nil && diskIssue == nil && !writing && store.canSave(base) && bytes <= ProjectDraft.limit
    }

    package func save(_ store: WorkspaceStore) async {
        guard canSave(store) else { return }
        let draft = text
        readID = UUID()
        writing = true
        error = nil
        do {
            let token = try await store.saveFile(base, text: draft)
            base.text = draft
            base.token = token
            lastSave = (UUID(), diskVersion)
            saved = true
            previous = nil
            ancestor = nil
            checkpoint()
        } catch ClientError.fileChanged {
            self.error = ClientError.fileChanged.localizedDescription
        } catch { self.error = error.localizedDescription }
        writing = false
        if watcher != nil || error != nil { await checkDisk(store) }
    }
}
