import Darwin
import Foundation

// The site may have been moved or restored between launches. Reject links and
// broadened access before reading or writing either kind of recovery record.
enum PrivateRecovery {
    static func check(_ directory: URL, create: Bool) throws {
        let fm = FileManager.default
        if create && !fm.fileExists(atPath: directory.path) {
            try fm.createDirectory(at: directory, withIntermediateDirectories: false,
                                   attributes: [.posixPermissions: 0o700])
        }
        let attributes = try fm.attributesOfItem(atPath: directory.path)
        guard attributes[.type] as? FileAttributeType == .typeDirectory,
              attributes[.ownerAccountID] as? UInt32 == getuid(),
              attributes[.posixPermissions] as? Int == 0o700 else { throw CocoaError(.fileWriteNoPermission) }
    }

    static func read(_ file: URL, limit: Int) throws -> Data {
        try check(file.deletingLastPathComponent(), create: false)
        let attributes = try FileManager.default.attributesOfItem(atPath: file.path)
        guard attributes[.type] as? FileAttributeType == .typeRegular,
              attributes[.ownerAccountID] as? UInt32 == getuid(),
              attributes[.posixPermissions] as? Int == 0o600,
              let size = attributes[.size] as? Int, size <= limit else { throw CocoaError(.fileReadCorruptFile) }
        let data = try Data(contentsOf: file)
        guard data.count <= limit else { throw CocoaError(.fileReadCorruptFile) }
        return data
    }

    static func write(_ data: Data, to file: URL, limit: Int) throws {
        guard data.count <= limit else { throw CocoaError(.fileWriteOutOfSpace) }
        let directory = file.deletingLastPathComponent()
        try check(directory, create: true)
        let temp = directory.appendingPathComponent("." + UUID().uuidString)
        let fd = open(temp.path, O_WRONLY | O_CREAT | O_EXCL | O_CLOEXEC, 0o600)
        guard fd >= 0 else { throw CocoaError(.fileWriteUnknown) }
        defer { unlink(temp.path) }
        let output = FileHandle(fileDescriptor: fd, closeOnDealloc: true)
        try output.write(contentsOf: data)
        try output.close()
        guard rename(temp.path, file.path) == 0 else { throw CocoaError(.fileWriteUnknown) }
    }

    static func remove(_ file: URL) throws {
        // A first write may have failed before installing any copy.
        var metadata = stat()
        if lstat(file.path, &metadata) != 0 && errno == ENOENT { return }
        try check(file.deletingLastPathComponent(), create: false)
        if unlink(file.path) != 0 && errno != ENOENT { throw CocoaError(.fileWriteUnknown) }
    }
}
