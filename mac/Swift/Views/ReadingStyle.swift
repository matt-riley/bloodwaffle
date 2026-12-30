import SwiftUI

enum Reading {
    static let canvas = adaptive(0xFCF9F5, 0x1B161B)
    static let surface = adaptive(0xFFFFFF, 0x251F25)
    static let subtle = adaptive(0xF4EEE9, 0x2E262C)
    static let text = adaptive(0x271A21, 0xF8F0EC, contrast: .labelColor)
    static let secondary = adaptive(0x66545D, 0xC9B8BF, contrast: .labelColor)
    static let muted = adaptive(0x725E65, 0xB9A7B0, contrast: .labelColor)
    static let line = adaptive(0xE4D9D3, 0x453841, contrast: .labelColor)
    static let control = adaptive(0x89747A, 0x97838D, contrast: .labelColor)
    static let brand = adaptive(0xB9331B, 0xFF8265)
    static let onBrand = adaptive(0xFFFFFF, 0x30150F)
    static let running = adaptive(0x3B509E, 0xAFBAFF, contrast: .labelColor)
    static let attention = adaptive(0x844900, 0xFFCA71, contrast: .labelColor)
    static let attentionBg = adaptive(0xFFF1D7, 0x392A18)
    static let pass = adaptive(0x19603E, 0x8BDDAD, contrast: .labelColor)
    static let addBg = adaptive(0xE5F5EA, 0x193327)
    static let danger = adaptive(0x9D203B, 0xFF9BA8, contrast: .labelColor)
    static let removeBg = adaptive(0xFDE8EB, 0x41212D)
    static let link = adaptive(0x235890, 0xA9CEFF, contrast: .labelColor)

    private static func adaptive(_ light: Int, _ dark: Int, contrast: NSColor? = nil) -> Color {
        Color(nsColor: NSColor(name: nil) { appearance in
            let match = appearance.bestMatch(from: [
                .aqua, .darkAqua, .accessibilityHighContrastAqua, .accessibilityHighContrastDarkAqua
            ])
            let highContrast = match == .accessibilityHighContrastAqua || match == .accessibilityHighContrastDarkAqua
            if highContrast, let contrast { return contrast }
            let value = match == .darkAqua || match == .accessibilityHighContrastDarkAqua ? dark : light
            return NSColor(srgbRed: CGFloat(value >> 16) / 255,
                           green: CGFloat(value >> 8 & 255) / 255,
                           blue: CGFloat(value & 255) / 255, alpha: 1)
        })
    }

    static let label = Font.body.weight(.semibold)
    static let metadata = Font.callout.monospacedDigit()
}

private struct ReadingText: ViewModifier {
    @ScaledMetric(relativeTo: .body) private var proseSize: CGFloat = 14
    @ScaledMetric(relativeTo: .body) private var proseSpacing: CGFloat = 5
    @ScaledMetric(relativeTo: .callout) private var codeSize: CGFloat = 13
    @ScaledMetric(relativeTo: .callout) private var codeSpacing: CGFloat = 3
    let code: Bool

    func body(content: Content) -> some View {
        content
            .font(code ? .system(size: codeSize, design: .monospaced) : .system(size: proseSize))
            .lineSpacing(code ? codeSpacing : proseSpacing)
    }
}

private struct ReadingColumn: ViewModifier {
    @ScaledMetric(relativeTo: .body) private var size: CGFloat = 14
    let inset: CGFloat

    func body(content: Content) -> some View {
        let font = NSFont.systemFont(ofSize: size)
        let digit = ("0" as NSString).size(withAttributes: [.font: font]).width
        content
            .frame(maxWidth: min(720, digit * 72) + inset * 2, alignment: .leading)
            .frame(maxWidth: .infinity)
            .padding(.horizontal, 24 - inset)
    }
}

extension View {
    func readingColumn(inset: CGFloat = 0) -> some View {
        modifier(ReadingColumn(inset: inset))
    }

    func readingProse() -> some View {
        modifier(ReadingText(code: false))
    }

    func readingCode() -> some View {
        modifier(ReadingText(code: true))
    }
}
