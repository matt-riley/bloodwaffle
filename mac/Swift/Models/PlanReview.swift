import Foundation

package struct PlanReview: Identifiable {
    package let id = UUID()
    package let scope: UUID
    package let server: String
    package let approval: RunApproval
}

extension DocumentHistory {
    package func earlierVersions(than current: UInt64) -> [UInt64] {
        guard versions.last?.version == current else { return [] }
        return versions.reversed().map(\.version).filter { $0 > 0 && $0 < current }
    }
}

package struct PlanComparison: Sendable {
    package let removed, added: String

    package init(earlier: String, current: String) {
        // The editor already compares complete lines by byte and bounds large
        // rewrites. With the base unchanged on disk only the current side differs.
        let changes = ThreeWayMerge(base: earlier, mine: current, disk: earlier).changes
        func signed(_ lines: [String], with sign: String) -> String {
            lines.flatMap { text -> [String] in
                var parts = text.utf8.split(separator: 10, omittingEmptySubsequences: false)
                if text.isEmpty || text.utf8.last == 10 { parts.removeLast() }
                return parts.map { sign + String(decoding: $0, as: UTF8.self) }
            }.joined(separator: "\n")
        }
        removed = signed(changes.map(\.original), with: "− ")
        added = signed(changes.map(\.mine), with: "+ ")
    }
}
