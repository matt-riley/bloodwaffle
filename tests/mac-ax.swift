import ApplicationServices
import Foundation

// Only inspect the disposable child passed in by mac-smoke. Never write raw
// titles, field contents, device names, network addresses or paths to disk.
struct Element {
    let role: String
    let name: String
    let selected: Bool
    let frame: CGRect
    let children: [Element]

    var descendants: [Element] {
        [self] + children.flatMap(\.descendants)
    }

    init(_ node: AXUIElement, depth: Int = 0) {
        func attribute(_ key: String) -> CFTypeRef? {
            var value: CFTypeRef?
            return AXUIElementCopyAttributeValue(node, key as CFString, &value) == .success ? value : nil
        }
        func read(_ key: String, _ type: AXValueType, _ target: UnsafeMutableRawPointer) {
            guard let value = attribute(key), CFGetTypeID(value) == AXValueGetTypeID() else { return }
            AXValueGetValue(value as! AXValue, type, target)
        }
        role = attribute(kAXRoleAttribute) as? String ?? ""
        name = [kAXTitleAttribute, kAXDescriptionAttribute, kAXValueAttribute]
            .compactMap { attribute($0) as? String }.joined(separator: " ")
        selected = attribute(kAXSelectedAttribute) as? Bool == true
        var position = CGPoint.zero
        var size = CGSize.zero
        read(kAXPositionAttribute, .cgPoint, &position)
        read(kAXSizeAttribute, .cgSize, &size)
        frame = CGRect(origin: position, size: size)
        let nodes = attribute(kAXChildrenAttribute) as? [AXUIElement] ?? []
        children = depth < 30 ? nodes.map { Element($0, depth: depth + 1) } : []
    }
}

guard CommandLine.arguments.count == 2, let pid = pid_t(CommandLine.arguments[1]), pid > 0 else { exit(1) }
let app = AXUIElementCreateApplication(pid)
AXUIElementSetMessagingTimeout(app, 1)
func inspect(_ scene: String, _ windows: [Element]) -> Bool {
    let title: String
    if scene.hasPrefix("settings-") { title = "Settings" }
    else if scene.hasPrefix("empty-") { title = "First draft" }
    else { title = "Which checks passed?" }
    guard let window = windows.first(where: { $0.name.contains(title) }) else { return false }
    let nodes = window.descendants
    func has(_ label: String, role: String? = nil) -> Bool {
        nodes.contains { $0.name.contains(label) && (role == nil || $0.role == role) && !$0.frame.isEmpty }
    }
    if scene.hasPrefix("search-") {
        return has("Search places and messages") &&
            nodes.contains { $0.role == "AXButton" && $0.selected && $0.name.contains("First draft") }
    }
    if scene.hasPrefix("settings-") {
        let sections = ["account": "Display name", "people-and-groups": "People and groups", "providers": "Add provider",
                        "agent": "Default model", "coding-tools": "Maximum lines", "drafts": "Restore conversation drafts"]
        guard let field = sections.first(where: { scene.hasSuffix("-" + $0.key) })?.value else { return false }
        return has("Done", role: "AXButton") && has(field)
    }
    guard has("Show Details", role: "AXButton"), has("Changes", role: "AXButton"),
          has(title, role: "AXButton"), has("message", role: "AXTextArea"),
          let conversation = nodes.first(where: { $0.role == "AXGroup" && $0.name == "Conversation" })
    else { return false }
    if scene.hasPrefix("empty-") { return true }
    let entries = conversation.descendants.filter { $0.role == "AXGroup" && $0.name.isEmpty }
    let labels = ["Which checks passed?", "Keep the release notes", "Check the examples"]
    let containers = labels.compactMap { text in
        entries.firstIndex { $0.children.contains { $0.name.contains(text) } }
    }
    guard containers.count == 3, containers[0] < containers[1], containers[1] < containers[2],
          has("Review request", role: "AXButton") else { return false }
    let content = entries[containers[1]].descendants
    let reading = ["Keep the release notes", "Completed, Read the samples", "Unchecked, Rebuild",
                   "Check each example", "Language, Swift", "Result, Passed", "Count, 32", "let name"]
    let order = reading.compactMap { text in content.firstIndex { $0.name.contains(text) } }
    return order.count == reading.count && order == order.sorted()
}

while let scene = readLine() {
    guard AXIsProcessTrusted() else {
        print("unavailable")
        fflush(stdout)
        continue
    }
    var windows: CFTypeRef?
    guard AXUIElementCopyAttributeValue(app, kAXWindowsAttribute as CFString, &windows) == .success,
          let list = windows as? [AXUIElement] else { print("unavailable"); fflush(stdout); continue }
    let elements = list.map { Element($0) }
    print(inspect(scene, elements) ? "checked" : "failed")
    fflush(stdout)
}
