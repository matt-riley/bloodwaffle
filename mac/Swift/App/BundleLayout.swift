import AppKit
import SwiftUI
import WaffleCore

// Permit a pixel of rounding but reject a clipped edge, even if the
// centre is still hittable. Use the same rule for the negative fixture.
private func fits(_ frame: CGRect, inside area: CGRect) -> Bool {
    !frame.isEmpty && area.insetBy(dx: -0.5, dy: -0.5).contains(frame)
}

private struct Bounds: Encodable {
    let name: String
    let x, y, width, height: CGFloat

    init(_ name: String, _ rect: CGRect) {
        self.name = name
        x = rect.minX
        y = rect.minY
        width = rect.width
        height = rect.height
    }
}

private struct Frame: Encodable {
    let file: String
    let appearance: String
    let requestedAppearance: String?
    let scale: CGFloat
    let width: CGFloat
    let height: CGFloat
    let key: Bool
    let textSize: Int
    let ax: String
    let bounds: [Bounds]
}

@MainActor
private final class LayoutCapture {
    let directory: URL?
    var frames: [Frame] = []

    init(root: URL) throws {
        if ProcessInfo.processInfo.environment["BLOODWAFFLE_SMOKE_CAPTURE"] == "1" {
            let folder = root.appendingPathComponent("captures")
            try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: false)
            directory = folder
        } else { directory = nil }
    }

    func save(_ name: String, window: NSWindow, textSize: Int, bounds: [Bounds]) async throws {
        guard let directory else { return }
        FileHandle.standardOutput.write(Data(("inspect " + name + "\n").utf8))
        let status = await Task.detached { readLine() }.value
        guard status == "checked" || status == "unavailable" else {
            throw ClientError.rejected("AX inspection failed: " + name)
        }
        guard let view = window.contentView?.superview,
              let bitmap = view.bitmapImageRepForCachingDisplay(in: view.bounds)
        else { throw ClientError.rejected("Window capture unavailable") }
        view.cacheDisplay(in: view.bounds, to: bitmap)
        guard let bytes = bitmap.representation(using: .png, properties: [:]) else { throw ClientError.malformed }
        let file = name + ".png"
        try bytes.write(to: directory.appendingPathComponent(file))
        frames.append(Frame(file: file, appearance: window.effectiveAppearance.name.rawValue,
                            requestedAppearance: window.appearance?.name.rawValue,
                            scale: CGFloat(bitmap.pixelsWide) / view.bounds.width, width: window.frame.width,
                            height: window.frame.height, key: window.isKeyWindow, textSize: textSize,
                            ax: status ?? "unavailable", bounds: bounds))
    }

    func finish() throws {
        guard let directory else { return }
        try JSONEncoder().encode(frames).write(to: directory.appendingPathComponent("frames.json"))
    }
}

extension BundleInteraction {
    static var layoutHighlight: Color? {
        guard enabled, ProcessInfo.processInfo.environment["BLOODWAFFLE_SMOKE_INTERACTION"] == "layout" else {
            return nil
        }
        return Color(red: 0.98, green: 0.95, blue: 0.74)
    }

