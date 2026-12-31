import AppKit

extension ProjectSelection {
    @MainActor package func downloadPanel(after conflict: URL?) -> NSSavePanel {
        let panel = NSSavePanel()
        panel.prompt = "Save New File"
        panel.nameFieldStringValue = conflict?.lastPathComponent ?? (path as NSString).lastPathComponent
        if let conflict {
            panel.directoryURL = conflict.deletingLastPathComponent()
            panel.message = DownloadCollision().localizedDescription
        } else {
            panel.message = "Download \(displayPath) to a new file. Choose an unused name. Even if macOS offers Replace, Bloodwaffle won’t overwrite an existing file."
        }
        return panel
    }
}
