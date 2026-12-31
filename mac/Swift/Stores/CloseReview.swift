import Foundation

extension WorkspaceStore {
    // The Window menu and the close prompts cover the same edits, including
    // inactive tabs, recovered messages and commits in other projects.
    package var hasUnsavedWork: Bool {
        editor?.dirty == true || fileEditor?.hasChanges == true || hasUnsent || !commitMessages.isEmpty
    }
}

// Capture each answer against the exact edit it concerns. No discard can
// run until every window, every requested save and the server prompt agree.
@MainActor package final class CloseReview {
    package enum Choice { case cancel, save, keep, discard }
    package enum Kind { case document, widget, file, messages, commit }
    package struct Question {
        package let window: Int
        package let workspace: String
        package let kind: Kind
        package let name: String
        package let canKeep: Bool
    }

    private struct File {
        let tab: EditorTab
        let text: String
        let choice: Choice
    }

    @MainActor private final class Window {
        let store: WorkspaceStore
        var document: DocumentDraft?
        var saveDocument = false
        var files: [File] = []
        let unsent: [UInt64: Draft]
        let copies: [UInt64: ConversationCopy]
        var discardMessages = false
        let commits: [WorkspaceStore.CommitProject: String]

        init(_ store: WorkspaceStore) {
            self.store = store
            unsent = store.unsentDrafts
            commits = store.commitMessages
            copies = store.messages?.copies(for: store.windowID) ?? [:]
        }

        func check() throws {
            let current = store.unsentDrafts
            guard !store.closeBlocked, document == store.editor,
                  document?.text.utf8.elementsEqual(store.editor?.text.utf8 ?? "".utf8) != false,
                  commits == store.commitMessages, commits.allSatisfy({ key, text in
                      store.commitMessages[key]?.utf8.elementsEqual(text.utf8) == true
                  }),
                  current == unsent, current.allSatisfy({ id, draft in
                      unsent[id]?.text.utf8.elementsEqual(draft.text.utf8) == true
                  }), copies == store.messages?.copies(for: store.windowID) ?? [:],
                  store.fileEditor?.tabs.allSatisfy({ tab in
                      !tab.dirty || files.contains { $0.tab === tab && $0.text.utf8.elementsEqual(tab.text.utf8) }
                  }) != false else {
                throw ClientError.rejected("Work changed while closing. Review the latest edits and try again.")
            }
        }
    }

    private var windows: [Window] = []

    package init?(_ stores: [WorkspaceStore], choose: (Question) -> Choice) {
        for (index, store) in stores.enumerated() {
            let window = Window(store)
            func ask(_ kind: Kind, _ name: String, keep: Bool = false) -> Choice {
                choose(Question(window: index + 1, workspace: store.detail?.current?.name ?? "Workspace",
                                kind: kind, name: name, canKeep: keep))
            }
            window.document = store.editor
            if let draft = store.editor, draft.dirty {
                let choice = ask(draft.isWidget ? .widget : .document, draft.name.isEmpty ? draft.untitled : draft.name)
                guard choice == .save || choice == .discard else { return nil }
                window.saveDocument = choice == .save
            }
            for tab in store.fileEditor?.tabs ?? [] where tab.dirty {
                let choice = ask(.file, tab.path, keep: tab.hasRecovery)
                guard choice != .cancel, choice != .keep || tab.hasRecovery else { return nil }
                window.files.append(File(tab: tab, text: tab.text, choice: choice))
            }
            if store.hasUnsent {
                let protected = !store.unprotectedMessages
                let choice = ask(.messages, "Unsent messages", keep: protected)
                guard choice == .discard || choice == .keep && protected else { return nil }
                window.discardMessages = choice == .discard
            }
            if !window.commits.isEmpty {
                guard ask(.commit, "Commit messages") == .discard else { return nil }
            }
            windows.append(window)
        }
    }

    package var needsSave: Bool {
        windows.contains { $0.saveDocument || $0.files.contains { $0.choice == .save } }
    }

    package func save() async throws {
        for window in windows {
            let store = window.store
            try window.check()
            if window.saveDocument, let draft = window.document {
                try await store.saveDocument(draft)
                try window.check()
                window.document = nil
                store.editor = nil
            }
            for file in window.files where file.choice == .save {
                try window.check()
                guard let editor = store.fileEditor, editor.tabs.contains(where: { $0 === file.tab }) else {
                    throw ClientError.rejected("The file is no longer open.")
                }
                editor.select(file.tab)
                await editor.save(store, all: false)
                guard !file.tab.dirty else {
                    throw ClientError.rejected(file.tab.error ?? "Couldn’t save \(file.tab.path). Review the file and try again.")
                }
            }
        }
    }

    package func finish() throws {
        for window in windows {
            try window.check()
            guard !window.saveDocument || window.document == nil,
                  !window.files.contains(where: { $0.choice == .save && $0.tab.dirty }) else {
                throw ClientError.rejected("Some changes have not been saved. Keep editing and try again.")
            }
            // The last operation can be a removal after an acknowledged send.
            // Drain it even when the composer is now empty.
            if !window.discardMessages && (window.store.hasUnsent || window.store.messages?.pending == true) {
                guard window.store.messages?.flush() == true, !window.store.unprotectedMessages else {
                    throw ClientError.rejected("Couldn’t keep all unsent messages. Leave the window open and check recovery settings.")
                }
            }
        }
        do {
            for window in windows {
                for tab in window.store.fileEditor?.tabs ?? [] {
                    let discard = window.files.contains { $0.tab === tab && $0.choice == .discard }
                    guard tab.finishRecovery(discard: discard) else {
                        throw ClientError.rejected(tab.recoveryError ?? "Couldn’t finish saving recovery files.")
                    }
                }
            }
            // All local windows share the same archive. Erase their copies
            // together and leave memory intact if the replacement fails.
            let discards = windows.filter(\.discardMessages).map(\.store)
            if let archive = discards.compactMap(\.messages).first,
               !archive.erase(Set(discards.map(\.windowID))) {
                throw ClientError.rejected("Couldn’t remove the saved messages. Check recovery settings and try again.")
            }
            discards.forEach { $0.discardMessages() }
            windows.forEach { $0.store.discardCommitMessages() }
        } catch {
            for window in windows {
                for file in window.files where file.tab.dirty { file.tab.checkpoint() }
            }
            throw error
        }
    }
}