    func verifyLayout(root: URL) async throws {
        let area = CGRect(x: 0, y: 0, width: 120, height: 24)
        guard fits(area, inside: area), !fits(area.offsetBy(dx: 2, dy: 0), inside: area) else {
            throw ClientError.rejected("The clipping control did not distinguish a reachable button from a clipped one.")
        }
        FileHandle.standardOutput.write(Data("Clipped control rejected\n".utf8))
        let capture = try LayoutCapture(root: root)
        guard let state = store.detail,
              let empty = state.rows.first(where: { $0.kind == "session" && $0.id != state.selected }) else {
            throw ClientError.rejected("Missing empty session")
        }
        let draft = "Review the examples."
        store.draft?.text = draft
        store.openConnection?(WorkspaceConnection(api: store.api, destination: empty.id))
        guard let other = store.accountWindows?().first(where: { $0 !== store }), let sibling = other.window else {
            throw ClientError.rejected("Missing second window")
        }
        defer { sibling.orderOut(nil) }
        for owner in [window, sibling] {
            owner.alphaValue = 0
            owner.ignoresMouseEvents = true
            owner.orderBack(nil)
        }
        try await wait("Empty session did not load") { other.detail?.selected == empty.id }
        other.draft?.text = "Second draft"
        try await wait("Missing two prompts") {
            control(PromptText.self, in: window.contentView)?.string == draft &&
                control(PromptText.self, in: sibling.contentView)?.string == "Second draft"
        }
        guard let prompt = control(PromptText.self, in: window.contentView),
              let second = control(PromptText.self, in: sibling.contentView),
              window.makeFirstResponder(prompt), sibling.makeFirstResponder(second) else { throw ClientError.malformed }
        let selection = NSRange(location: 7, length: 3)
        prompt.setSelectedRange(selection)
        second.setSelectedRange(NSRange(location: 1, length: 2))
        let sizes = [(810, 520), (876, 600), (1190, 780), (1440, 900)]
        let appearances: [(String, NSAppearance.Name)] = [("light", .aqua), ("dark", .darkAqua)]
        let owners = [self, BundleInteraction(window: sibling, store: other)]
        for (color, appearance) in appearances {
            for (width, height) in sizes {
                for (i, owner) in owners.enumerated() {
                    let target = owner.window
                    target.appearance = NSAppearance(named: appearance)
                    let size = NSSize(width: width, height: height)
                    target.setFrame(NSRect(origin: target.frame.origin, size: size), display: true)
                    if target.frame.size != size {
                        FileHandle.standardOutput.write(Data(("Frame unavailable \(width)x\(height)\n").utf8))
                    }
                    target.makeKey()
                    let field = i == 0 ? prompt : second
                    guard target.makeFirstResponder(field) else { throw ClientError.malformed }
                    let scene = (i == 0 ? "mixed" : "empty") + "-\(width)-" + color
                    try await owner.workspace(scene, field: field, capture: capture, populated: i == 0)
                }
                if width == 810 || width == 1190 {
                    try await verifySearchLayout(capture: capture, scene: "search-\(width)-" + color)
                }
                try await wait("The two windows lost their own draft, responder or insertion point: " +
                    "first \(window.firstResponder === prompt) \(prompt.selectedRange()), " +
                    "second \(sibling.firstResponder === second) \(second.selectedRange())") {
                    window.firstResponder === prompt && sibling.firstResponder === second &&
                    prompt.string == draft && second.string == "Second draft" &&
                    prompt.selectedRange() == selection && second.selectedRange() == NSRange(location: 1, length: 2)
                }
            }
        }
        store.conversationTextSize = .extraLarge
        for (color, appearance) in [("light", NSAppearance.Name.accessibilityHighContrastAqua),
                                    ("dark", .accessibilityHighContrastDarkAqua)] {
            window.appearance = NSAppearance(named: appearance)
            for (width, height) in [(810, 520), (1190, 780)] {
                window.setFrame(NSRect(origin: window.frame.origin, size: NSSize(width: width, height: height)), display: true)
                try await wait("Enlarged prompt missing") { prompt.font?.pointSize == 20 }
                try await workspace("mixed-\(width)-" + color + "-contrast", field: prompt, capture: capture, populated: true)
                try await verifySearchLayout(capture: capture, scene: "search-\(width)-" + color + "-contrast")
            }
        }
        try await verifySettingsLayout(capture: capture, appearances: appearances)
        try await wait("Settings stole the workspace responder") {
            window.firstResponder === prompt && sibling.firstResponder === second &&
                prompt.selectedRange() == selection && second.selectedRange() == NSRange(location: 1, length: 2)
        }
        try capture.finish()
        let report = capture.frames.isEmpty || capture.frames.contains(where: { $0.ax == "unavailable" })
            ? "Accessibility hierarchy unavailable" : "Accessibility hierarchy checked"
        FileHandle.standardOutput.write(Data((report + "\n").utf8))

    }

