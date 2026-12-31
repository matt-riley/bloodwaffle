import SwiftUI
import WaffleCore

struct ActivityMarks: View {
    let labels: [Activity]
    var sidebar = false
    var foreground: Color?
    var restored = false
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.accessibilityReduceTransparency) private var reduceTransparency
    @State private var markOpacity = 1.0

    private var canAnimate: Bool { !reduceMotion && !reduceTransparency && !sidebar }

    var body: some View {
        ViewThatFits(in: .horizontal) {
            marks(showText: true).fixedSize(horizontal: true, vertical: false)
            marks(showText: false)
        }
        .accessibilityElement(children: .ignore)
        .accessibilityAddTraits(.isStaticText)
        .accessibilityLabel(labels.map(\.rawValue).joined(separator: ", "))
        .help(labels.map(\.rawValue).joined(separator: ", "))
        .onChange(of: labels) { previous, current in
            guard canAnimate, !restored, previous.first == .working, current.first == .finished else {
                markOpacity = 1
                return
            }
            markOpacity = 0.45
        }
        .task(id: markOpacity) {
            // Start the fade after SwiftUI has installed the finished mark.
            guard markOpacity < 1, !Task.isCancelled else { return }
            withAnimation(.timingCurve(0.2, 0, 0, 1, duration: 0.24)) { markOpacity = 1 }
        }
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
                    .opacity(canAnimate && label == .finished ? markOpacity : 1)
                    .accessibilityHidden(true)
                    if showText || label == .unknown { Text(label.rawValue) }
                }
                .foregroundStyle(foreground ?? (sidebar ? Color.primary : label == .waiting ? Reading.attention : Reading.secondary))
            }
        }
        .font(.caption)
    }
}
