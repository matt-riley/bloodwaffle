import AppKit
import Observation

@MainActor
struct FileReview: Identifiable {
    let id = UUID()
    let tab: EditorTab
    let original, mine: String
    let disk: ProjectDraft
    let merging: Bool

    var current: Bool {
        guard tab.diskIssue == nil, disk.token == tab.base.token,
              disk.text.utf8.elementsEqual(tab.base.text.utf8) else { return false }
        if merging { return tab.latest != nil && mine.utf8.elementsEqual(tab.text.utf8) }
        return tab.previous?.utf8.elementsEqual(original.utf8) == true && tab.latest == nil
    }
}

@MainActor @Observable
final class EditorTab: Identifiable {
    let id: UUID
    // The most recent authenticated version, including its write token.
    // During a conflict ancestor stays fixed, even across repeated writes.
    private(set) var base: ProjectDraft
    private struct Ancestor {
        let version: Data
        let text: String? // Older recovery records have only the fingerprint.
    }
    private var ancestor: Ancestor?
    private(set) var latest: ProjectDraft?
    private(set) var previous: String?
    private(set) var diskIssue: String?
    var text: String {
        didSet {
            if destination != nil { draftRevision = UUID() }
            checkpoint()
        }
    }
    private(set) var recovered = false
    private(set) var recoveryError: String?
    @ObservationIgnored private var destination: (archive: DraftArchive, group: UUID)?
    @ObservationIgnored private var draftRevision: UUID?
    @ObservationIgnored private var hasCopy: Bool
    @ObservationIgnored private var watcher: Task<Void, Never>?
    @ObservationIgnored private var readID = UUID()
    @ObservationIgnored private var writing = false
    var error: String?
    var saved = false
    var mode = "NORMAL"
    var position = "Ln 1, Col 1"
    @ObservationIgnored var pendingJump: SourceJump?
    @ObservationIgnored var pendingScrollY: Double?

    // Do not construct a text view just to update a hidden, restored tab.
    @ObservationIgnored private var buffer: ProjectEditorSurface?
    var surface: ProjectEditorSurface {
        if let buffer { return buffer }
        let created = ProjectEditorSurface(tab: self)
        buffer = created
        return created
    }

    init(_ draft: ProjectDraft, recovering copy: FileRecovery? = nil) {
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

    var path: String { base.path }
    var copyOnly: Bool { recovered && base.readOnly }
    var dirty: Bool { copyOnly || !base.text.utf8.elementsEqual(text.utf8) }
    var bytes: Int { base.encoded(text).utf8.count }
    var selection: NSRange { pendingJump?.range ?? surface.view.selectedRange() }

    var bookmark: EditorLocation {
        let y = pendingJump == nil ? surface.scroll.contentView.bounds.minY : pendingScrollY
        return EditorLocation(path: path, range: selection, scrollY: y, draftRevision: draftRevision)
    }

    func enableRecovery(_ archive: DraftArchive, group: UUID) {
        destination = (archive, group)
        // A crash can fall between a successful save and deleting its copy.
        if hasCopy != dirty { checkpoint() }
    }

    @discardableResult
    func checkpoint() -> Bool {
        if !dirty {
            if latest != nil { latest = nil; error = nil }
            recovered = false
            ancestor = nil
            draftRevision = nil
            return removeCopy()
        }
        guard let destination else { return true }
        let copy = FileRecovery(id: id, group: destination.group, who: 1, selection: base.id,
                                folder: base.folder, location: bookmark,
                                version: ancestor?.version ?? FileRecovery.version(of: base),
                                crlf: base.crlf, text: text,
                                baseText: ancestor == nil ? base.text : ancestor?.text)
        do {
            try destination.archive.save(copy)
            hasCopy = true
            recoveryError = nil
            return true
        } catch {
            recoveryError = "Couldn’t back up the latest edit. Check disk space, permissions and draft size."
            return false
        }
    }

    @discardableResult
    func removeCopy() -> Bool {
        guard let destination, hasCopy else {
            recoveryError = nil
            return true
        }
        do {
            try destination.archive.remove(id)
            hasCopy = false
            recoveryError = nil
            return true
        } catch {
            recoveryError = "Couldn’t clear the recovery copy. Check the recovery folder’s permissions."
            return false
        }
    }

    func watch(_ store: WorkspaceStore?) {
        guard let store, store.canWatch(base) else {
            watcher?.cancel()
            watcher = nil
            readID = UUID()
            return
        }
        guard watcher == nil else { return }
        let folder = base.folder, path = path
        watcher = Task { [weak self, weak store] in
            await ProjectFileWatcher.observe(folder: folder, path: path) {
                guard let self, let store else { return }
                await self.checkDisk(store)
            }
        }
    }

    // Never apply a stale read to a saved, closed or repurposed tab.
    @discardableResult
    func checkDisk(_ store: WorkspaceStore) async -> Bool {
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
    func receive(_ file: ProjectDraft) {
        guard !writing, base.id == file.id, path == file.path, base.folder == file.folder else { return }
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
    func showDifference() -> SourceJump? {
        guard let disk = latest else { return nil }
        let difference = SourceJump.firstDifference(disk: disk.text, draft: text)
        latest?.jump = difference.disk
        return difference.draft
    }

    func dismissUpdate() { previous = nil }

    var review: FileReview? {
        if let latest, let original = ancestor?.text {
            return FileReview(tab: self, original: original, mine: text, disk: latest, merging: true)
        }
        if let previous {
            return FileReview(tab: self, original: previous, mine: previous, disk: base, merging: false)
        }
        return nil
    }

    func acceptDiskBase(token: String) {
        guard latest?.token == token, diskIssue == nil else { return }
        installMerge(text: text, selection: selection, against: diskVersion, recovered: recovered)
    }

    // Review is an optimistic snapshot. Check the server again before
    // changing the live draft, even if a file notification is still pending.
    func applyMerge(_ review: FileReview, plan: ThreeWayMerge, choices: [Int: ThreeWayMerge.Choice],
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
        surface.merge(next, selection: point) { [weak self] in
            self?.installMerge(text: oldText, selection: oldSelection, against: oldOrigin, recovered: oldRecovered)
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

    func canSave(_ store: WorkspaceStore) -> Bool {
        dirty && latest == nil && diskIssue == nil && !writing && store.canSave(base) && bytes <= ProjectDraft.limit
    }

    func save(_ store: WorkspaceStore) async {
        guard canSave(store) else { return }
        let draft = text
        readID = UUID()
        writing = true
        error = nil
        do {
            let token = try await store.saveFile(base, text: draft)
            base.text = draft
            base.token = token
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
