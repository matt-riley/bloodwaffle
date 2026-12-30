import SwiftUI

struct ActivityMarks: View {
    let labels: [Activity]
    var sidebar = false

    var body: some View {
        ViewThatFits(in: .horizontal) {
            marks(showText: true).fixedSize(horizontal: true, vertical: false)
            marks(showText: false)
        }
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(labels.map(\.rawValue).joined(separator: ", "))
        .help(labels.map(\.rawValue).joined(separator: ", "))
    }

    private func marks(showText: Bool) -> some View {
        HStack(spacing: 8) {
            ForEach(labels, id: \.self) { label in
                HStack(spacing: 4) {
                    Canvas { context, _ in
                        for (index, cell) in label.cells.enumerated() where cell != "." {
                            let rect = CGRect(x: 1 + index % 3 * 5, y: 1 + index / 3 * 5, width: 4, height: 4)
                            var path = Path(rect)
                            if cell == "o" { path.addRect(rect.insetBy(dx: 1, dy: 1)) }
                            context.fill(path, with: .foreground, style: FillStyle(eoFill: true))
                        }
                    }
                    .frame(width: 16, height: 16)
                    .accessibilityHidden(true)
                    if showText || label == .unknown { Text(label.rawValue) }
                }
                .foregroundStyle(sidebar ? Color.primary : label == .waiting ? Reading.attention : Reading.secondary)
            }
        }
        .font(.caption)
    }
}
