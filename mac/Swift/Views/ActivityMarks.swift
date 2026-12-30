import SwiftUI
import WaffleCore

struct ActivityMarks: View {
    let labels: [Activity]
    var sidebar = false
    var foreground: Color?

    var body: some View {
        ViewThatFits(in: .horizontal) {
            marks(showText: true).fixedSize(horizontal: true, vertical: false)
            marks(showText: false)
        }
        .accessibilityElement(children: .ignore)
        .accessibilityAddTraits(.isStaticText)
        .accessibilityLabel(labels.map(\.rawValue).joined(separator: ", "))
        .help(labels.map(\.rawValue).joined(separator: ", "))
    }

    private func marks(showText: Bool) -> some View {
        HStack(spacing: 8) {
            ForEach(labels, id: \.self) { label in
                HStack(spacing: 4) {
                    Path { path in
                        for (index, cell) in label.cells.enumerated() where cell != "." {
                            let rect = CGRect(x: 1 + index % 3 * 5, y: 1 + index / 3 * 5, width: 4, height: 4)
                            path.addRect(rect)
                            if cell == "o" { path.addRect(rect.insetBy(dx: 1, dy: 1)) }
                        }
                    }
                    .fill(.foreground, style: FillStyle(eoFill: true))
                    .frame(width: 16, height: 16)
                    .accessibilityHidden(true)
                    if showText || label == .unknown { Text(label.rawValue) }
                }
                .foregroundStyle(foreground ?? (sidebar ? Color.primary : label == .waiting ? Reading.attention : Reading.secondary))
            }
        }
        .font(.caption)
    }
}
