import SwiftUI

// The web and Mac clients use the same sheet. Each row is an appearance
// and each column is a 32 × 24 scene, in the order drawn by scripts/scenes.mjs.
package struct QuietScene: View {
    package enum Subject: Int { case computer, tray, desk }

    @Environment(\.colorScheme) private var appearance
    // Rasterise at one pixel per unit before scaling. Resizing an SVG-backed
    // NSImage directly can interpolate the source even with .interpolation(.none).
    private static let sheet: CGImage? = {
        guard let url = Bundle.main.url(forResource: "computer", withExtension: "svg"),
              let image = NSImage(contentsOf: url),
              let bitmap = NSBitmapImageRep(bitmapDataPlanes: nil, pixelsWide: 96, pixelsHigh: 48,
                  bitsPerSample: 8, samplesPerPixel: 4, hasAlpha: true, isPlanar: false,
                  colorSpaceName: .deviceRGB, bytesPerRow: 0, bitsPerPixel: 0),
              let context = NSGraphicsContext(bitmapImageRep: bitmap) else { return nil }
        NSGraphicsContext.saveGraphicsState()
        defer { NSGraphicsContext.restoreGraphicsState() }
        NSGraphicsContext.current = context
        context.shouldAntialias = false
        context.imageInterpolation = .none
        image.draw(in: NSRect(x: 0, y: 0, width: 96, height: 48))
        return bitmap.cgImage
    }()
    private let subject: Subject
    private let scale: CGFloat

    package init(_ subject: Subject, small: Bool = false) {
        self.subject = subject
        scale = small ? 2 : 3
    }

    package var body: some View {
        if let sheet = Self.sheet {
            let width = 32 * scale
            let height = 24 * scale
            Image(decorative: sheet, scale: 1)
                .resizable().interpolation(.none)
                .frame(width: width * 3, height: height * 2)
                .offset(x: CGFloat(1 - subject.rawValue) * width, y: appearance == .dark ? -height / 2 : height / 2)
                .frame(width: width, height: height)
                .clipped()
                .accessibilityHidden(true)
                .allowsHitTesting(false)
                .padding(.bottom, 16)
        }
    }
}