    // The marker uses the same foreground as the result text. Sample its
    // centre and the blank trailing part of that row in backing pixels.
    private func verifyContrast(in sheet: NSWindow, marker: CGRect, scene: String) throws {
        guard let view = sheet.contentView,
              let bitmap = view.bitmapImageRepForCachingDisplay(in: view.bounds)
        else { throw ClientError.rejected("Search bitmap unavailable: " + scene) }
        view.cacheDisplay(in: view.bounds, to: bitmap)
        let scale = CGFloat(bitmap.pixelsWide) / view.bounds.width
        let y = Int((view.bounds.height - marker.midY) * scale)
        func luminance(_ x: CGFloat) throws -> CGFloat {
            guard let color = bitmap.colorAt(x: Int(x * scale), y: y)?.usingColorSpace(.sRGB) else {
                throw ClientError.rejected("Search colour unavailable: " + scene)
            }
            func linear(_ channel: CGFloat) -> CGFloat {
                channel <= 0.04045 ? channel / 12.92 : pow((channel + 0.055) / 1.055, 2.4)
            }
            return 0.2126 * linear(color.redComponent) + 0.7152 * linear(color.greenComponent) +
                0.0722 * linear(color.blueComponent) + 0.05
        }
        let text = try luminance(marker.midX)
        let background = try luminance(view.bounds.midX)
        let ratio = max(text, background) / min(text, background)
        guard ratio >= 4.5 else {
            throw ClientError.rejected("Selected search contrast \(ratio):1 below 4.5:1: " + scene)
        }
        FileHandle.standardOutput.write(Data(("Search contrast " + scene + " \(ratio)\n").utf8))
    }

