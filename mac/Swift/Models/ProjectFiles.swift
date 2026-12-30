import Foundation

struct ProjectFiles: Decodable {
    struct Item: Decodable, Identifiable {
        let name: String
        let directory: Bool
        var id: Data { name.pathBytes }
    }
    let directory: Bool
    let files: [Item]
    let text, preview: String
    let root: String?
    var truncated: Bool?
    var size: UInt64?
    var editToken: String? // Older servers can still display read-only previews.

    var ordered: [Item] {
        files.sorted {
            if $0.directory != $1.directory { return $0.directory }
            return $0.name.localizedStandardCompare($1.name) == .orderedAscending
        }
    }
}

// A filtered view only walks listings the user has already opened.
// The path (including its original UTF-8 spelling) is the identity.
struct ProjectOutline {
    struct Node: Identifiable {
        let name, parent, path: String
        let directory: Bool
        var id: Data { path.pathBytes }
    }

    private var listings: [Data: [Node]] = [:]
    private var incomplete: Set<Data> = []
    private(set) var root: String?
    var partial: Bool { !incomplete.isEmpty }
    func loaded(_ path: String) -> Bool { listings[path.pathBytes] != nil }
    func rows(_ path: String) -> [Node] { listings[path.pathBytes] ?? [] }

    func node(_ id: Data) -> Node? {
        let parent = id.lastIndex(of: 47).map { Data(id[..<$0]) } ?? Data()
        return listings[parent]?.first { $0.id == id }
    }

    func matches(_ search: String) -> [Node] {
        listings.values.flatMap { $0.filter { $0.path.localizedCaseInsensitiveContains(search) } }
            .sorted { $0.path.localizedStandardCompare($1.path) == .orderedAscending }
    }

    mutating func clear(_ path: String) {
        let key = path.pathBytes, prefix = key + [47]
        for id in listings.keys where key.isEmpty || id == key || id.starts(with: prefix) {
            listings[id] = nil
            incomplete.remove(id)
        }
    }

    mutating func load(_ result: ProjectFiles, at path: String) throws {
        guard result.directory else { throw ClientError.rejected("This path is no longer a folder.") }
        let key = path.pathBytes
        if path.isEmpty {
            if root != result.root { clear("") }
            root = result.root
        } else if root != result.root || node(key)?.directory != true {
            throw ClientError.rejected("The project changed. Refresh the project root.")
        }
        var seen = Set<Data>()
        let children: [Node] = result.ordered.compactMap { item in
            let name = item.name
            guard !name.isEmpty, name != ".", name != "..", !name.contains("/"), !name.contains("\0"),
                  seen.insert(item.id).inserted else { return nil }
            return Node(name: name, parent: path, path: path.isEmpty ? name : path + "/" + name,
                        directory: item.directory)
        }
        let folders = Set(children.filter(\.directory).map(\.id))
        for old in rows(path) where old.directory && !folders.contains(old.id) { clear(old.path) }
        listings[key] = children
        if result.truncated == true { incomplete.insert(key) } else { incomplete.remove(key) }
    }
}

struct ShellOutput: Decodable {
    let token: String
    let data: Data // Blood base64-encodes arbitrary PTY bytes, including partial UTF-8.
    let ended: Bool
    let serial: UInt64?
}

struct ProjectDraft: Identifiable {
    static let limit = 512 * 1024
    let id: UInt64
    let folder, path: String
    var token, text: String
    let crlf: Bool
    var jump: SourceJump?
    var readOnly: Bool { token.isEmpty }

    init?(id: UInt64, folder: String, path: String, file: ProjectFiles, allowReadOnly: Bool = false) {
        let token = file.editToken ?? ""
        guard !file.directory, file.preview.isEmpty, allowReadOnly || !token.isEmpty else { return nil }
        self.id = id
        self.folder = folder
        self.path = path
        self.token = token
        crlf = file.text.contains("\r\n") && !file.text.replacingOccurrences(of: "\r\n", with: "").contains("\n")
        text = crlf ? file.text.replacingOccurrences(of: "\r\n", with: "\n") : file.text
    }

    // Deleted, binary or inaccessible files can still offer a copy of the
    // unsaved text. No edit token means this tab can never write a file.
    init(unavailable copy: FileRecovery) {
        id = copy.selection
        folder = copy.folder
        path = copy.location.path
        token = ""
        crlf = copy.crlf
        text = ""
    }

    func encoded(_ draft: String) -> String {
        guard crlf else { return draft }
        return draft.replacingOccurrences(of: "\r\n", with: "\n").replacingOccurrences(of: "\n", with: "\r\n")
    }
}
