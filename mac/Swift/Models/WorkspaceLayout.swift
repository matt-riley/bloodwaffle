import Foundation

// Swift String equality normalizes Unicode. The server identifies files by
// their original UTF-8 bytes, including names with equivalent spellings.
extension String {
    package var pathBytes: Data { Data(utf8) }
}

// Only navigation metadata is Codable. Buffers, undo stacks, server credentials,
// file edit tokens and terminal state are never part of this archive.
package struct EditorLocation: Codable, Equatable {
    package let path: String
    package let offset: Int
    package let length: Int
    package let scrollY: Double?
    package let draftRevision: UUID?

    package static func == (lhs: Self, rhs: Self) -> Bool {
        lhs.path.pathBytes == rhs.path.pathBytes && lhs.offset == rhs.offset && lhs.length == rhs.length &&
            lhs.scrollY == rhs.scrollY && lhs.draftRevision == rhs.draftRevision
    }

    package init(path: String, range: NSRange, scrollY: Double? = nil, draftRevision: UUID? = nil) {
        self.path = path
        offset = range.location
        length = range.length
        self.scrollY = scrollY
        self.draftRevision = draftRevision
    }

    package var isProjectPath: Bool {
        !path.contains("\0") && path.utf8.count <= 4096 &&
        path.split(separator: "/", omittingEmptySubsequences: false)
            .allSatisfy { !$0.isEmpty && $0 != "." && $0 != ".." }
    }

    // Keep the cursor with unchanged text when an external edit moves
    // a line. Clamp endpoints inside the replaced region independently.
    package func relocated(from old: String, to new: String) -> NSRange {
        let before = range(in: old)
        var prefix = 0
        for (a, b) in zip(old.utf16, new.utf16) {
            if a != b { break }
            prefix += 1
        }
        let oldCount = old.utf16.count, newCount = new.utf16.count
        var suffix = 0
        for (a, b) in zip(old.utf16.reversed(), new.utf16.reversed()) {
            if a != b || suffix + prefix >= min(oldCount, newCount) { break }
            suffix += 1
        }
        func move(_ position: Int) -> Int {
            if position < prefix { return position }
            if position >= oldCount - suffix { return position + newCount - oldCount }
            return min(position, newCount - suffix)
        }
        let start = move(before.location)
        let mapped = NSRange(location: start, length: move(NSMaxRange(before)) - start)
        return EditorLocation(path: path, range: mapped).range(in: new)
    }

    // Files can change while the app is closed, or between two history visits.
    // Clamp before adding offsets and avoid landing inside a composed character.
    package func range(in source: String) -> NSRange {
        let text = source as NSString
        let start = min(max(0, offset), text.length)
        let count = min(max(0, length), text.length - start)
        if count > 0 {
            return text.rangeOfComposedCharacterSequences(for: NSRange(location: start, length: count))
        }
        let cursor = start == text.length ? start : text.rangeOfComposedCharacterSequence(at: start).location
        return NSRange(location: cursor, length: 0)
    }
}

package struct EditorLayout: Codable, Equatable {
    package let folder: String
    package var tabs: [EditorLocation]
    package let active: String
    package let left: String
    package let right: String?
    package let split: Bool
    package let fraction: Double
    package let back: [EditorLocation]
    package let forward: [EditorLocation]
    package var group: UUID? // Optional for layouts saved before draft recovery.

    // Reload through the same authenticated, folder-bound endpoint as Quick
    // Open. A single missing file must not prevent the other tabs from opening.
    package func loadFiles(api: WorkspaceAPI, id: UInt64) async throws -> [ProjectDraft] {
        var seen = Set<Data>()
        var files = [ProjectDraft]()
        for location in tabs {
            try Task.checkCancellation()
            let path = location.path
            guard location.isProjectPath, seen.insert(path.pathBytes).inserted else { continue }
            do {
                let file = try await api.files(id: id, path: path, folder: folder)
                if let draft = ProjectDraft(id: id, folder: folder, path: path, file: file, allowReadOnly: true) {
                    files.append(draft)
                }
            } catch ClientError.rejected {
                continue
            }
        }
        return files
    }
    package init(folder: String, tabs: [EditorLocation], active: String, left: String, right: String?, split: Bool, fraction: Double, back: [EditorLocation], forward: [EditorLocation], group: UUID? = nil) {
        self.folder = folder
        self.tabs = tabs
        self.active = active
        self.left = left
        self.right = right
        self.split = split
        self.fraction = fraction
        self.back = back
        self.forward = forward
        self.group = group
    }
}