    private func verifySearchLayout(capture: LayoutCapture, scene: String) async throws {
        WorkspaceCommand.search.perform(in: store)
        try await wait("Search did not focus the field") {
            control(NSSearchField.self, in: window.attachedSheet?.contentView)?.currentEditor() != nil
        }
        guard let sheet = window.attachedSheet, let field = control(NSSearchField.self, in: sheet.contentView),
              let editor = field.currentEditor() as? NSTextView, field.accessibilityLabel()?.contains("Search") == true
        else { throw ClientError.rejected("Search has no accessible input") }
        sheet.appearance = window.appearance
        editor.insertText("First draft", replacementRange: NSRange(location: 0, length: 0))
        try await wait("Selected result or search focus missing") {
            sheet.contentView?.layoutSubtreeIfNeeded()
            return find("searchSelection", in: sheet.contentView) != nil && sheet.firstResponder === editor
        }
        try await Task.sleep(for: .milliseconds(130))
        guard let mark = find("searchSelection", in: sheet.contentView), mark.bounds.width == 2,
              fits(mark.bounds, inside: mark.visibleRect), fits(field.bounds, inside: field.visibleRect)
        else { throw ClientError.rejected("Search result or input clipped: " + scene) }
        let indicator = mark.convert(mark.bounds, to: nil), input = field.convert(field.bounds, to: nil)
        guard fits(indicator, inside: sheet.contentLayoutRect), !indicator.intersects(input) else {
            throw ClientError.rejected("Search result obscured: " + scene)
        }
        try verifyContrast(in: sheet, marker: indicator, scene: scene)
        try await capture.save(scene, window: sheet, textSize: store.conversationTextSize.rawValue,
                               bounds: [Bounds("search", input), Bounds("selection", indicator)])
        editor.doCommand(by: #selector(NSResponder.cancelOperation(_:)))
        try await wait("Escape left the search sheet open") { window.attachedSheet == nil && !store.showSearch }
    }

    private func workspace(_ scene: String, field: PromptText, capture: LayoutCapture, populated: Bool) async throws {
        guard let title = store.detail?.current?.name, let scroll = field.enclosingScrollView else {
            throw ClientError.rejected("Missing title or prompt")
        }
        try await wait("Workspace did not settle: " + scene) {
            window.title.contains(title) && window.firstResponder === field &&
                find("conversation", in: window.contentView) != nil &&
                (!populated || find("reviewRequest", in: window.contentView) != nil)
        }
        try await Task.sleep(for: .milliseconds(120))
        let items = window.toolbar?.visibleItems ?? []
        guard let location = items.first(where: { $0.itemIdentifier.rawValue == "Workspace.location" }),
              let label = find("sessionTitle", in: location.view),
              label.visibleRect.width >= 60, fits(label.bounds, inside: label.visibleRect),
              items.contains(where: { $0.tag == WorkspaceCommand.details.rawValue && $0.isEnabled }),
              items.contains(where: { $0.tag == WorkspaceCommand.changes.rawValue && $0.isEnabled }),
              let name = field.accessibilityLabel(), name.hasSuffix(" message")
        else { throw ClientError.rejected("Title, Details, Changes or prompt label missing: " + scene) }
        let composer = scroll.convert(scroll.bounds, to: nil)
        guard fits(composer, inside: window.contentLayoutRect), fits(scroll.bounds, inside: scroll.visibleRect)
        else { throw ClientError.rejected("Prompt clipped: " + scene) }
        var bounds = [Bounds("title", label.convert(label.bounds, to: nil)), Bounds("prompt", composer)]
        if populated {
            guard let review = find("reviewRequest", in: window.contentView),
                  fits(review.bounds, inside: review.visibleRect) else {
                throw ClientError.rejected("Review request clipped: " + scene)
            }
            let frame = review.convert(review.bounds, to: nil)
            guard fits(frame, inside: window.contentLayoutRect), !frame.intersects(composer) else {
                throw ClientError.rejected("Review and prompt overlap: " + scene)
            }
            bounds.append(Bounds("review", frame))
            guard let reply = store.detail?.events.first(where: { $0.kind == "assistant" }),
                  let entry = find("event-\(reply.id)", in: window.contentView, visible: false) else {
                throw ClientError.rejected("Missing mixed transcript: " + scene)
            }
            var last: CGRect?
            for (index, label) in ["quote", "task-one", "task-two", "prose", "table", "code"].enumerated() {
                guard let block = find("markdown-\(index)", in: window.contentView, visible: false) else {
                    throw ClientError.rejected("Missing Markdown block: " + label)
                }
                let rect = block.convert(block.bounds, to: entry)
                guard !rect.isEmpty, fits(rect, inside: entry.bounds),
                      last.map({ !$0.intersects(rect) }) ?? true else {
                    throw ClientError.rejected("Markdown collision: " + scene + " " + label + " \(rect) \(entry.bounds)")
                }
                last = rect
                bounds.append(Bounds(label, block.convert(block.bounds, to: nil)))
            }
        }

        try await capture.save(scene, window: window, textSize: store.conversationTextSize.rawValue, bounds: bounds)
    }

    private func verifySettingsLayout(capture: LayoutCapture, appearances: [(String, NSAppearance.Name)]) async throws {
        store.openSettings(.providers)
        guard let navigation = store.settings, let settings = navigation.window, settings !== window else {
            throw ClientError.rejected("Settings did not open for the populated owner")
        }
        defer { settings.close() }
        let pages: [SettingsPage] = [.account, .people, .providers, .defaults, .tools, .recovery]
        for (color, appearance) in appearances {
            settings.appearance = NSAppearance(named: appearance)
            for size in [NSSize(width: 520, height: 400), NSSize(width: 760, height: 560)] {
                settings.setContentSize(size)
                for page in pages {
                    let scene = "settings-\(Int(size.width))-\(color)-" + page.rawValue.lowercased()
                        .replacingOccurrences(of: " ", with: "-")
                    // People and groups can still be loading when its header appears.
                    // Settings ignores section changes while navigation is disabled.
                    try await wait("Settings navigation blocked before " + scene) {
                        !navigation.blocked && !store.busy && !store.reviewingClose
                    }
                    navigation.select(page, scope: 1)
                    try await wait("Settings unavailable: " + scene) {
                        settings.contentView?.layoutSubtreeIfNeeded()
                        return navigation.page == page && !store.busy &&
                            find("settings-" + page.rawValue, in: settings.contentView) != nil &&
                            find("settingsDone", in: settings.contentView) != nil
                    }
                    try await Task.sleep(for: .milliseconds(90))
                    guard let header = find("settings-" + page.rawValue, in: settings.contentView),
                          let done = find("settingsDone", in: settings.contentView),
                          let content = settings.contentView, content.bounds.size == size,
                          fits(header.bounds, inside: header.visibleRect), fits(done.bounds, inside: done.visibleRect)
                    else { throw ClientError.rejected("Clipped Settings title or Done: " + scene) }
                    let a = header.convert(header.bounds, to: nil), b = done.convert(done.bounds, to: nil)
                    guard !a.intersects(b), fits(a, inside: settings.contentLayoutRect), fits(b, inside: settings.contentLayoutRect)
                    else { throw ClientError.rejected("Settings controls overlapped: " + scene) }
                    try await capture.save(scene, window: settings, textSize: 14,
                                     bounds: [Bounds("header", a), Bounds("done", b)])
                }
            }
        }
    }
}
