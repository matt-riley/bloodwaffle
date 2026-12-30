package struct DeliveryItem: Identifiable, Equatable {
    package let id: UInt64
    package let action, title, preview: String
    package let sent, attention: Bool
    package let warning: String?
    package var label: String { action + " · " + title }
}

extension Entry {
    package var deliveryWarning: String? {
        delivery == "unconfirmed" ? "Check the session before sending again." : nil
    }

    package var deliveryItem: DeliveryItem? {
        guard author != 0, let deliveryTitle, kind == "steer" || kind == "follow_up" else { return nil }
        let action = kind == "steer" ? "Steer" : "Follow-up"
        let text = text.prefix(101)
        let preview = text.prefix(100).split(whereSeparator: \.isWhitespace).joined(separator: " ")
        return DeliveryItem(id: id, action: action, title: deliveryTitle,
                            preview: preview + (text.count > 100 ? "…" : ""),
                            sent: delivery == "sent", attention: delivery == "unsent" || delivery == "unconfirmed",
                            warning: deliveryWarning)
    }
}
