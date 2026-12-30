import SwiftUI

package struct WaffleMark: View {
    package enum Size {
        case author, identity
    }

    package let size: Size

    package var body: some View {
        let side: CGFloat = size == .author ? 20 : 24
        let margin: CGFloat = size == .author ? 0 : 1
        let gap: CGFloat = size == .author ? 2 : 3
        let pocket: CGFloat = 4
        let inset = (side - 3 * pocket - 2 * gap) / 2
        let ink = Color(.sRGB, red: 39 / 255, green: 26 / 255, blue: 33 / 255)
        let gold = Color(.sRGB, red: 246 / 255, green: 185 / 255, blue: 70 / 255)
        let bounds = CGRect(x: 0, y: 0, width: side, height: side)
        let outside = bounds.insetBy(dx: margin, dy: margin)
        ZStack {
            Path(roundedRect: outside, cornerRadius: 3).fill(ink)
            Path(roundedRect: outside.insetBy(dx: 1, dy: 1), cornerRadius: 2).fill(gold)
            Path { path in
                for row in 0..<3 {
                    for column in 0..<3 {
                        let x = inset + CGFloat(column) * (pocket + gap)
                        let y = inset + CGFloat(row) * (pocket + gap)
                        path.addRect(CGRect(x: x, y: y, width: pocket, height: pocket))
                    }
                }
            }.fill(ink)
        }
        .frame(width: side, height: side)
        .accessibilityElement(children: .ignore)
        .accessibilityAddTraits(.isImage)
        .accessibilityLabel("Bloodwaffle")
    }
    package init(size: Size) {
        self.size = size
    }
}
