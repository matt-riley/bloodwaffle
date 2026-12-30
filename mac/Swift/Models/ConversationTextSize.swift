// A window can enlarge its reading surfaces without changing the source
// editor, terminal, or system controls.
package enum ConversationTextSize: Int, CaseIterable {
    case standard = 14
    case large = 17
    case extraLarge = 20

    package var title: String {
        switch self {
        case .standard: "Default"
        case .large: "Large"
        case .extraLarge: "Extra Large"
        }
    }
}
