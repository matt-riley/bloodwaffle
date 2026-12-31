import Foundation

// Only explicit choices are restored. Width pressure changes the placement,
// never the user's preferences or the contents of a work surface.
package struct WorkspaceGeometry: Codable, Equatable {
    package static let minimumWindow = NSSize(width: 810, height: 520)

    // Choose the display containing most of the old frame. A disconnected
    // display leaves no overlap, so use the primary screen's visible area.
    package static func restoredFrame(_ saved: NSRect, screens: [NSRect]) -> NSRect? {
        guard saved.size.width > 0, saved.size.height > 0,
              [saved.minX, saved.minY, saved.maxX, saved.maxY].allSatisfy({ abs($0) < 1_000_000 })
        else { return nil }
        func overlap(_ screen: NSRect) -> CGFloat {
            let part = saved.intersection(screen)
            return part.isNull ? 0 : part.width * part.height
        }
        guard let screen = screens.filter({ !$0.isEmpty }).max(by: { overlap($0) < overlap($1) }) else { return nil }
        let width = max(minimumWindow.width, min(saved.width, screen.width))
        let height = max(minimumWindow.height, min(saved.height, screen.height))
        // On a display smaller than the minimum, anchor the traffic lights.
        let x = max(screen.minX, min(saved.minX, screen.maxX - width))
        let y = min(screen.maxY - height, max(saved.minY, screen.minY))
        return NSRect(x: x, y: y, width: width, height: height)
    }

    package static let sidebarRange: ClosedRange<CGFloat> = 208...300
    package static let detailsRange: ClosedRange<CGFloat> = 240...320
    package static let minimumConversation: CGFloat = 420
    package static let minimumEditor: CGFloat = 420
    package static let minimumSplit = minimumEditor * 2 + 1
    package static let minimumReview: CGFloat = 360

    package var sidebarVisible = true
    package var detailsVisible = false
    package var sidebarWidth: CGFloat = 240
    package var detailsWidth: CGFloat = 264

    package var clamped: Self {
        var result = self
        result.sidebarWidth = max(Self.sidebarRange.lowerBound, min(Self.sidebarRange.upperBound, sidebarWidth))
        result.detailsWidth = max(Self.detailsRange.lowerBound, min(Self.detailsRange.upperBound, detailsWidth))
        return result
    }

    package func placement(width: CGFloat, files: Bool, editor: Bool = false, split: Bool = false) -> WorkspacePlacement {
        let options = clamped
        // Every visible divider takes one point. Reserve the conversation
        // first, then the sidebar, then the active review and finally Details.
        let width = max(0, width)
        let minimumConversation = Self.minimumConversation
        let minimumReview = editor ? (split ? Self.minimumSplit : Self.minimumEditor) : Self.minimumReview
        let sidebarRoom = width - minimumConversation - 1
        let sidebar = options.sidebarVisible && sidebarRoom >= Self.sidebarRange.lowerBound
            ? min(options.sidebarWidth, sidebarRoom) : 0
        let available = width - (sidebar > 0 ? sidebar + 1 : 0)
        let minimum = files ? minimumConversation + minimumReview + 1 : minimumConversation
        let detailsRoom = available - minimum - 1
        let details = options.detailsVisible && detailsRoom >= Self.detailsRange.lowerBound
            ? min(options.detailsWidth, detailsRoom) : 0
        let work = available - (details > 0 ? details + 1 : 0)
        let review = files && work >= minimum ? max(minimumReview, min(work * 0.44, work - minimumConversation - 1)) : 0
        let conversation = work - (review > 0 ? review + 1 : 0)
        return WorkspacePlacement(sidebar: sidebar, conversation: conversation, review: review, details: details)
    }
    package init(sidebarVisible: Bool = true, detailsVisible: Bool = false, sidebarWidth: CGFloat = 240, detailsWidth: CGFloat = 264) {
        self.sidebarVisible = sidebarVisible
        self.detailsVisible = detailsVisible
        self.sidebarWidth = sidebarWidth
        self.detailsWidth = detailsWidth
    }
}

package struct WorkspacePlacement: Equatable {
    package let sidebar, conversation, review, details: CGFloat
    package var work: CGFloat { conversation + (review > 0 ? review + 1 : 0) }
}