package struct WindowLayout: Codable, Equatable {
    package let who: UInt64
    package let selection: UInt64
    package var editor: EditorLayout?
    package var windowID: UUID?
    package var geometry: WorkspaceGeometry?
    package var frame: NSRect?

    package init(who: UInt64, selection: UInt64, editor: EditorLayout? = nil, windowID: UUID? = nil,
                 geometry: WorkspaceGeometry? = nil, frame: NSRect? = nil) {
        self.who = who
        self.selection = selection
        self.editor = editor
        self.windowID = windowID
        self.geometry = geometry
        self.frame = frame
    }

    private enum CodingKeys: String, CodingKey { case who, selection, editor, windowID, geometry, frame }

    package init(from decoder: Decoder) throws {
        let fields = try decoder.container(keyedBy: CodingKeys.self)
        who = try fields.decode(UInt64.self, forKey: .who)
        selection = try fields.decode(UInt64.self, forKey: .selection)
        editor = try fields.decodeIfPresent(EditorLayout.self, forKey: .editor)
        windowID = try fields.decodeIfPresent(UUID.self, forKey: .windowID)
        // Damaged optional geometry must never prevent recovery of tabs or drafts.
        geometry = try? fields.decode(WorkspaceGeometry.self, forKey: .geometry)
        frame = try? fields.decode(NSRect.self, forKey: .frame)
    }
}

// The launcher signs into the server associated with this private directory.
// Ports and one-use sign-in links can change every time the app launches.
package struct WorkspaceArchive {
    package let url: URL
    package static let windowLimit = 24
    package var drafts: DraftArchive { DraftArchive(directory: url.deletingLastPathComponent()) }
    private static let limit = 4 * 1024 * 1024

    package init(directory: URL) {
        url = directory.appendingPathComponent("native-workspace-v1.json")
    }

    package static var local: Self {
        let env = ProcessInfo.processInfo.environment
        let home = env["HOME"] ?? NSHomeDirectory()
        return Self(directory: URL(fileURLWithPath: env["BLOODWAFFLE_DIR"] ?? home + "/.bloodwaffle",
                                   isDirectory: true))
    }

    package func load() -> [WindowLayout] { (try? readLayout()) ?? [] }

    private func readLayout() throws -> [WindowLayout] {
        let data = try PrivateRecovery.read(url, limit: Self.limit)
        let windows = try JSONDecoder().decode([WindowLayout].self, from: data)
        // Bound automatic window creation to the server's per-person presence limit.
        return Array(windows.lazy.filter { $0.selection != 0 && $0.who == 1 }.prefix(Self.windowLimit))
    }

    package func restore() -> (windows: [RestoredWindow], warning: String?) {
        do { return drafts.restore(try readLayout()) }
        catch CocoaError.fileReadNoSuchFile { return drafts.restore([]) }
        catch {
            let recovered = drafts.restore([])
            let warning = "Couldn’t open native-workspace-v1.json. Check the layout and its permissions."
            return (recovered.windows, [warning, recovered.warning].compactMap { $0 }.joined(separator: " "))
        }
    }

    package func save(_ windows: [WindowLayout]) throws {
        try PrivateRecovery.write(JSONEncoder().encode(windows), to: url, limit: Self.limit)
    }
}
