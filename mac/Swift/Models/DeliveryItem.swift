struct DeliveryItem: Identifiable, Equatable {
    let id: UInt64
    let action, title, preview: String
    let sent, attention: Bool
    let warning: String?
    var label: String { action + " · " + title }
}

extension Entry {
    var deliveryWarning: String? {
        delivery == "unconfirmed" ? "Check the session before sending again." : nil
    }

    var deliveryItem: DeliveryItem? {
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
