import Foundation
import Observation

// An allowlist, separate from Draft and Command. Never encode a request ID,
// a model choice, an attachment, a login link or a plan approval here.
package struct ConversationCopy: Codable, Equatable {
    package let text: String
    package let audience: Audience
    package let planning: Bool
    package let hadAttachments: Bool?
    package let chosen: ChosenCommand?

    package init?(_ draft: Draft) {
        guard !draft.text.isEmpty, draft.text.utf8.count <= 65536,
              !Self.containsCredential(draft.text) else { return nil }
        text = draft.text
        audience = draft.audience
        chosen = draft.chosen
        hadAttachments = draft.needsAttachmentReview || !draft.attachments.isEmpty ? true : nil
        planning = draft.audience == .agent && (draft.plan != nil || draft.needsPlanReview)
    }

    package static func containsCredential(_ text: String) -> Bool {
        text.firstMatch(of: /(?i)(#(?:login|owner|invite)=|bearer\s+)[0-9a-f]{64}/) != nil
    }
}

// One store per signed-in local site, shared by its windows. The existence of
// the private file records opt-in. Deleted files contain no residual setting.
@MainActor @Observable
package final class ConversationArchive {
    package let url: URL
    package private(set) var enabled = false
    package private(set) var warning: String?
    private var receipt: DraftWriter.Receipt?
    package var hasCopies: Bool { contents.windows.values.contains { !$0.isEmpty } }
    package var pending: Bool { receipt != nil }
    private nonisolated static let limit = 8 * 1024 * 1024
    private let writer = DraftWriter.shared
    private var contents = Contents()

    private struct Contents: Codable, Sendable {
        let account: UInt64
        var windows: [UUID: [UInt64: ConversationCopy]]
        init(account: UInt64 = 1, windows: [UUID: [UInt64: ConversationCopy]] = [:]) {
            self.account = account
            self.windows = windows
        }
    }

    package init(directory: URL) {
        url = directory.appendingPathComponent("native-conversations-v1", isDirectory: true)
            .appendingPathComponent("owner.json")
        do {
            let data = try PrivateRecovery.read(url, limit: Self.limit)
            let saved = try JSONDecoder().decode(Contents.self, from: data)
            guard saved.account == 1, saved.windows.values.allSatisfy({ drafts in
                drafts.allSatisfy { id, copy in
                    id != 0 && copy.text.utf8.count <= 65536 && !ConversationCopy.containsCredential(copy.text)
                }
            }) else { throw CocoaError(.fileReadCorruptFile) }
            contents = saved
            enabled = true
        } catch CocoaError.fileReadNoSuchFile {
            // New sites keep messages in memory until the owner opts in.
        } catch {
            warning = "Couldn’t open saved messages. Check the permissions of native-conversations-v1."
        }
    }

    package func setEnabled(_ active: Bool) {
        if active {
            enabled = true
            persist()
        } else {
            enabled = false
            contents = Contents()
            receipt = nil
            writer.drain()
            do {
                try PrivateRecovery.remove(url)
                warning = nil
            } catch {
                warning = "Recovery is off, but removing the old copy failed. Check native-conversations-v1 and clear it again."
            }
        }
    }

    package func copies(for window: UUID) -> [UInt64: ConversationCopy] {
        contents.windows[window] ?? [:]
    }

    // A crash can happen before the layout checkpoint. Never redirect a
    // missing window's unsent text to whichever window happens to open first.
    package func addingOrphans(to windows: [RestoredWindow]) -> [RestoredWindow] {
        var result = windows
        let present = Set(windows.compactMap { $0.layout.windowID })
        for (window, copies) in contents.windows where !present.contains(window) {
            if let item = copies.keys.min(), result.count < WorkspaceArchive.windowLimit {
                result.append(RestoredWindow(layout: WindowLayout(who: 1, selection: item, windowID: window)))
            }
        }
        return result
    }

    package func record(_ draft: Draft?, in window: UUID, item: UInt64) {
        guard enabled else { return }
        var values = copies(for: window)
        values[item] = draft.flatMap(ConversationCopy.init)
        contents.windows[window] = values.isEmpty ? nil : values
        persist()
    }

    package func erase(_ windows: Set<UUID>) -> Bool {
        guard enabled, !windows.isDisjoint(with: contents.windows.keys) else { return true }
        let previous = contents
        contents.windows = contents.windows.filter { !windows.contains($0.key) }
        persist()
        if flush() { return true }
        contents = previous
        return false
    }

    package func forget(_ window: UUID) {
        if contents.windows.removeValue(forKey: window) != nil { persist() }
    }

    package func restrict(to state: Snapshot) {
        guard enabled, state.who == contents.account else { return }
        let allowed = Set(state.rows.filter(\.canKeepDraft).map(\.id))
        var changed = false
        for (window, drafts) in contents.windows {
            let kept = drafts.filter { allowed.contains($0.key) && ($0.value.audience == .team || state.work) }
            guard kept.count != drafts.count else { continue }
            contents.windows[window] = kept.isEmpty ? nil : kept
            changed = true
        }
        if changed { persist() }
    }

    private func persist() {
        guard enabled else { return }
        let copy = contents, file = url
        receipt = writer.submit(url, write: {
            try PrivateRecovery.write(JSONEncoder().encode(copy), to: file, limit: Self.limit)
        }, completion: { [weak self] in self?.acknowledge($0) })
    }

    private func acknowledge(_ result: DraftWriter.Receipt) {
        guard receipt === result else { return }
        receipt = nil
        warning = result.succeeded ? nil :
            "Couldn’t save conversation drafts. Keep this window open and check disk space, permissions and message sizes."
    }

    @discardableResult
    package func flush() -> Bool {
        if let receipt { writer.drain(); acknowledge(receipt) }
        return warning == nil
    }
}
