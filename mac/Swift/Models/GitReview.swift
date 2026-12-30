import Foundation

struct RepositoryReview: Decodable, Sendable {
    struct Commit: Decodable, Identifiable, Sendable {
        let oid, subject: String
        var id: String { oid }
    }

    struct File: Decodable, Sendable {
        let path, status: String
        let version: String?
    }

    let history: [Commit]
    let files: [File]
    var patch: String
    let truncated: Bool?
    let historyIncomplete: Bool?
    let patchTruncated: Bool?
    let patchCursor: String?
    let nextOffset: UInt64?
    let warning: String?
    let repository: GitSnapshot?

    // A single XY status can describe two different patches. Conversely a
    // staged deletion and an untracked replacement can share a pathname.
    func changes(split: Bool) -> [GitChange] {
        files.flatMap { file -> [GitChange] in
            func change(_ scope: GitChange.Scope, _ code: String) -> GitChange {
                GitChange(scope: scope, path: file.path, code: code, version: file.version ?? "")
            }
            let xy = file.status
            guard xy != "!!" else { return [] }
            if !split { return [change(.combined, xy)] }
            if xy == "??" { return [change(.unstaged, "?")] }
            if ["DD", "AU", "UD", "UA", "DU", "AA", "UU"].contains(xy) || xy.count != 2 {
                return [change(.conflict, xy)]
            }
            var rows = [GitChange]()
            if xy.first != " " { rows.append(change(.staged, String(xy.prefix(1)))) }
            if xy.last != " " { rows.append(change(.unstaged, String(xy.suffix(1)))) }
            return rows
        }
    }

    func writeRestriction(folder: String) -> String? {
        guard let repository, !repository.root.isEmpty else {
            return "Restart with the updated Bloodwaffle server to stage files and commit."
        }
        guard repository.root.utf8.elementsEqual(folder.utf8) else {
            return "Open the repository root as your project to stage files and commit."
        }
        if repository.partial || truncated == true || patchTruncated == true {
            return "The review is incomplete. Some paths are excluded or the list is too large to stage or commit safely."
        }
        if !repository.operation.isEmpty { return "Finish the current Git operation (\(repository.operation)) first." }
        if changes(split: true).contains(where: { $0.scope == .conflict }) {
            return "Resolve the unmerged Git entries before staging or committing."
        }
        return nil
    }
}

struct GitSnapshot: Decodable, Sendable {
    let root, gitDir, branch, head, index, operation: String
    let partial: Bool
    let identity: String?

    var destination: String {
        if branch.isEmpty { return "Detached HEAD · \(head.prefix(8))" }
        return head.isEmpty ? "\(branch) · first commit" : branch
    }

    func matches(_ other: Self) -> Bool {
        root.utf8.elementsEqual(other.root.utf8) && gitDir.utf8.elementsEqual(other.gitDir.utf8) &&
        branch.utf8.elementsEqual(other.branch.utf8) && head == other.head && index == other.index &&
        identity == other.identity && operation == other.operation && partial == other.partial
    }
}

struct GitChange: Identifiable, Sendable {
    enum Scope: String, Sendable { case staged, unstaged, conflict, combined }
    struct ID: Hashable, Sendable {
        let scope: Scope
        let path: Data
        let code: String
    }
    let scope: Scope
    let path, code, version: String
    var id: ID { ID(scope: scope, path: Data(path.utf8), code: code) }

    var displayPath: String {
        path.unicodeScalars.contains(where: { CharacterSet.controlCharacters.contains($0) }) ? path.debugDescription : path
    }

    var isProjectPath: Bool {
        guard EditorLocation(path: path, range: NSRange()).isProjectPath, !path.contains("\u{fffd}") else { return false }
        return !path.split(separator: "/").contains { $0.lowercased() == ".git" }
    }

    var canToggle: Bool {
        isProjectPath && (scope == .staged || (scope == .unstaged && !version.isEmpty))
    }
}

