import Darwin
import Foundation
import WaffleCore

enum PrivateRecordChecks {
    static func run() throws {
        let fm = FileManager.default
        let root = fm.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        try fm.createDirectory(at: root, withIntermediateDirectories: false, attributes: [.posixPermissions: 0o700])
        defer { try? fm.removeItem(at: root) }
        let url = root.appendingPathComponent("record"), other = root.appendingPathComponent("other")
        let first = Data("original".utf8), second = Data("edited".utf8)
        func read() -> Data? { try? PrivateRecovery.read(url, limit: 8) }
        func listing() throws -> [String] { try fm.contentsOfDirectory(atPath: root.path) }
        try PrivateRecovery.write(first, to: url, limit: 8)
        precondition(read() == first && (try? PrivateRecovery.read(url, limit: 7)) == nil)

        // Replacing a named record after validation cannot redirect its open descriptor.
        let handle = try PrivateRecovery.openRecord(url, limit: 8)
        try PrivateRecovery.write(second, to: url, limit: 8)
        let bytes = try handle.readToEnd()
        try handle.close()
        precondition(bytes == first && read() == second)

        try fm.linkItem(at: url, to: other)
        precondition(read() == nil)
        try fm.removeItem(at: other)
        try fm.moveItem(at: url, to: other)
        try fm.createSymbolicLink(at: url, withDestinationURL: other)
        precondition(read() == nil)
        precondition((try? PrivateRecovery.write(first, to: url, limit: 8)) == nil)
        try fm.removeItem(at: url)
        precondition(mkfifo(url.path, 0o600) == 0 && read() == nil)
        try fm.removeItem(at: url)
        try fm.moveItem(at: other, to: url)
        precondition(read() == second)

        // An unwritable checkpoint or failed file sync leaves the last committed
        // record in place. A failed directory sync still refuses the receipt.
        precondition((try? PrivateRecovery.write(first, to: url, limit: 2)) == nil)
        var calls = 0
        do {
            try PrivateRecovery.write(first, to: url, limit: 8) { fd in
                calls += 1
                var info = stat()
                precondition(fstat(fd, &info) == 0 && info.st_mode & 0o7777 == 0o600)
                throw CocoaError(.fileWriteUnknown)
            }
            preconditionFailure("Accepted a failed file sync")
        } catch CocoaError.fileWriteUnknown {}
        precondition(calls == 1 && read() == second && (try? listing()) == ["record"])
        let writer = DraftWriter()
        let receipt = writer.submit(url, write: {
            try PrivateRecovery.write(first, to: url, limit: 8) { fd in
                var info = stat()
                precondition(fstat(fd, &info) == 0)
                guard info.st_mode & S_IFMT != S_IFDIR else { throw CocoaError(.fileWriteUnknown) }
                try PrivateRecovery.synchronize(fd)
            }
        }, completion: { _ in })
        writer.drain()
        precondition(!receipt.succeeded && read() == first && (try? listing()) == ["record"])
        try PrivateRecovery.remove(url)
        precondition((try? listing()) == [])
    }
}
