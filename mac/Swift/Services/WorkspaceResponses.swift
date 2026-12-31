import Foundation
import Synchronization

package struct ConnectionPolicy: Sendable {
    // An 8 MiB history may expand substantially under JSON escaping. Leave
    // room for the remaining rows, document, active turn and pending work.
    package var responseBytes = 128 * 1024 * 1024
    package var patchBytes = 16 * 1024 * 1024
    package var reviewTime: Duration = .seconds(55)
    package var onInvalidation: (@Sendable () -> Void)?

    package init(responseBytes: Int = 128 * 1024 * 1024, patchBytes: Int = 16 * 1024 * 1024,
                 reviewTime: Duration = .seconds(55), onInvalidation: (@Sendable () -> Void)? = nil) {
        self.responseBytes = responseBytes
        self.patchBytes = patchBytes
        self.reviewTime = reviewTime
        self.onInvalidation = onInvalidation
    }
}

// The session retains this delegate, never the API or a window. Only
// outstanding requests own buffers. Count bytes delivered after decompression
// even when a proxy omits Content-Length or sends a smaller wire size.
package final class WorkspaceResponses: NSObject, URLSessionDataDelegate {
    private struct Reply {
        let continuation: CheckedContinuation<(Data, HTTPURLResponse), Error>
        var data = Data()
    }

    private let pending = Mutex<[Int: Reply]>([:])
    package let policy: ConnectionPolicy

    package init(_ policy: ConnectionPolicy) { self.policy = policy }

    package func read(_ request: URLRequest, using session: URLSession) async throws -> (Data, HTTPURLResponse) {
        try Task.checkCancellation()
        let task = session.dataTask(with: request)
        let id = task.taskIdentifier
        return try await withTaskCancellationHandler {
            try await withCheckedThrowingContinuation { continuation in
                pending.withLock { $0[id] = Reply(continuation: continuation) }
                if Task.isCancelled { task.cancel() } else { task.resume() }
            }
        } onCancel: {
            // Cancellation before registration is picked up by the check
            // above, so a completion cannot race ahead of its continuation.
            if self.pending.withLock({ $0[id] != nil }) { task.cancel() }
        }
    }

    package func urlSession(_ session: URLSession, didBecomeInvalidWithError error: Error?) {
        policy.onInvalidation?()
    }

    package func urlSession(_ session: URLSession, task: URLSessionTask,
                    willPerformHTTPRedirection response: HTTPURLResponse,
                    newRequest request: URLRequest,
                    completionHandler: @escaping @Sendable (URLRequest?) -> Void) {
        completionHandler(nil)
    }

    package func urlSession(_ session: URLSession, dataTask: URLSessionDataTask,
                    didReceive response: URLResponse,
                    completionHandler: @escaping @Sendable (URLSession.ResponseDisposition) -> Void) {
        if response.expectedContentLength > policy.responseBytes {
            let reply = pending.withLock { $0.removeValue(forKey: dataTask.taskIdentifier) }
            completionHandler(.cancel)
            reply?.continuation.resume(throwing: ClientError.responseTooLarge)
        } else {
            completionHandler(.allow)
        }
    }

    package func urlSession(_ session: URLSession, dataTask: URLSessionDataTask, didReceive data: Data) {
        let id = dataTask.taskIdentifier
        let rejected: Reply? = pending.withLock { requests in
            guard let count = requests[id]?.data.count else { return nil }
            guard data.count <= policy.responseBytes - count else { return requests.removeValue(forKey: id) }
            requests[id]?.data.append(data)
            return nil
        }
        if let rejected {
            dataTask.cancel()
            rejected.continuation.resume(throwing: ClientError.responseTooLarge)
        }
    }

    package func urlSession(_ session: URLSession, task: URLSessionTask, didCompleteWithError error: Error?) {
        guard let reply = pending.withLock({ $0.removeValue(forKey: task.taskIdentifier) }) else { return }
        if let error {
            let code = (error as? URLError)?.code
            if code == .cancelled { reply.continuation.resume(throwing: CancellationError()) }
            else if code == .timedOut { reply.continuation.resume(throwing: ClientError.timeout) }
            else { reply.continuation.resume(throwing: error) }
        } else if let response = task.response as? HTTPURLResponse {
            reply.continuation.resume(returning: (reply.data, response))
        } else {
            reply.continuation.resume(throwing: ClientError.malformed)
        }
    }
}
