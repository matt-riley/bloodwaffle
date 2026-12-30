import AppKit
import Observation

@MainActor @Observable
package final class EditorTabs: Identifiable {
    package let id: UUID
    @ObservationIgnored private var archive: DraftArchive?
    @ObservationIgnored private weak var watching: WorkspaceStore?
    package var review: FileReview?
    package private(set) var tabs: [EditorTab]
    package private(set) var active: EditorTab
    package private(set) var left: EditorTab
    package private(set) var right: EditorTab?
    package private(set) var split = false
    @ObservationIgnored package var splitFraction = 0.5
    package private(set) var focusID = UUID()
    package private(set) var saving = false

    private var back: [EditorLocation] = []
    private var forward: [EditorLocation] = []
    package var canGoBack: Bool { !back.isEmpty }
    package var canGoForward: Bool { !forward.isEmpty }

    package init(_ file: ProjectDraft) {
        id = UUID()
        let tab = EditorTab(file)
        tabs = [tab]
        left = tab
        active = tab
    }

    package init?(restoring layout: EditorLayout, files: [ProjectDraft], drafts: [FileRecovery] = []) {
        id = layout.group ?? UUID()
        let disk = Dictionary(files.map { ($0.path.pathBytes, $0) }, uniquingKeysWith: { first, _ in first })
        let copies = Dictionary(drafts.map { ($0.location.path.pathBytes, $0) }, uniquingKeysWith: { first, _ in first })
        guard copies.count == drafts.count else { return nil }
        var seen = Set<Data>()
        var restored = [EditorTab]()
        for bookmark in layout.tabs where seen.insert(bookmark.path.pathBytes).inserted {
            let copy = copies[bookmark.path.pathBytes]
            guard let file = disk[bookmark.path.pathBytes] ?? copy.map(ProjectDraft.init(unavailable:)) else { continue }
            let tab = EditorTab(file, recovering: copy)
            // Resolve positions against the recovered text before creating the
            // first view or reconciling history. The disk file may be shorter.
            let range = bookmark.range(in: tab.text)
            tab.pendingJump = SourceJump(range: range)
            if range.location == bookmark.offset { tab.pendingScrollY = bookmark.scrollY }
            restored.append(tab)
        }
        guard let first = restored.first else { return nil }
        let primary = restored.first { $0.path.pathBytes == layout.left.pathBytes }
            ?? restored.first { $0.path.pathBytes != layout.right?.pathBytes } ?? first
        var secondary: EditorTab?
        if layout.split, let path = layout.right {
            secondary = restored.first { $0.path.pathBytes == path.pathBytes && $0 !== primary }
                ?? restored.first { $0 !== primary }
        }
        tabs = restored
        left = primary
        right = secondary
        split = layout.split && (secondary != nil || layout.right == nil)
        splitFraction = min(1, max(0, layout.fraction))
        if let secondary, secondary.path.pathBytes == layout.active.pathBytes { active = secondary } else { active = primary }
        back = Array(layout.back.suffix(100))
        forward = Array(layout.forward.suffix(100))
        reconcileHistory()
    }

    package var layout: EditorLayout {
        EditorLayout(folder: active.base.folder,
                     tabs: tabs.map(\.bookmark),
                     active: active.path, left: left.path, right: right?.path, split: split,
                     fraction: splitFraction, back: back, forward: forward, group: id)
    }

    // A project-root file and a file under a same-named subfolder can
    // share every trailing component. Include the root when necessary.
    package var labels: [UUID: String] {
        let paths = tabs.map { $0.path.split(separator: "/") }
        var counts: [String: Int] = [:]
        for path in paths {
            var suffix = ""
            for part in path.reversed() {
                suffix = "/" + part + suffix
                counts[suffix, default: 0] += 1
            }
        }
        var result: [UUID: String] = [:]
        for (tab, path) in zip(tabs, paths) {
            guard let name = path.last else { result[tab.id] = tab.path; continue }
            var suffix = "/" + name
            if counts[suffix] == 1 { result[tab.id] = String(name); continue }
            var parent = "/"
            for part in path.dropLast().reversed() {
                suffix = "/" + part + suffix
                if counts[suffix] == 1 {
                    parent = String(suffix.dropFirst().dropLast(name.count + 1))
                    break
                }
                parent = String(suffix.dropLast(name.count + 1))
            }
            result[tab.id] = String(name) + " — " + parent
        }
        return result
    }

    package func focusActive() { focusID = UUID() }

    package func draftText(for path: String) -> String? {
        tabs.first { $0.dirty && $0.path.pathBytes == path.pathBytes }?.text
    }

    package var hasChanges: Bool { tabs.contains(where: \.dirty) }

    package func enableRecovery(_ archive: DraftArchive) {
        self.archive = archive
        for tab in tabs { tab.enableRecovery(archive, group: id) }
    }

    package func watchFiles(_ store: WorkspaceStore?) {
        watching = store
        for tab in tabs { tab.watch(store) }
    }

    package func checkFiles(_ store: WorkspaceStore) async {
        for tab in tabs where !Task.isCancelled && watching === store {
            guard self.tabs.contains(where: { $0 === tab }) else { continue }
            await tab.checkDisk(store)
        }
    }

    private func newTab(_ file: ProjectDraft) -> EditorTab {
        let tab = EditorTab(file)
        if let archive { tab.enableRecovery(archive, group: id) }
        tab.watch(watching)
        return tab
    }

    // Before quitting, retry any failed writes. A failed discard leaves the
    // editor open, with the other unsaved tabs protected again.
    package func finishRecovery(discard: Bool) -> Bool {
        for tab in tabs {
            if !tab.finishRecovery(discard: discard) {
                if discard {
                    for other in tabs where other !== tab && other.dirty { other.checkpoint() }
                }
                select(tab)
                return false
            }
        }
        return true
    }

    private var location: EditorLocation { EditorLocation(path: active.path, range: active.selection) }

    private func record() {
        let point = location
        if back.last != point { back.append(point) }
        if back.count > 100 { back.removeFirst() }
        forward.removeAll()
    }

    private func show(_ tab: EditorTab, jump: SourceJump? = nil) {
        if tab !== left && tab !== right {
            if split && (right == nil || active === right) { right = tab }
            else { left = tab }
        }
        active = tab
        if let jump {
            tab.pendingJump = jump
            tab.pendingScrollY = nil
        }
        focusID = UUID()
    }

    package func select(_ tab: EditorTab, jump: SourceJump? = nil) {
        guard tabs.contains(where: { $0 === tab }) else { return }
        if tab !== active || (jump != nil && jump?.range != active.selection) { record() }
        show(tab, jump: jump)
    }

    package func open(_ file: ProjectDraft) {
        guard file.id == active.base.id, file.folder.utf8.elementsEqual(active.base.folder.utf8) else { return }
        if let tab = tabs.first(where: { $0.path.pathBytes == file.path.pathBytes }) {
            tab.receive(file)
            select(tab, jump: file.jump)
        } else {
            let tab = newTab(file)
            tabs.append(tab)
            select(tab)
        }
    }

    package func cycle(_ delta: Int) {
        guard let index = tabs.firstIndex(where: { $0 === active }) else { return }
        select(tabs[(index + delta + tabs.count) % tabs.count])
    }

    package func focusOther() {
        guard let right else { return }
        select(active === right ? left : right)
    }

    package func toggleSplit() {
        if split {
            left = active
            right = nil
            split = false
            focusID = UUID()
        } else {
            split = true
            if let other = tabs.last(where: { $0 !== active }) { select(other) }
        }
    }

    package func openBeside(_ tab: EditorTab) {
        guard tab !== active else { return }
        split = true
        if active === left { right = tab } else { left = tab }
        select(tab)
    }

    package func travel(backwards: Bool) {
        guard let point = backwards ? back.popLast() : forward.popLast(),
              let tab = tabs.first(where: { $0.path.pathBytes == point.path.pathBytes }) else { return }
        if backwards { forward.append(location) } else { back.append(location) }
        show(tab, jump: SourceJump(range: point.range(in: tab.text)))
    }

    // Missing tabs and shortened files can turn several consecutive visits
    // into the same destination. A history command should always move.
    private func reconcileHistory() {
        let current = location
        let buffers = Dictionary(uniqueKeysWithValues: tabs.map { ($0.path.pathBytes, $0.text) })
        func remaining(_ entries: [EditorLocation]) -> [EditorLocation] {
            var result = [EditorLocation]()
            for entry in entries {
                guard let text = buffers[entry.path.pathBytes] else { continue }
                let target = EditorLocation(path: entry.path, range: entry.range(in: text))
                if result.last != target { result.append(target) }
            }
            if result.last == current { result.removeLast() }
            return result
        }
        back = remaining(back)
        forward = remaining(forward)
    }

    private func forget(_ tab: EditorTab) {
        back.removeAll { $0.path.pathBytes == tab.path.pathBytes }
        forward.removeAll { $0.path.pathBytes == tab.path.pathBytes }
    }

    // The editor handles closing the final tab after any discard confirmation.
    package func remove(_ tab: EditorTab) {
        guard tabs.count > 1, let index = tabs.firstIndex(where: { $0 === tab }) else { return }
        guard tab.finishRecovery(discard: true) else { select(tab); return }
        tab.watch(nil)
        tabs.remove(at: index)
        if tab === left || tab === right {
            let other = tab === left ? right : left
            let order = Array(tabs[index...]) + tabs[..<index].reversed()
            if let next = order.first(where: { $0 !== other }) {
                if tab === left { left = next } else { right = next }
                if tab === active { active = next }
            } else if let other {
                left = other
                active = other
                right = nil
                split = false
            }
        }
        reconcileHistory()
        focusID = UUID()
    }

    package func save(_ store: WorkspaceStore, all: Bool) async {
        guard !saving, review == nil else { return }
        saving = true
        defer { saving = false }
        for tab in all ? tabs : [active] where tab.dirty {
            await tab.save(store)
            if tab.dirty {
                select(tab)
                return
            }
        }
    }
}
