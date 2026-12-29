import Foundation

enum WorkspaceRole: UInt64, CaseIterable {
    case none, viewer, participant, editor, admin
    var title: String {
        switch self {
        case .none: "None"
        case .viewer: "Viewer"
        case .participant: "Participant"
        case .editor: "Editor"
        case .admin: "Admin"
        }
    }
    var explanation: String {
        switch self {
        case .none: "Block ordinary inherited access here. Ancestor Admins retain access."
        case .viewer: "Read this item and its shared children."
        case .participant: "Also chat, request agent work and edit shared content."
        case .editor: "Also create, rename and archive items."
        case .admin: "Also share this item and manage access, including private descendants."
        }
    }
    static func label(_ value: UInt64) -> String {
        WorkspaceRole(rawValue: value)?.title ?? "Unknown"
    }
}

struct AccessPanel: Decodable, Sendable {
    struct Principal: Decodable, Identifiable, Sendable {
        let id, role, assigned: UInt64
        let name: String
        let direct, work, blocked, isGroup: Bool
        let members: [UInt64]

        var assignedRole: String { direct ? WorkspaceRole.label(assigned) : "Inherit" }
        var effectiveRole: String {
            if id == 1 { return "Owner" }
            return blocked ? "Blocked" : WorkspaceRole.label(role)
        }
        func canEdit(by who: UInt64) -> Bool { id != 1 && id != who }
    }
    struct Invitation: Decodable, Identifiable, Sendable {
        let id, role, expires: UInt64
    }

    let stamp: String
    let isolated: Bool
    let rows: [Principal]
    let invites: [Invitation]
    var people: [Principal] { rows.filter { !$0.isGroup } }
    var groups: [Principal] { rows.filter(\.isGroup) }
    func entry(_ id: UInt64) -> Principal? { rows.first { $0.id == id } }
}

struct AccountDevice: Decodable, Identifiable, Equatable, Sendable {
    let id, created, expires: UInt64
    let current, pending: Bool
    let name: String
}

struct WorkspaceConnection: Sendable {
    let api: WorkspaceAPI
    let destination: UInt64?
}
