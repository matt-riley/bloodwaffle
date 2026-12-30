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
