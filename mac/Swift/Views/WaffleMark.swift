import SwiftUI

struct WaffleMark: View {
    enum Size {
        case author, identity
    }

    let size: Size

    var body: some View {
        let side: CGFloat = size == .author ? 20 : 24
        let margin: CGFloat = size == .author ? 0 : 1
        let gap: CGFloat = size == .author ? 2 : 3
        let ink = Color(.sRGB, red: 39 / 255, green: 26 / 255, blue: 33 / 255)
        let gold = Color(.sRGB, red: 246 / 255, green: 185 / 255, blue: 70 / 255)
        Canvas { context, _ in
            let bounds = CGRect(x: 0, y: 0, width: side, height: side)
            let outside = bounds.insetBy(dx: margin, dy: margin)
            context.fill(Path(roundedRect: outside, cornerRadius: 3), with: .color(ink))
            context.fill(Path(roundedRect: outside.insetBy(dx: 1, dy: 1), cornerRadius: 2), with: .color(gold))
            for row in 0..<3 {
                for column in 0..<3 {
                    let x = 3 + CGFloat(column) * (4 + gap)
                    let y = 3 + CGFloat(row) * (4 + gap)
                    context.fill(Path(CGRect(x: x, y: y, width: 4, height: 4)), with: .color(ink))
                }
            }
        }
        .frame(width: side, height: side)
        .accessibilityLabel("Bloodwaffle")
    }
}
