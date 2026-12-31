import SwiftUI
import WaffleCore

extension NativeIntegration {
    static func verifyReadingStyle() {
        func height(_ view: some View, at size: ConversationTextSize) -> CGFloat {
            NSHostingView(rootView: view.environment(\.conversationTextSize, size)).fittingSize.height
        }
        for sample in [AnyView(Text("Example").readingProse()), AnyView(Text("let i = 1").readingCode())] {
            let normal = height(sample, at: .standard)
            let large = height(sample, at: .large)
            let extraLarge = height(sample, at: .extraLarge)
            precondition(normal > 0 && normal < large && large < extraLarge)
        }

        func luminance(_ color: Color) -> CGFloat {
            let rgb = NSColor(color).usingColorSpace(.sRGB)!
            precondition(rgb.alphaComponent == 1)
            func linear(_ value: CGFloat) -> CGFloat {
                value <= 0.04045 ? value / 12.92 : pow((value + 0.055) / 1.055, 2.4)
            }
            return 0.2126 * linear(rgb.redComponent) + 0.7152 * linear(rgb.greenComponent)
                + 0.0722 * linear(rgb.blueComponent)
        }

        func check(_ front: Color, on back: Color, minimum: CGFloat = 4.5) {
            let a = luminance(front) + 0.05, b = luminance(back) + 0.05
            precondition(max(a, b) / min(a, b) >= minimum)
        }

        for name in [NSAppearance.Name.aqua, .darkAqua, .accessibilityHighContrastAqua, .accessibilityHighContrastDarkAqua] {
            NSAppearance(named: name)!.performAsCurrentDrawingAppearance {
                let dark = name == .darkAqua || name == .accessibilityHighContrastDarkAqua
                precondition((luminance(Reading.canvas) < 0.5) == dark)
                for background in [Reading.canvas, Reading.surface, Reading.subtle] {
                    for foreground in [Reading.text, Reading.secondary, Reading.muted, Reading.link,
                                       Reading.running, Reading.attention, Reading.pass, Reading.danger, Reading.syntaxName] {
                        check(foreground, on: background)
                    }
                    check(Reading.control, on: background, minimum: 3)
                }
                check(Reading.onBrand, on: Reading.brand)
                check(Reading.attention, on: Reading.attentionBg)
                check(Reading.text, on: Reading.addBg)
                check(Reading.text, on: Reading.removeBg)
            }
        }
    }
}
