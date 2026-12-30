import SwiftUI
import WaffleCore

extension NativeIntegration {
    static func verifyWaffleMark() {
        // Match the flat web marks. An off-centre pocket can merge with the outline at 20 pt.
        for (side, starts) in [(20, [2, 8, 14]), (24, [3, 10, 17])] {
            for scale in [1, 2] {
                let mark = WaffleMark(size: side == 20 ? .author : .identity)
                let renderer = ImageRenderer(content: mark)
                renderer.scale = CGFloat(scale)
                let image = renderer.cgImage!
                precondition(image.width == side * scale && image.height == side * scale)
                let pixels = NSBitmapImageRep(cgImage: image)
                let interior = (starts[0] * scale)..<((side - starts[0]) * scale)
                func inside(_ pixel: Int) -> Bool {
                    starts.contains { ($0..<($0 + 4)).contains(pixel / scale) }
                }
                for x in interior {
                    for y in interior {
                        let color = pixels.colorAt(x: x, y: y)!.usingColorSpace(.sRGB)!
                        let ink = inside(x) && inside(y)
                        precondition(color.alphaComponent == 1)
                        precondition(ink ? color.redComponent < 0.35 : color.redComponent > 0.8,
                                     "Unexpected pocket at (\(x), \(y)) in \(side) pt mark at \(scale)×")
                    }
                }
            }
        }
    }
}
