import AppKit
import Observation

// Each workspace owns its window and its pending destination. The initiating
// selection stays fixed until an explicit scope change or a new deep link.
@MainActor @Observable
package final class SettingsNavigation: NSObject, NSWindowDelegate {
    @ObservationIgnored private weak var store: WorkspaceStore?
    package let account: UInt64
    package let instance: String
    package private(set) var page: SettingsPage
    package private(set) var scope: UInt64
    package private(set) var anchor: UInt64
    package var dirty = false
    package var working = false
    package private(set) var saveRequest = 0
    private var pending: Destination?
    @ObservationIgnored package var window: NSWindow?

    private enum Destination {
        case section(SettingsPage, scope: UInt64, anchor: UInt64)
        case close
    }

    package init(store: WorkspaceStore, initial: SettingsPage) {
        self.store = store
        account = store.snapshot?.who ?? 0
        instance = store.instance
        page = initial
        anchor = store.selection
        scope = Snapshot.writableScopes(store.snapshot?.rows ?? [], from: store.selection).first?.id ?? 1
    }

    package var blocked: Bool {
        working || pending != nil || window?.attachedSheet != nil
    }

    package func select(_ page: SettingsPage, scope: UInt64? = nil, from selection: UInt64? = nil) {
        let target = scope ?? selection.map {
            Snapshot.writableScopes(store?.snapshot?.rows ?? [], from: $0).first?.id ?? 1
        } ?? self.scope
        guard page != self.page || target != self.scope else { return }
        request(.section(page, scope: target, anchor: selection ?? anchor))
    }

    package func requestClose() { request(.close) }

    package func clearUnavailableScope() {
        guard page == .defaults || page == .tools || page == .runLimits,
              store?.snapshot?.place(scope)?.canWrite != true else { return }
        dirty = false
        working = false
        if pending != nil {
            pending = nil
            if let sheet = window?.attachedSheet { window?.endSheet(sheet, returnCode: .cancel) }
        }
    }

    package func windowShouldClose(_ sender: NSWindow) -> Bool {
        guard !blocked, store?.busy == false else { return false }
        if dirty { requestClose(); return false }
        return true
    }

    package func windowWillClose(_ notification: Notification) {
        if store?.settings === self {
            store?.lastSettingsPage = page == .add ? .providers : page
            store?.settings = nil
        }
        window?.contentView = nil
        window = nil
        pending = nil
    }

    package func invalidate() {
        pending = nil
        if let sheet = window?.attachedSheet { window?.endSheet(sheet, returnCode: .cancel) }
        window?.close()
    }

    private func request(_ destination: Destination) {
        guard !blocked, let window, let store, !store.busy, !store.reviewingClose else { return }
        guard dirty else { apply(destination); return }
        pending = destination
        let alert = NSAlert()
        alert.messageText = "Save changes to \(page.rawValue)?"
        alert.informativeText = "Keep editing to return to the current form, or discard the changes."
        let keep = alert.addButton(withTitle: "Keep Editing")
        keep.keyEquivalent = "\u{1b}"
        let discard = alert.addButton(withTitle: "Discard")
        discard.hasDestructiveAction = true
        if page != .people {
            let save = alert.addButton(withTitle: "Save")
            save.isEnabled = store.offline == nil
        }
        alert.beginSheetModal(for: window) { [weak self] response in
            guard let self, let destination = self.pending else { return }
            if response == .alertThirdButtonReturn {
                self.saveRequest += 1
            } else {
                self.pending = nil
                if response == .alertSecondButtonReturn { self.apply(destination) }
            }
        }
    }

    package func finishSave(success: Bool) {
        working = false
        let destination = pending
        pending = nil
        if success {
            dirty = false
            if let destination { apply(destination) }
        }
    }

    private func apply(_ destination: Destination) {
        dirty = false
        switch destination {
        case .section(let page, let scope, let anchor):
            self.page = page
            self.scope = scope
            self.anchor = anchor
        case .close:
            window?.close()
        }
    }
}
