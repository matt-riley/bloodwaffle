import CoreServices
import Darwin
import Foundation

// An event is only a hint. File data and write permissions always come
// through the authenticated, folder-bound server endpoint.
enum ProjectFileWatcher {
    private struct Identity: Equatable, Sendable {
        let device: dev_t
        let inode: ino_t
        let changed: timespec

        init?(_ path: String) {
            var info = stat()
            guard lstat(path, &info) == 0 else { return nil }
            device = info.st_dev
            inode = info.st_ino
            changed = info.st_ctimespec
        }

        static func == (a: Self, b: Self) -> Bool {
            a.device == b.device && a.inode == b.inode &&
            a.changed.tv_sec == b.changed.tv_sec && a.changed.tv_nsec == b.changed.tv_nsec
        }
    }

    static func observe(folder: String, path: String, initial: Bool = true,
                        onChange: @escaping @MainActor () async -> Void) async {
        guard !folder.isEmpty, folder.hasPrefix("/"), path.isEmpty ||
                EditorLocation(path: path, range: NSRange()).isProjectPath else { return }
        let root = URL(fileURLWithPath: folder, isDirectory: true)
        let file = path.isEmpty ? root : root.appendingPathComponent(path)
        let target = file.path
        let parent = file.deletingLastPathComponent().path
        let (events, sender) = AsyncStream<Void>.makeStream(bufferingPolicy: .bufferingNewest(1))
        var sources: [DispatchSourceFileSystemObject] = []
        var retry: Task<Void, Never>?

        func attach(_ name: String, ifChanged previous: Identity? = nil, parent: Bool = false) -> Bool {
            let directory = parent ? Identity(name) : nil
            let fd = open(name, O_EVTONLY | O_CLOEXEC | O_NOFOLLOW)
            guard fd >= 0 else { return false }
            let source = DispatchSource.makeFileSystemObjectSource(fileDescriptor: fd,
                eventMask: [.write, .extend, .delete, .rename, .attrib, .link, .revoke], queue: .global(qos: .utility))
            source.setCancelHandler { close(fd) }
            source.setEventHandler {
                // A sibling changed. Only reread the tab if this path was
                // replaced, removed, recreated or otherwise changed too.
                if !parent || Identity(target) != previous || Identity(name)?.inode != directory?.inode {
                    // A missing file can still have a renamed parent. In that
                    // case the old directory descriptor no longer watches it.
                    sender.yield(())
                }
            }
            sources.append(source)
            source.resume()
            return true
        }

        func disconnect() {
            retry?.cancel()
            retry = nil
            for source in sources { source.cancel() }
            sources.removeAll()
        }
        func connect() {
            let previous = Identity(target)
            let parentOK = path.isEmpty || attach(parent, ifChanged: previous, parent: true)
            let fileOK = attach(target)
            // A parent may disappear too, or the process may be out of file
            // descriptors. Retry until native observation is available again.
            if !parentOK || (!fileOK && (previous != nil || path.isEmpty)) {
                retry = Task {
                    do { try await Task.sleep(for: .seconds(3)) } catch { return }
                    sender.yield(())
                }
            }
        }

        connect()
        defer { disconnect(); sender.finish() }
        if initial && !Task.isCancelled { await onChange() }
        for await _ in events {
            // Let editors finish their truncate/write or temporary-file rename.
            do { try await Task.sleep(for: .milliseconds(150)) } catch { return }
            disconnect()
            connect()
            await onChange()
        }
    }

    // An open Git review also needs new paths and edits in subdirectories
    // for files that have never had a tab. A single directory-level event
    // stream invalidates that view without traversing the tree or reading
    // contents here. Keep the callback and teardown on the same serial queue.
    private final class TreeEvents {
        let channel = AsyncStream<Void>.makeStream(bufferingPolicy: .bufferingNewest(1))
    }

    @MainActor
    static func observeTree(folder: String, onChange: @escaping @MainActor (Bool) async -> Void) async {
        guard !Task.isCancelled else { return }
        let events = TreeEvents()
        var context = FSEventStreamContext(version: 0, info: Unmanaged.passUnretained(events).toOpaque(),
            retain: { info in
                if let info { _ = Unmanaged<TreeEvents>.fromOpaque(info).retain() }
                return info
            }, release: { info in
                if let info { Unmanaged<TreeEvents>.fromOpaque(info).release() }
            }, copyDescription: nil)
        guard folder.hasPrefix("/"), let stream = FSEventStreamCreate(nil, { _, info, _, _, _, _ in
            guard let info else { return }
            Unmanaged<TreeEvents>.fromOpaque(info).takeUnretainedValue().channel.continuation.yield(())
        }, &context, [folder] as CFArray, FSEventStreamEventId(kFSEventStreamEventIdSinceNow),
           0.5, FSEventStreamCreateFlags(kFSEventStreamCreateFlagWatchRoot)) else {
            await onChange(false)
            return
        }
        FSEventStreamSetDispatchQueue(stream, .main)
        let started = FSEventStreamStart(stream)
        defer {
            if started { FSEventStreamStop(stream) }
            FSEventStreamInvalidate(stream)
            FSEventStreamRelease(stream)
            events.channel.continuation.finish()
        }
        await onChange(started)
        guard started else { return }
        for await _ in events.channel.stream {
            guard !Task.isCancelled else { return }
            await onChange(true)
        }
    }
}
