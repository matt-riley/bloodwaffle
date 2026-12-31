import Darwin
import Foundation

package struct DownloadCollision: LocalizedError {
    package var errorDescription: String? { "This file already exists. Choose a different name to download a new file." }
}

// Only URLs chosen explicitly by the user go through this loader. Never
// turn a folder from a remote server into a path to read on this Mac.
package enum LocalImport {
    package static let limit = 4 * 1024 * 1024

    package static func read(_ url: URL, reserve: (@MainActor @Sendable (Int) throws -> Void)? = nil) async throws -> Data {
        guard url.isFileURL, url.host?.isEmpty != false || url.host == "localhost" else {
            throw ClientError.rejected("Choose a local file.")
        }
        let access = url.startAccessingSecurityScopedResource()
        defer { if access { url.stopAccessingSecurityScopedResource() } }
        let fd = open(url.path, O_RDONLY | O_NOFOLLOW | O_NONBLOCK | O_CLOEXEC)
        guard fd >= 0 else { throw ClientError.rejected("Choose a readable file without links.") }
        let input = FileHandle(fileDescriptor: fd, closeOnDealloc: true)
        defer { try? input.close() }
        var attributes = stat()
        guard fstat(fd, &attributes) == 0, attributes.st_mode & S_IFMT == S_IFREG,
              (0...Int64(limit)).contains(attributes.st_size) else {
            throw ClientError.rejected("Choose a regular file of up to 4 MiB.")
        }
        try await reserve?(Int(attributes.st_size))
        try Task.checkCancellation()
        let data = try input.read(upToCount: limit + 1) ?? Data()
        guard data.count == attributes.st_size else {
            throw ClientError.rejected("The file changed while reading. Choose it again.")
        }
        if reserve != nil { try PromptAttachment.validate(data) }
        return data
    }

    package static func save(_ data: Data, to url: URL) async throws {
        guard url.isFileURL, data.count <= limit else { throw ClientError.rejected("Invalid destination or file size.") }
        try Task.checkCancellation()
        // The panel may have been open for a while. Never truncate a file
        // or follow a link that appeared at the chosen path in the meantime.
        do { try data.write(to: url, options: [.withoutOverwriting]) }
        catch CocoaError.fileWriteFileExists { throw DownloadCollision() }
    }
}

// Capture the server's opaque selection while listing the directory. A
// panel reply cannot silently rebind an old action to a different project.
package struct ProjectSelection: Equatable, Sendable {
    package let id: UInt64
    package let folder, instance, root: String
    package let window, visit: UUID
    package private(set) var path: String

    @MainActor package init?(_ store: WorkspaceStore, directory: String, root: String?) {
        guard let state = store.detail, state.canReview, let root, !root.isEmpty,
              !store.instance.isEmpty, store.offline == nil else { return nil }
        id = state.selected
        folder = state.folder
        instance = store.instance
        window = store.windowID
        visit = store.navigation
        self.root = root
        path = directory
    }

    package var displayPath: String { path.isEmpty ? folder : (folder == "/" ? "/" : folder + "/") + path }

    package func child(_ name: String) -> Self? {
        guard !name.isEmpty, name != ".", name != "..", !name.contains("/"), !name.contains("\0") else { return nil }
        var child = self
        child.path = path.isEmpty ? name : path + "/" + name
        return child
    }

    @MainActor package func current(in store: WorkspaceStore) -> Bool {
        guard let state = store.detail else { return false }
        return state.canReview && state.selected == id && state.folder.utf8.elementsEqual(folder.utf8)
            && store.windowID == window && store.navigation == visit && store.instance == instance
            && store.offline == nil && !store.expired && !store.closed && !store.reviewingClose
    }

    @MainActor package func check(_ store: WorkspaceStore) throws {
        try Task.checkCancellation()
        guard current(in: store) else {
            throw ClientError.rejected("The workspace or your access changed. Reopen Files and choose the item again.")
        }
    }

    @MainActor package func upload(_ url: URL, in store: WorkspaceStore,
                           stillSelected: () -> Bool = { true }) async throws {
        try check(store)
        let data = try await LocalImport.read(url)
        try check(store)
        guard stillSelected() else { throw ClientError.rejected("The open folder changed.") }
        try await store.api.upload(id: id, directory: path, root: root, name: url.lastPathComponent, data: data)
    }

    @MainActor package func bytes(in store: WorkspaceStore) async throws -> Data {
        try check(store)
        let data = try await store.api.download(id: id, path: path, root: root)
        try check(store)
        guard data.count <= LocalImport.limit else { throw ClientError.rejected("The file limit is 4 MiB.") }
        return data
    }

    @MainActor package func download(to url: URL, in store: WorkspaceStore) async throws {
        let data = try await bytes(in: store)
        try await LocalImport.save(data, to: url)
    }

    @MainActor package func download(in store: WorkspaceStore, choosing: (URL?) async -> URL?) async throws -> URL? {
        var collision: URL?
        try check(store)
        while let url = await choosing(collision) {
            try check(store)
            do {
                try await download(to: url, in: store)
                return url
            } catch is DownloadCollision {
                try check(store)
                collision = url
            }
        }
        return nil
    }
}
