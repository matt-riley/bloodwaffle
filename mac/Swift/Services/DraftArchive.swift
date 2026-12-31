import CryptoKit
import Darwin
import Foundation

// A tab can be edited before the first layout checkpoint. Each copy has
// enough identity to reopen on its own, including separate windows on one file.
package struct FileRecovery: Codable {
    package let id: UUID
    package let group: UUID
    package let who, selection: UInt64
    package let folder: String
    package let location: EditorLocation
    package let version: Data
    package let crlf: Bool
    package let text: String
    package var baseText: String? // Optional for pre-merge recovery records.

    // A comparison only. We always need a fresh, authenticated read to save.
    package static func version(of file: ProjectDraft) -> Data {
        Data(SHA256.hash(data: Data(file.token.utf8)))
    }
    package init(id: UUID, group: UUID, who: UInt64, selection: UInt64, folder: String, location: EditorLocation, version: Data, crlf: Bool, text: String, baseText: String? = nil) {
        self.id = id
        self.group = group
        self.who = who
        self.selection = selection
        self.folder = folder
        self.location = location
        self.version = version
        self.crlf = crlf
        self.text = text
        self.baseText = baseText
    }
}

package struct RestoredWindow {
    package var layout: WindowLayout
    package var drafts: [FileRecovery] = []
    package init(layout: WindowLayout, drafts: [FileRecovery] = []) {
        self.layout = layout
        self.drafts = drafts
    }
}

package struct DraftArchive: Sendable {
    package let writer: DraftWriter
    package let directory: URL
    // Allow an over-limit paste and JSON escaping, independently of the
    // server's 512 KiB save limit. Never replace a valid copy with a partial one.
    private static let textLimit = 4 * 1024 * 1024
    // A second, independently escaped 512 KiB source now accompanies the draft.
    private static let limit = 2 * textLimit

    package init(directory: URL, writer: DraftWriter = .shared) {
        self.writer = writer
        self.directory = directory.appendingPathComponent("native-drafts-v1", isDirectory: true)
    }

    package func url(_ id: UUID) -> URL {
        directory.appendingPathComponent(id.uuidString + ".json")
    }

    package func save(_ draft: FileRecovery) throws {
        guard draft.text.utf8.count <= Self.textLimit else { throw CocoaError(.fileWriteOutOfSpace) }
        try PrivateRecovery.write(JSONEncoder().encode(draft), to: url(draft.id), limit: Self.limit)
    }

    package func remove(_ id: UUID) throws { try PrivateRecovery.remove(url(id)) }

    private func read(_ file: URL) throws -> FileRecovery {
        let data = try PrivateRecovery.read(file, limit: Self.limit)
        let copy = try JSONDecoder().decode(FileRecovery.self, from: data)
        guard file.lastPathComponent == url(copy.id).lastPathComponent, copy.version.count == SHA256.Digest.byteCount,
              copy.text.utf8.count <= Self.textLimit, copy.who == 1, copy.selection != 0, !copy.folder.isEmpty,
              copy.location.isProjectPath else { throw CocoaError(.fileReadCorruptFile) }
        return copy
    }

    // Do not serialize buffers into the layout, or rely on a delayed layout
    // write to find them after a crash. Leave unreadable records in place.
    package func restore(_ layouts: [WindowLayout]) -> (windows: [RestoredWindow], warning: String?) {
        writer.drain()
        var windows = layouts.map { RestoredWindow(layout: $0) }
        var warning: String?
        var groups: [UUID: [FileRecovery]] = [:]
        do {
            try PrivateRecovery.check(directory, create: false)
            let files = try FileManager.default.contentsOfDirectory(at: directory, includingPropertiesForKeys: nil,
                                                                     options: [.skipsHiddenFiles])
            for file in files where file.pathExtension == "json" {
                guard let copy = try? read(file) else {
                    warning = "Some local drafts couldn’t be read. The recovery files are still in native-drafts-v1."
                    continue
                }
                groups[copy.group, default: []].append(copy)
            }
        } catch CocoaError.fileReadNoSuchFile {
            return (windows, nil)
        } catch {
            return (windows, "Couldn’t open native-drafts-v1. Check the recovery folder’s permissions.")
        }

        for (group, copies) in groups {
            guard let first = copies.first, copies.allSatisfy({
                $0.selection == first.selection && $0.folder.utf8.elementsEqual(first.folder.utf8)
            }), Set(copies.map(\.location.path.pathBytes)).count == copies.count else {
                warning = "Some drafts had conflicting identities. Their recovery files were kept."
                continue
            }
            if let index = windows.firstIndex(where: {
                $0.layout.who == first.who && $0.layout.selection == first.selection &&
                $0.layout.editor?.group == group && $0.layout.editor?.folder.utf8.elementsEqual(first.folder.utf8) == true
            }), var editor = windows[index].layout.editor {
                // On a crash the draft can be newer than the layout. Prefer
                // its caret then, but honor later cursor-only moves otherwise.
                var missing = Dictionary(uniqueKeysWithValues: copies.map { ($0.location.path.pathBytes, $0.location) })
                for i in editor.tabs.indices {
                    if let saved = missing.removeValue(forKey: editor.tabs[i].path.pathBytes),
                       saved.draftRevision != editor.tabs[i].draftRevision {
                        editor.tabs[i] = saved
                    }
                }
                editor.tabs += missing.values
                windows[index].layout.editor = editor
                windows[index].drafts = copies
            } else {
                let path = first.location.path
                let editor = EditorLayout(folder: first.folder, tabs: copies.map(\.location), active: path,
                                          left: path, right: nil, split: false, fraction: 0.5,
                                          back: [], forward: [], group: group)
                let layout = WindowLayout(who: first.who, selection: first.selection, editor: editor)
                let restored = RestoredWindow(layout: layout, drafts: copies)
                // A newly opened editor or a skipped restore may have only
                // a workspace window on disk. Reuse it instead of duplicating it.
                if let index = windows.firstIndex(where: {
                    $0.layout.who == first.who && $0.layout.selection == first.selection && $0.layout.editor == nil
                }) {
                    windows[index].layout.editor = editor
                    windows[index].drafts = copies
                } else {
                    windows.append(restored)
                }
            }
        }
        if windows.count > WorkspaceArchive.windowLimit {
            windows = windows.filter { !$0.drafts.isEmpty } + windows.filter { $0.drafts.isEmpty }
            warning = "Only \(WorkspaceArchive.windowLimit) windows could reopen. Other drafts were kept."
        }
        return (Array(windows.prefix(WorkspaceArchive.windowLimit)), warning)
    }
}
