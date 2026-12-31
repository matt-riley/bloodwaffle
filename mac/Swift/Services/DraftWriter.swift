import Foundation

// At most one operation in flight, plus the latest version per destination.
// The lock protects only the pending map. Disk I/O never holds it or calls
// back synchronously into AppKit.
package final class DraftWriter: @unchecked Sendable {
    package static let shared = DraftWriter()
    private let queue = DispatchQueue(label: "bloodwaffle.drafts", qos: .utility)
    private let lock = NSLock()
    private let capacity: Int
    private let beforeWrite: @Sendable () -> Void
    private var pending: [URL: @Sendable () -> Void] = [:]
    package var pendingCount: Int { lock.withLock { pending.count } }

    package init(capacity: Int = 128, beforeWrite: @escaping @Sendable () -> Void = {}) {
        self.capacity = capacity
        self.beforeWrite = beforeWrite
    }

    // Only the most recent receipt is consumed. A superseded or rejected
    // write must never claim that newer text is safe to close.
    package final class Receipt: @unchecked Sendable {
        private let lock = NSLock()
        private var success = false
        package var succeeded: Bool { lock.withLock { success } }
        fileprivate func markWritten() { lock.withLock { success = true } }
    }

    package func submit(_ url: URL, write: @escaping @Sendable () throws -> Void,
                completion: @escaping @MainActor @Sendable (Receipt) -> Void) -> Receipt {
        let receipt = Receipt()
        lock.withLock {
            let scheduled = pending[url] != nil
            guard scheduled || pending.count < capacity else {
                DispatchQueue.main.async { completion(receipt) }
                return
            }
            pending[url] = {
                if (try? write()) != nil { receipt.markWritten() }
                DispatchQueue.main.async { completion(receipt) }
            }
            guard !scheduled else { return }
            queue.async { [self] in
                let latest = lock.withLock { pending.removeValue(forKey: url) }
                beforeWrite()
                latest?()
            }
        }
        return receipt
    }

    // Explicit read, close, discard and quit boundaries only.
    package func drain() { queue.sync {} }
}
