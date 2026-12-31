import Foundation

// The server projects hidden parents as zero. Keep that boundary when
// labelling results as well as when following a path through the tree.
package struct SidebarTree {
    package enum Filter { case spaces, working, recent }

    package struct Node: Identifiable {
        package let place: Place
        package let depth: Int
        package let branch: Bool
        package var id: UInt64 { place.id }
    }

    private let places: [UInt64: Place]
    private let children: [UInt64: [Place]]
    private let duplicates: Set<String>

    package init(_ rows: [Place]) {
        let active = rows.filter(\.active)
        places = Dictionary(uniqueKeysWithValues: active.map { ($0.id, $0) })
        children = Dictionary(grouping: active, by: \.parent).mapValues { siblings in
            siblings.sorted { lhs, rhs in
                if lhs.isSpace != rhs.isSpace { return lhs.isSpace }
                if lhs.pinned != rhs.pinned { return lhs.pinned }
                // Updated timestamps change as work streams in.
                return lhs.id < rhs.id
            }
        }
        duplicates = Set(Dictionary(grouping: active, by: \.name).compactMap { name, items in
            items.count > 1 ? name : nil
        })
    }

    package func ancestors(of id: UInt64) -> Set<UInt64> {
        var seen = Set<UInt64>()
        var parent = places[id]?.parent ?? 0
        while let item = places[parent], seen.insert(item.id).inserted {
            parent = item.parent
        }
        return seen
    }

    package func subtitle(for place: Place, flat: Bool) -> String? {
        let duplicate = duplicates.contains(place.name)
        let direct = place.parent == 0 && place.id != 1
        guard flat || duplicate || direct else { return nil }
        var components: [String] = []
        var item = place
        while let parent = places[item.parent], components.count < places.count {
            components.append(parent.name)
            item = parent
        }
        if item.id != 1 && item.parent == 0 { components.append("Direct access") }
        if duplicate { components.insert("#\(place.id)", at: 0) }
        return components.isEmpty ? nil : components.reversed().joined(separator: " › ")
    }

    package func label(for place: Place) -> String {
        guard let subtitle = subtitle(for: place, flat: true) else { return place.name }
        return "\(place.name) · \(subtitle)"
    }

    package func visible(folded: Set<UInt64>, query: String = "", filter: Filter = .spaces,
                 recent: [UInt64] = []) -> [Node] {
        let flat = filter != .spaces || !query.isEmpty
        var result: [Node] = []
        var stack = (children[0] ?? []).reversed().map { ($0, 0) }
        while let (place, depth) = stack.popLast() {
            let branch = children[place.id] != nil
            let matches = query.isEmpty || place.name.localizedCaseInsensitiveContains(query)
            if matches && (filter != .working || place.kind == "session" && place.running) {
                result.append(Node(place: place, depth: flat ? 0 : depth, branch: branch && !flat))
            }
            if flat || !folded.contains(place.id) {
                stack.append(contentsOf: (children[place.id] ?? []).reversed().map { ($0, depth + 1) })
            }
        }
        guard filter == .recent else { return result }
        let byID = Dictionary(uniqueKeysWithValues: result.map { ($0.id, $0) })
        return recent.compactMap { byID[$0] }
    }
}

// Only the oldest request ID and a tool-wait flag are published outside
// the selected session. Review each route against fresh session evidence.
package struct ReviewRoute: Identifiable {
    package struct ID: Hashable {
        package let session: UInt64
        package let event: UInt64?
    }

    package let place: Place
    package let event: UInt64?
    package let decision: String?
    package var id: ID { ID(session: place.id, event: event) }
    package var count: UInt64 { event == nil ? 1 : place.pending }

    package func matches(_ state: Snapshot) -> Bool {
        guard state.selected == place.id, state.canReview else { return false }
        if let event {
            return state.events.contains { $0.id == event && $0.kind == "request" }
        }
        guard let current = state.pendingDecision, (state.live.approvalSeconds ?? 0) > 0 else { return false }
        return decision == nil || decision == current.id
    }
}

extension Snapshot {
    package var reviewRoutes: [ReviewRoute] {
        awaitingReview.sorted { $0.id < $1.id }.flatMap { place -> [ReviewRoute] in
            var routes: [ReviewRoute] = []
            if place.needsToolReview && (place.id != selected || (live.approvalSeconds ?? 0) > 0) {
                let decision = place.id == selected ? pendingDecision?.id : nil
                routes.append(ReviewRoute(place: place, event: nil, decision: decision))
            }
            if place.pending > 0, let event = place.pendingEvent, event > 0 {
                routes.append(ReviewRoute(place: place, event: event, decision: nil))
            }
            return routes
        }
    }

    package var needsYouCount: UInt64 { reviewRoutes.reduce(0) { $0 + $1.count } }
}
