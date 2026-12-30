import Darwin
import Foundation

// Layout, project edits and opt-in conversations share the same private
// storage policy. Keep operations anchored to the checked directory even
// when the site is moved between launches.
package enum PrivateRecovery {
    private static func openDirectory(_ directory: URL, create: Bool) throws -> Int32 {
        if create && mkdir(directory.path, 0o700) != 0 && errno != EEXIST {
            throw CocoaError(.fileWriteNoPermission)
        }
        let fd = open(directory.path, O_RDONLY | O_DIRECTORY | O_NOFOLLOW | O_CLOEXEC)
        guard fd >= 0 else {
            if errno == ENOENT { throw CocoaError(.fileReadNoSuchFile) }
            throw CocoaError(.fileReadNoPermission)
        }
        var info = stat()
        guard fstat(fd, &info) == 0, info.st_uid == getuid(), info.st_mode & 0o7777 == 0o700 else {
            close(fd)
            throw CocoaError(.fileReadNoPermission)
        }
        return fd
    }

    package static func check(_ directory: URL, create: Bool) throws {
        close(try openDirectory(directory, create: create))
    }

    private static func isPrivate(_ info: stat) -> Bool {
        info.st_mode & S_IFMT == S_IFREG && info.st_nlink == 1 &&
            info.st_uid == getuid() && info.st_mode & 0o7777 == 0o600
    }

    // Open before inspecting, and use that descriptor for the bounded read.
    // O_NONBLOCK lets us reject a FIFO without waiting for a writer.
    package static func openRecord(_ file: URL, limit: Int) throws -> FileHandle {
        let directory = try openDirectory(file.deletingLastPathComponent(), create: false)
        defer { close(directory) }
        let fd = openat(directory, file.lastPathComponent, O_RDONLY | O_NOFOLLOW | O_NONBLOCK | O_CLOEXEC)
        guard fd >= 0 else {
            if errno == ENOENT { throw CocoaError(.fileReadNoSuchFile) }
            throw CocoaError(.fileReadNoPermission)
        }
        var info = stat()
        guard fstat(fd, &info) == 0, isPrivate(info), info.st_size >= 0, info.st_size <= limit else {
            close(fd)
            throw CocoaError(.fileReadCorruptFile)
        }
        return FileHandle(fileDescriptor: fd, closeOnDealloc: true)
    }

    package static func read(_ file: URL, limit: Int) throws -> Data {
        let handle = try openRecord(file, limit: limit)
        defer { try? handle.close() }
        var data = Data()
        while let block = try handle.read(upToCount: min(64 * 1024, limit - data.count + 1)), !block.isEmpty {
            guard block.count <= limit - data.count else { throw CocoaError(.fileReadCorruptFile) }
            data.append(block)
        }
        return data
    }

    package static func synchronize(_ fd: Int32) throws {
        while fsync(fd) != 0 {
            if errno != EINTR { throw CocoaError(.fileWriteUnknown) }
        }
    }

    private static func existingRecord(_ directory: Int32, _ name: String) throws -> Bool {
        var info = stat()
        if fstatat(directory, name, &info, AT_SYMLINK_NOFOLLOW) == 0 {
            guard isPrivate(info) else { throw CocoaError(.fileWriteNoPermission) }
            return true
        }
        if errno == ENOENT { return false }
        throw CocoaError(.fileWriteUnknown)
    }

    package static func write(_ data: Data, to file: URL, limit: Int,
                      sync: (Int32) throws -> Void = synchronize) throws {
        guard data.count <= limit else { throw CocoaError(.fileWriteOutOfSpace) }
        let directory = try openDirectory(file.deletingLastPathComponent(), create: true)
        defer { close(directory) }
        let name = file.lastPathComponent, temp = "." + UUID().uuidString
        let fd = openat(directory, temp, O_WRONLY | O_CREAT | O_EXCL | O_CLOEXEC | O_NOFOLLOW, 0o600)
        guard fd >= 0 else { throw CocoaError(.fileWriteUnknown) }
        var published = false
        defer { if !published { unlinkat(directory, temp, 0) } }
        let output = FileHandle(fileDescriptor: fd, closeOnDealloc: true)
        guard fchmod(fd, 0o600) == 0 else { throw CocoaError(.fileWriteNoPermission) }
        try output.write(contentsOf: data)
        try sync(fd)
        try output.close()
        _ = try existingRecord(directory, name)
        guard renameat(directory, temp, directory, name) == 0 else { throw CocoaError(.fileWriteUnknown) }
        published = true
        // A visible replacement with a failed directory sync is not a
        // committed checkpoint. The writer must refuse its receipt on close.
        try sync(directory)
    }

    package static func remove(_ file: URL) throws {
        // A first write may have failed before installing any copy.
        var metadata = stat()
        if lstat(file.path, &metadata) != 0 && errno == ENOENT { return }
        let directory = try openDirectory(file.deletingLastPathComponent(), create: false)
        defer { close(directory) }
        let name = file.lastPathComponent
        if try existingRecord(directory, name) {
            guard unlinkat(directory, name, 0) == 0 else { throw CocoaError(.fileWriteUnknown) }
            try synchronize(directory)
        }
    }
}
