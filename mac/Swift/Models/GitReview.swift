import Foundation

package struct RepositoryReview: Decodable, Sendable {
    package struct Commit: Decodable, Identifiable, Sendable {
        package let oid, subject: String
        package var id: String { oid }
    }

    package struct File: Decodable, Sendable {
        package let path, status: String
        package let version: String?
    }

    package let history: [Commit]
    package let files: [File]
    package var patch: String
    package let truncated: Bool?
    package let historyIncomplete: Bool?
    package let patchTruncated: Bool?
    package let patchCursor: String?
    package let nextOffset: UInt64?
    package let warning: String?
    package let repository: GitSnapshot?
    package let statusComplete: Bool?

    package var clean: Bool {
        statusComplete == true && files.isEmpty && truncated != true && historyIncomplete != true &&
            patchTruncated != true && warning?.isEmpty != false && repository?.partial != true &&
            repository?.operation.isEmpty != false
    }

    // A single XY status can describe two different patches. Conversely a
    // staged deletion and an untracked replacement can share a pathname.
    package func changes(split: Bool) -> [GitChange] {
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

    package func writeRestriction(folder: String) -> String? {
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

package struct GitSnapshot: Decodable, Sendable {
    package let root, gitDir, branch, head, index, operation: String
    package let partial: Bool
    package let identity: String?

    package var destination: String {
        if branch.isEmpty { return "Detached HEAD · \(head.prefix(8))" }
        return head.isEmpty ? "\(branch) · first commit" : branch
    }

    package func matches(_ other: Self) -> Bool {
        root.utf8.elementsEqual(other.root.utf8) && gitDir.utf8.elementsEqual(other.gitDir.utf8) &&
        branch.utf8.elementsEqual(other.branch.utf8) && head == other.head && index == other.index &&
        identity == other.identity && operation == other.operation && partial == other.partial
    }
}

package struct GitChange: Identifiable, Sendable {
    package enum Scope: String, Sendable { case staged, unstaged, conflict, combined }
    package struct ID: Hashable, Sendable {
        package let scope: Scope
        package let path: Data
        package let code: String
    }
    package let scope: Scope
    package let path, code, version: String
    package var id: ID { ID(scope: scope, path: Data(path.utf8), code: code) }

    package var displayPath: String {
        path.unicodeScalars.contains(where: { CharacterSet.controlCharacters.contains($0) }) ? path.debugDescription : path
    }

    var isProjectPath: Bool {
        guard EditorLocation(path: path, range: NSRange()).isProjectPath, !path.contains("\u{fffd}") else { return false }
        return !path.split(separator: "/").contains { $0.lowercased() == ".git" }
    }

    package var canToggle: Bool {
        isProjectPath && (scope == .staged || (scope == .unstaged && !version.isEmpty))
    }
}

package enum GitApplyResult: Sendable, Equatable {
    case cancelled
    case toggled(GitChange.ID)
    case committed(String)
}

// Only used for this commit, without changing a repository or global config.
package struct GitIdentity: Sendable {
    package var name = ""
    package var email = ""

    package var valid: Bool {
        let forbidden = CharacterSet.controlCharacters.union(CharacterSet(charactersIn: "<>"))
        return [name, email].allSatisfy {
            !$0.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty &&
            $0.utf8.count <= 512 && $0.rangeOfCharacter(from: forbidden) == nil
        } && email.rangeOfCharacter(from: .whitespacesAndNewlines) == nil
    }
    package init(name: String = "", email: String = "") {
        self.name = name
        self.email = email
    }
}

// Freeze the displayed branch, index, file set and commit text together.
// Never reinterpret a click using a subsequent background refresh.
package struct GitRequest: Identifiable, Sendable {
    package enum Action: Sendable {
        case toggle(GitChange)
        case commit(String)
    }
    package let id = UUID()
    package let project: UInt64
    package let snapshot: GitSnapshot
    package let staged: [GitChange]
    package let action: Action
    package var identity: GitIdentity?

    package static func validMessage(_ text: String) -> Bool {
        !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty && !text.contains("\0") && text.utf8.count <= 32768
    }

    package init(project: UInt64, folder: String, review: RepositoryReview, action: Action) throws {
        if let issue = review.writeRestriction(folder: folder) { throw ClientError.rejected(issue) }
        guard let snapshot = review.repository, folder.hasPrefix("/"), snapshot.gitDir.hasPrefix("/"),
              !folder.contains("\0"), !snapshot.gitDir.contains("\0") else { throw ClientError.malformed }
        self.project = project
        self.snapshot = snapshot
        self.staged = review.changes(split: true).filter { $0.scope == .staged }
        self.action = action
        try validate(review)
    }

    package func validate(_ review: RepositoryReview) throws {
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

    package static var stale: ClientError {
        .rejected("The file or Git state changed during review. Check the latest changes and try again.")
    }
}

package enum GitComparison: Hashable {
    case local, combined, commit(String)

    package var historical: Bool { if case .commit = self { true } else { false } }

    package func sides(for scope: GitChange.Scope) -> (old: String, new: String)? {
        switch (self, scope) {
        case (.local, .staged): ("HEAD", "Staged")
        case (.local, .unstaged): ("Staged", "On disk")
        case (.combined, .combined): ("HEAD", "On disk")
        case (.commit(let oid), .combined): ("Before " + oid, "At " + oid)
        default: nil
        }
    }
}

package struct GitReference {
    package let text: String
    package let visit: UUID

    package init?(file: GitChange, comparison: GitComparison, line: GitPatch.Row, visit: UUID) {
        guard file.isProjectPath, !file.path.unicodeScalars.contains(where: CharacterSet.controlCharacters.contains),
              let sides = comparison.sides(for: file.scope), let number = line.new ?? line.old else { return nil }
        let side = line.new == nil ? sides.old : sides.new
        self.visit = visit
        text = "\(file.path):\(number) (\(side))"
    }
}