enum GitApplyResult: Sendable, Equatable {
    case cancelled
    case toggled(GitChange.ID)
    case committed(String)
}

// Only used for this commit, without changing a repository or global config.
struct GitIdentity: Sendable {
    var name = ""
    var email = ""

    var valid: Bool {
        let forbidden = CharacterSet.controlCharacters.union(CharacterSet(charactersIn: "<>"))
        return [name, email].allSatisfy {
            !$0.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty &&
            $0.utf8.count <= 512 && $0.rangeOfCharacter(from: forbidden) == nil
        } && email.rangeOfCharacter(from: .whitespacesAndNewlines) == nil
    }
}

// Freeze the displayed branch, index, file set and commit text together.
// Never reinterpret a click using a subsequent background refresh.
struct GitRequest: Identifiable, Sendable {
    enum Action: Sendable {
        case toggle(GitChange)
        case commit(String)
    }
    let id = UUID()
    let project: UInt64
    let snapshot: GitSnapshot
    let staged: [GitChange]
    let action: Action
    var identity: GitIdentity?

    static func validMessage(_ text: String) -> Bool {
        !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty && !text.contains("\0") && text.utf8.count <= 32768
    }

    init(project: UInt64, folder: String, review: RepositoryReview, action: Action) throws {
        if let issue = review.writeRestriction(folder: folder) { throw ClientError.rejected(issue) }
        guard let snapshot = review.repository, folder.hasPrefix("/"), snapshot.gitDir.hasPrefix("/"),
              !folder.contains("\0"), !snapshot.gitDir.contains("\0") else { throw ClientError.malformed }
        self.project = project
        self.snapshot = snapshot
        self.staged = review.changes(split: true).filter { $0.scope == .staged }
        self.action = action
        try validate(review)
    }

    func validate(_ review: RepositoryReview) throws {
        guard let current = review.repository, snapshot.matches(current), review.writeRestriction(folder: snapshot.root) == nil else {
            throw Self.stale
        }
        let rows = review.changes(split: true)
        switch action {
        case .toggle(let change):
            guard change.canToggle, let row = rows.first(where: { $0.id == change.id }),
                  change.scope == .staged || change.version == row.version else { throw Self.stale }
        case .commit(let message):
            guard identity?.valid != false else { throw ClientError.rejected("Enter a valid name and email for this commit.") }
            guard Self.validMessage(message) else { throw ClientError.rejected("Enter a commit message of up to 32 KiB.") }
            guard !staged.isEmpty else { throw ClientError.rejected("Stage a file before committing.") }
            guard rows.filter({ $0.scope == .staged }).map(\.id) == staged.map(\.id) else { throw Self.stale }
        }
    }

    static var stale: ClientError {
        .rejected("The file or Git state changed during review. Check the latest changes and try again.")
    }
}

enum GitComparison: Hashable {
    case local, combined, commit(String)

    var historical: Bool { if case .commit = self { true } else { false } }

    func sides(for scope: GitChange.Scope) -> (old: String, new: String)? {
        switch (self, scope) {
        case (.local, .staged): ("HEAD", "Staged")
        case (.local, .unstaged): ("Staged", "On disk")
        case (.combined, .combined): ("HEAD", "On disk")
        case (.commit(let oid), .combined): ("Before " + oid, "At " + oid)
        default: nil
        }
    }
}

struct GitReference {
    let text: String
    let visit: UUID

    init?(file: GitChange, comparison: GitComparison, line: GitPatch.Row, visit: UUID) {
        guard file.isProjectPath, !file.path.unicodeScalars.contains(where: CharacterSet.controlCharacters.contains),
              let sides = comparison.sides(for: file.scope), let number = line.new ?? line.old else { return nil }
        let side = line.new == nil ? sides.old : sides.new
        self.visit = visit
        text = "\(file.path):\(number) (\(side))"
    }
}
