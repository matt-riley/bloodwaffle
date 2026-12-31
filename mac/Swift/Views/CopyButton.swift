import SwiftUI
import WaffleCore

struct CopyFeedback {
    private(set) var deadline: ContinuousClock.Instant?
    var fallback: String?

    mutating func record(_ copied: Bool, text: String, now: ContinuousClock.Instant = .now) {
        deadline = copied ? now.advanced(by: .milliseconds(1500)) : nil
        fallback = copied ? nil : text
    }

    mutating func expire(_ when: ContinuousClock.Instant) {
        if deadline == when { deadline = nil }
    }

    mutating func write(_ text: String, to board: NSPasteboard = .general, privateLink: Bool = false) {
        if privateLink {
            board.prepareForNewContents(with: .currentHostOnly)
            guard board.setData(Data(), forType: .init("org.nspasteboard.ConcealedType")),
                  board.setData(Data(), forType: .init("org.nspasteboard.TransientType")) else {
                record(false, text: text)
                return
            }
        } else {
            board.clearContents()
        }
        record(board.setString(text, forType: .string), text: text)
    }
}

struct CopyNotice: ViewModifier {
    @Binding var feedback: CopyFeedback
    @Environment(\.isEnabled) private var enabled
    var overlay = true

    func body(content: Content) -> some View {
        content
            .overlay(alignment: .topTrailing) {
                if overlay && feedback.deadline != nil {
                    Text("Copied").font(.caption.weight(.medium)).fixedSize()
                        .padding(.horizontal, 6).padding(.vertical, 3)
                        .background(.background, in: RoundedRectangle(cornerRadius: 4))
                        .allowsHitTesting(false).accessibilityHidden(true)
                }
            }
            .popover(isPresented: Binding(get: { feedback.fallback != nil },
                                          set: { if !$0 { feedback.fallback = nil } })) {
                VStack(alignment: .leading, spacing: 12) {
                    Text("Clipboard access failed. Select the text to copy it manually.")
                        .foregroundStyle(Reading.danger)
                    ScrollView {
                        Text(verbatim: feedback.fallback ?? "").textSelection(.enabled)
                            .frame(maxWidth: .infinity, alignment: .leading)
                    }.frame(maxHeight: 180)
                    Button("Done") { feedback.fallback = nil }.keyboardShortcut(.cancelAction)
                }.padding(16).frame(width: 340)
            }
            .task(id: feedback.deadline) {
                guard let deadline = feedback.deadline else { return }
                AccessibilityNotification.Announcement("Copied").post()
                do { try await Task.sleep(until: deadline, clock: .continuous) }
                catch { return }
                feedback.expire(deadline)
            }
            .onChange(of: enabled) { if !enabled { feedback = CopyFeedback() } }
            .onDisappear { feedback = CopyFeedback() }
    }
}

struct CopyButton: View {
    let title, text: String
    var label: String?
    var iconOnly = false
    var privateLink = false
    var allowed: () -> Bool = { true }
    @Environment(\.codePasteboard) private var pasteboard
    @State private var feedback = CopyFeedback()

    var body: some View {
        let copied = feedback.deadline != nil
        Button {
            guard allowed() else { return }
            feedback.write(text, to: NSPasteboard(name: pasteboard), privateLink: privateLink)
        } label: {
            ZStack {
                Label(label ?? title, systemImage: "doc.on.doc").opacity(copied ? 0 : 1)
                if copied {
                    Label("Copied", systemImage: "checkmark").fixtureTarget("copied-" + title)
                } else {
                    Label("Copied", systemImage: "checkmark").hidden()
                }
            }
        }
        .accessibilityLabel(title)
        .modifier(CopyNotice(feedback: $feedback, overlay: iconOnly))
        .onChange(of: text) { feedback = CopyFeedback() }
    }
}
