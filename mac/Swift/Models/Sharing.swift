import Foundation

package enum WorkspaceRole: UInt64, CaseIterable {
    case none, viewer, participant, editor, admin
    package var title: String {
        switch self {
        case .none: "None"
        case .viewer: "Viewer"
        case .participant: "Participant"
        case .editor: "Editor"
        case .admin: "Admin"
        }
    }
    package var explanation: String {
        switch self {
        case .none: "Block ordinary inherited access here. Ancestor Admins retain access."
        case .viewer: "Read this item and its shared children."
        case .participant: "Also chat, request agent work and edit shared content."
        case .editor: "Also create, rename and archive items."
        case .admin: "Also share this item and manage access, including private descendants."
        }
    }
    package static func sourceLabel(_ source: String?) -> String {
        switch source {
        case "owner": "Workspace owner"
        case "direct": "Direct grant here"
        case "group": "Group grant here"
        case "ancestor": "Grant on a parent"
        case "ancestor-group": "Group grant on a parent"
        default: "Source unavailable"
        }
    }

    package static func label(_ value: UInt64) -> String {
        WorkspaceRole(rawValue: value)?.title ?? "Unknown"
    }
}

package struct AccessPanel: Decodable, Sendable {
    package struct Principal: Decodable, Identifiable, Sendable {
        package let id, role, assigned: UInt64
        package let name: String
        package let direct, work, blocked, isGroup: Bool
        package let members: [UInt64]
        package let accessSource: String?

        package var sourceLabel: String { WorkspaceRole.sourceLabel(accessSource) }
        package var assignedRole: String { direct ? WorkspaceRole.label(assigned) : "Inherit" }
        package var effectiveRole: String {
            if id == 1 { return "Owner" }
            return blocked ? "Blocked" : WorkspaceRole.label(role)
        }
        package func canEdit(by who: UInt64) -> Bool { id != 1 && id != who }
    }
    package struct Invitation: Decodable, Identifiable, Sendable {
        package let id, role, expires: UInt64
        package var expiry: Date { Date(timeIntervalSince1970: Double(expires) / 1000) }
        package func status(at now: Date) -> String { now < expiry ? "Pending" : "Expired" }
    }

    package let stamp: String
    package let isolated: Bool
    package let rows: [Principal]
    package let invites: [Invitation]
    package var people: [Principal] { rows.filter { !$0.isGroup } }
    package var groups: [Principal] { rows.filter(\.isGroup) }
    package func entry(_ id: UInt64) -> Principal? { rows.first { $0.id == id } }
}

package struct AccountDevice: Decodable, Identifiable, Equatable, Sendable {
    package let id, created, expires: UInt64
    package let current, pending: Bool
    package let name: String
}

package struct WorkspaceConnection: Sendable {
    package let api: WorkspaceAPI
    package let destination: UInt64?
    package init(api: WorkspaceAPI, destination: UInt64?) {
        self.api = api
        self.destination = destination
    }
}
