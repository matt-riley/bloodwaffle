import AppKit
import WaffleCore

extension NativeIntegration {
    static func eventually(_ label: String, _ match: () -> Bool) async throws {
        for _ in 0..<240 {
            if match() { return }
            try await Task.sleep(for: .milliseconds(40))
        }
        throw ClientError.rejected("Timed out waiting for \(label)")
    }

    static func verifySidebarRoutes() throws {
        func row(_ id: Int, _ parent: Int, _ name: String, kind: String = "session",
                 pinned: Bool = false, running: Bool = false, updated: Int = 0) throws -> Place {
            let value: [String: Any] = [
                "id": id, "parent": parent, "role": 2, "updated": updated, "pending": 0, "version": 1,
                "name": name, "kind": kind, "active": true, "running": running, "pinned": pinned, "archived": false
            ]
            return try JSONDecoder().decode(Place.self, from: JSONSerialization.data(withJSONObject: value))
        }
        let rows = try [
            row(1, 0, "Home", kind: "global"), row(2, 1, "Books", kind: "project"),
            row(3, 2, "Notes", running: true), row(4, 2, "Notes", updated: 500),
            row(5, 0, "Notes", pinned: true)
        ]
        let tree = SidebarTree(rows)
        precondition(tree.visible(folded: []).map(\.id) == [1, 2, 3, 4, 5])
        precondition(tree.visible(folded: [2]).map(\.id) == [1, 2, 5])
        precondition(tree.visible(folded: [2], query: "notes").map(\.id) == [3, 4, 5])
        precondition(tree.visible(folded: [2], filter: .working).map(\.id) == [3])
        let recent = tree.visible(folded: [2], filter: .recent, recent: [4, 3, 10])
        precondition(recent.map(\.id) == [4, 3])
        var history = WorkspaceHistory()
        history.accept(3)
        history.accept(5)
        history.accept(3)
        precondition(history.recent == [3, 5])
        history.filter(Array(rows.dropLast()))
        precondition(history.recent == [3])
        precondition(tree.ancestors(of: 3) == [1, 2] && tree.ancestors(of: 5).isEmpty)
        precondition(tree.label(for: rows[2]) != tree.label(for: rows[3]))
        precondition(tree.label(for: rows[4]).contains("Direct") && !tree.label(for: rows[4]).contains("Books"))
    }

    static func verifyDecisionRoutes() throws {
        func snapshot(work: Bool = true, role: Int = 2, seconds: Int = 30,
                      tool: String = "bash", message: String = #"{"command":"echo note"}"#) throws -> Snapshot {
            let item: [String: Any] = [
                "id": 8, "parent": 0, "role": role, "updated": 1, "pending": 2, "pendingEvent": 42,
                "version": 1, "name": "Notes", "kind": "session", "active": true, "running": true,
                "pinned": false, "archived": false, "awaitingTool": true
            ]
            let dialog: [String: Any] = ["id": "tool", "title": "", "message": message, "reason": "",
                                        "method": "confirm", "options": []]
            let data: [String: Any] = [
                "revision": 1, "selected": 8, "who": 1, "name": "Alex", "model": "", "thinking": "",
                "folder": "", "status": "", "modelError": "", "text": "", "work": work,
                "failed": false, "loading": false, "rows": [item], "actions": [], "events": [], "models": [],
                "live": ["partial": "", "tool": tool, "progress": "", "dialogs": [dialog],
                         "approvalMs": seconds * 1000], "online": []
            ]
            return try JSONDecoder().decode(Snapshot.self, from: JSONSerialization.data(withJSONObject: data))
        }
        let state = try snapshot()
        precondition(state.needsYouCount == 3 && state.reviewRoutes.count == 2)
        precondition(state.reviewRoutes.contains { $0.event == 42 })
        precondition(state.reviewRoutes.contains { $0.event == nil })
        let expired = try snapshot(seconds: 0)
        let review = ToolDecisionReview(state)!
        precondition(review.matches(state) && !review.matches(expired))
        precondition(review.canSubmit && review.canExpandInline)
        let withheld = #"{"withheld":true,"command":"not-a-preview"}"#
        let hidden = try snapshot(message: withheld)
        let hiddenReview = ToolDecisionReview(hidden)!
        precondition(!hiddenReview.canSubmit && !hiddenReview.canExpandInline && hiddenReview.summary == "bash")
        precondition(ToolInput.parse(withheld) == nil)
        precondition(ToolInput.isWithheld(#"{"withheld":true,"command":"unfinished"#))
        precondition(ToolInput.isWithheld(#"{"\u0077ithheld":true}"#))
        precondition(!ToolInput.isWithheld(#"{"command":"echo withheld"}"#))
        for malformed in ["", "{", "{}", #"{"command":" "}"#] {
            let invalid = try snapshot(message: malformed)
            precondition(ToolDecisionReview(invalid)?.canSubmit == false)
        }
        let unknown = try snapshot(tool: "unfamiliar")
        precondition(ToolDecisionReview(unknown)?.canSubmit == false)
        precondition(!review.matches(hidden))
        precondition(expired.needsYouCount == 2 && expired.reviewRoutes.count == 1)
        let tool = state.reviewRoutes.first { $0.event == nil }!
        precondition(tool.matches(state) && !tool.matches(expired))
        let viewer = try snapshot(role: 1)
        let guest = try snapshot(work: false)
        precondition(!review.matches(viewer) && !review.matches(guest))
        precondition(viewer.needsYouCount == 0 && guest.needsYouCount == 0)
        precondition(!tool.matches(viewer) && !tool.matches(guest))
    }

    static func verifySearchRoutes() {
        precondition(SearchInput("  ") == .recent)
        precondition(SearchInput(">  home") == .commands("home"))
        precondition(SearchInput("\\>") == .places(">"))
        precondition(SearchInput("a > b") == .places("a > b"))
        precondition(SearchInput.recent.summary(2, returned: 0) == "2 recent places")
        precondition(SearchInput("> home").summary(1, returned: 0) == "1 command")
        precondition(SearchInput("Notes").summary(1, returned: 5) == "1 result")
        precondition(SearchInput("Notes").summary(86, returned: 100) == "86 results · First 100 matches only")
        precondition(SearchInput("\\>").match == ">")
        var selection = SearchSelection<UInt64>()
        let ids: [UInt64] = [4, 9, 3]
        precondition(selection.current(in: ids) == 4)
        selection.markInitial(in: ids)
        precondition(selection.current(in: [9, 3]) == nil)
        selection.move(1, in: ids)
        precondition(selection.current(in: [9, 3, 4]) == 9)
        precondition(selection.current(in: [4, 3]) == nil)
        selection.move(1, in: [4, 3])
        precondition(selection.current(in: [4, 3]) == 4)
        var other = SearchSelection<UInt64>()
        other.move(2, in: ids)
        precondition(other.current(in: ids) == 3 && selection.current(in: ids) == 4)
        let a = ProjectSearchID(path: "src/Notes.swift", line: nil)
        let b = ProjectSearchID(path: "tests/Notes.swift", line: nil)
        precondition(a != b && a.subtitle == "src" && b.subtitle == "tests")
        precondition(ProjectSearchID(path: "Notes.swift", line: 42).subtitle == "Line 42")
    }

    private static func verifySessionRename(api: WorkspaceAPI, session: UInt64) async throws {
        let link = try await api.perform(Command(op: "invite", id: session, role: 3))
        let editor = WorkspaceStore(api: try await api.joinInvitation(link.token, name: "Notes editor"))
        defer { editor.close() }
        editor.select(session)
        try await eventually("rename permission") { editor.detail?.current?.canOrganize == true }
        let original = editor.detail!.current!
        func reject(_ item: Place) async throws {
            do {
                try await editor.organize(.rename, item: item, name: "Unintended")
                preconditionFailure("An outdated rename overwrote the current title")
            } catch ClientError.rejected {}
        }
        _ = try await api.perform(Command(op: "rename", id: session, name: "Reviewed"))
        try await reject(original)
        try await eventually("remote rename") { editor.detail?.current?.name == "Reviewed" }
        try await editor.organize(.rename, item: editor.detail!.current!, name: original.name)
        try await eventually("corrected name") { editor.detail?.current?.name == original.name }
        _ = try await api.perform(Command(op: "grant", id: session, subject: editor.detail!.who, role: 2))
        try await eventually("lost rename access") { editor.detail?.current?.role == 2 }
        try await reject(original)
        _ = try await api.perform(Command(op: "grant", id: session, subject: editor.detail!.who, role: 3))
        try await eventually("restored rename access") { editor.detail?.current?.canOrganize == true }
        _ = try await api.perform(Command(op: "archive", id: session, flag: true))
        try await reject(original)
        _ = try await api.perform(Command(op: "archive", id: session, flag: false))
    }

    static func verifyWorkspaceRoutes(api: WorkspaceAPI, project: String) async throws {
        try verifySidebarRoutes()
        try verifyDecisionRoutes()
        verifySearchRoutes()
        let owner = WorkspaceStore(api: api)
        defer { owner.close() }
        owner.refresh()
        try await eventually("workspace routes") { owner.detail?.selected == 2 }
        func item(_ store: WorkspaceStore, _ id: UInt64) -> Place? { store.snapshot?.place(id) }
        let root = item(owner, 1)!
        precondition(!root.canOrganize && root.canCreateSpace)
        try await owner.organize(.createSpace, item: item(owner, 2)!, name: "Shelf", folder: project)
        try await eventually("new space") { owner.detail?.current?.name == "Shelf" }
        let space = owner.detail!.current!
        precondition(space.parent == 2 && owner.detail?.folder == project)
        try await owner.organize(.createSpace, item: space, name: "Books")
        try await eventually("nested space") { owner.detail?.current?.name == "Books" }
        let nested = owner.detail!.current!
        precondition(nested.parent == space.id)
        try await owner.organize(.rename, item: nested, name: "Volumes")
        try await eventually("renamed space") { owner.detail?.current?.name == "Volumes" }
        try await owner.organize(.pin, item: owner.detail!.current!)
        try await eventually("pin") { owner.detail?.current?.pinned == true }
        let invitation = try await api.perform(Command(op: "invite", id: space.id, role: 3))
        let collaborator = try await api.joinInvitation(invitation.token, name: "Shelf editor")
        let editor = WorkspaceStore(api: collaborator)
        defer { editor.close() }
        editor.select(nested.id)
        try await eventually("editor access") { editor.detail?.selected == nested.id }
        precondition(editor.detail?.current?.pinned == false && editor.detail?.current?.role == 3)
        precondition(item(editor, 2) == nil && item(editor, space.id)?.parent == 0)
        precondition(WorkspaceLocation(editor.detail).description == "Shelf › Volumes")
        do {
            try await editor.organize(.createSpace, item: editor.detail!.current!, name: "Wrong folder", folder: project)
            preconditionFailure("An Editor cannot choose a local project")
        } catch ClientError.rejected {}
        try await editor.organize(.createSpace, item: editor.detail!.current!, name: "Editor space")
        try await eventually("editor space") { editor.detail?.current?.name == "Editor space" }
        let viewerTicket = try await api.perform(Command(op: "invite", id: nested.id, role: 1))
        let viewerAPI = try await api.joinInvitation(viewerTicket.token, name: "Shelf viewer")
        let viewer = WorkspaceStore(api: viewerAPI)
        defer { viewer.close() }
        viewer.select(nested.id)
        try await eventually("viewer access") { viewer.detail?.selected == nested.id }
        precondition(viewer.detail?.current?.canOrganize == false && viewer.detail?.current?.canWrite == false)
        precondition(WorkspaceLocation(viewer.detail).description == "Volumes")
        precondition(WorkspaceLocation(editor.detail).description == "Shelf › Volumes › Editor space")
        precondition(WorkspaceLocation(owner.detail).parent == "Shelf")
        precondition(!WorkspaceCommand.share.enabled(in: viewer) && !WorkspaceCommand.changes.enabled(in: viewer))
        precondition(WorkspaceCommand.share.enabled(in: owner) && WorkspaceCommand.changes.enabled(in: owner))
        WorkspaceCommand.share.perform(in: viewer)
        precondition(viewer.shareItem == nil && owner.shareItem == nil)
        WorkspaceCommand.share.perform(in: owner)
        precondition(owner.shareItem?.id == nested.id && viewer.shareItem == nil)
        owner.shareItem = nil
        precondition(WorkspaceCommand.details.modifierSymbols == "⌥⌘")
        precondition(WorkspaceCommand.projectSearch.modifierSymbols == "⇧⌘")
        precondition(WorkspaceCommand.terminal.modifierSymbols == "⌃")
        let shortcuts = WorkspaceCommand.allCases.map(\.shortcutHint).filter { !$0.isEmpty }
        precondition(Set(shortcuts).count == shortcuts.count)
        precondition(WorkspaceCommand.changes.shortcutHint == "⇧⌘G")
        precondition(WorkspaceCommand.branches.shortcutHint == "⇧⌘B")
        precondition(WorkspaceCommand.save.shortcutHint == "⌘S")
        precondition(WorkspaceCommand.saveAll.shortcutHint == "⌥⌘S")
        precondition(!WorkspaceCommand.save.enabled(in: owner) && !WorkspaceCommand.branches.enabled(in: owner))
        owner.editor = DocumentDraft(id: nested.id, name: "Pending")
        precondition(WorkspaceCommand.save.enabled(in: owner) && !WorkspaceCommand.saveAll.enabled(in: owner))
        WorkspaceCommand.save.perform(in: owner)
        precondition(owner.saveDocumentRequest == 1 && viewer.saveDocumentRequest == 0)
        owner.editor = nil
        WorkspaceCommand.save.perform(in: owner)
        precondition(owner.saveDocumentRequest == 1)
        do {
            try await viewer.organize(.archive, item: viewer.detail!.current!)
            preconditionFailure("A viewer cannot archive")
        } catch ClientError.rejected {}
        try await owner.organize(.unpin, item: owner.detail!.current!)
        try await eventually("unpin") { owner.detail?.current?.pinned == false }
        let phrase = "Shelf needle"
        let session = try await api.perform(Command(op: "create", id: nested.id, name: "Notes", kind: "session"))
        try await verifySessionRename(api: api, session: session.id)
        try await verifyConversationRecovery(api: api, session: session.id)
        try await verifyCloseReview(api: api, session: session.id, project: project)
        let message = try await api.perform(Command(op: "message", id: session.id, text: phrase))
        _ = try await api.perform(Command(op: "message", id: session.id, text: "Later message"))
        let doc = try await api.perform(Command(op: "create", id: nested.id, name: "Page", kind: "document", text: phrase))
        let historyStore = WorkspaceStore(api: api)
        defer { historyStore.close() }
        historyStore.select(doc.id)
        try await eventually("new document") { historyStore.detail?.current?.version == 1 }
        _ = try await api.perform(Command(op: "edit", id: doc.id, version: 1, text: "Second"))
        _ = try await api.perform(Command(op: "edit", id: doc.id, version: 2, text: "Third"))
        historyStore.refresh()
        try await eventually("third version") { historyStore.detail?.current?.version == 3 }
        try await historyStore.restoreRevision(id: doc.id, from: 1, current: 3, text: phrase)
        try await eventually("restored as fourth") { historyStore.detail?.current?.version == 4 }
        precondition(historyStore.detail?.text == phrase)
        let prior = try await viewerAPI.history(id: doc.id, version: 3)
        precondition(prior.versions.map(\.version) == [1,2,3,4] && prior.text == "Third")
        _ = try await api.perform(Command(op: "edit", id: doc.id, version: 4, text: phrase + " newer"))
        do {
            try await historyStore.restoreRevision(id: doc.id, from: 2, current: 4, text: "Second")
            preconditionFailure("An outdated restore overwrote newer work")
        } catch ClientError.rejected {}
        try await eventually("concurrent edit") { historyStore.detail?.current?.version == 5 }
        var copy = DocumentDraft(id: doc.id, version: 3, text: "Third")
        copy.text = "My local draft"
        copy.updateBase(historyStore.detail!, reload: false)
        precondition(copy.text == "My local draft" && copy.dirty && copy.version == 5)
        copy.updateBase(historyStore.detail!, reload: true)
        precondition(copy.text == phrase + " newer" && !copy.dirty)
        var reviewed = DocumentDraft(id: doc.id, version: 5, text: copy.text)
        reviewed.text = "Retain this draft"
        let compared = historyStore.detail!
        _ = try await api.perform(Command(op: "edit", id: doc.id, version: 5, text: phrase + " another revision"))
        historyStore.refresh()
        try await eventually("newer comparison") { historyStore.detail?.current?.version == 6 }
        reviewed.updateBase(compared, reload: false)
        precondition(reviewed.version == 5 && reviewed.text == "Retain this draft")
        do {
            try await historyStore.saveDocument(reviewed)
            preconditionFailure("An undisclosed newer revision was overwritten")
        } catch ClientError.rejected {}
        reviewed.updateBase(historyStore.detail!, reload: false)
        precondition(reviewed.version == 6 && reviewed.dirty && reviewed.text == "Retain this draft")
        let participant = WorkspaceStore(api: collaborator)
        defer { participant.close() }
        participant.select(doc.id)
        try await eventually("allowed edit") { participant.detail?.current?.canEditDocument == true }
        _ = try await api.perform(Command(op: "grant", id: doc.id, subject: participant.snapshot!.who, role: 1))
        do {
            try await participant.restoreRevision(id: doc.id, from: 2, current: 6, text: "Second")
            preconditionFailure("Restore succeeded after edit access was removed")
        } catch ClientError.rejected {}
        let head = try await api.history(id: doc.id, version: 6)
        precondition(head.versions.count == 6 && head.text == phrase + " another revision")
        let secret = try await api.perform(Command(op: "create", id: 2, name: "Private", kind: "document", text: phrase))
        let matches = try await viewerAPI.search(phrase)
        precondition(matches.contains { $0.id == doc.id } && !matches.contains { $0.id == secret.id })
        let search = WorkspaceSearch()
        let stale = Task { await search.update("Volumes", api: viewerAPI) }
        try await eventually("first query") { search.query == "Volumes" }
        await search.update(phrase, api: viewerAPI)
        await stale.value
        precondition(search.hits == matches && !search.pending)
        let cancelled = Task { await search.update("Volumes", api: viewerAPI) }
        try await eventually("last query") { search.query == "Volumes" }
        search.cancel()
        await cancelled.value
        precondition(search.hits.isEmpty && !search.pending && search.error == nil)
        let hit = matches.first { $0.event == message.id }!
        owner.draft?.audience = .team
        owner.draft?.text = "keep me"
        owner.go(to: hit)
        precondition(owner.navigating && owner.detail == nil)
        await owner.control(Command(op: "abort", id: session.id))
        try await eventually("message navigation") { owner.detail?.selected == session.id && owner.revealedEvent == message.id }
        precondition(owner.detail?.events.last?.id != message.id)
        precondition(WorkspaceCommand.back.enabled(in: owner) && !WorkspaceCommand.forward.enabled(in: owner))
        WorkspaceCommand.search.perform(in: owner)
        precondition(owner.showSearch && !WorkspaceCommand.back.enabled(in: owner))
        precondition(WorkspaceCommand.back.enabled(in: owner, fromSearch: true))
        precondition(!WorkspaceCommand.search.enabled(in: owner, fromSearch: true))
        WorkspaceCommand.back.perform(in: owner)
        precondition(!owner.navigating && owner.selection == session.id)
        owner.showSearch = false
        WorkspaceCommand.sidebar.perform(in: owner)
        precondition(!owner.sidebarVisible && editor.sidebarVisible)
        WorkspaceCommand.back.perform(in: owner)
        precondition(!WorkspaceCommand.reload.enabled(in: owner))
        try await eventually("workspace back") { owner.detail?.selected == nested.id }
        precondition(owner.draft?.text == "keep me" && owner.draft?.audience == .team)
        owner.editor = DocumentDraft(id: nested.id)
        precondition(!WorkspaceCommand.forward.enabled(in: owner))
        owner.editor = nil
        WorkspaceCommand.forward.perform(in: owner)
        try await eventually("workspace forward") { owner.detail?.selected == session.id && owner.revealedEvent == message.id }
        WorkspaceCommand.home.perform(in: owner)
        try await eventually("home") { owner.detail?.selected == 2 }
        owner.goBack()
        try await eventually("back from home") { owner.detail?.selected == session.id }
        owner.draft?.text = "archived draft"
        owner.select(UInt64.max - 1)
        try await eventually("rejected navigation") { !owner.navigating && owner.detail?.selected == session.id }
        precondition(owner.error != nil && owner.draft?.text == "archived draft" && owner.canGoForward)
        owner.error = nil
        _ = try await api.perform(Command(op: "archive", id: space.id, flag: true))
        owner.refresh()
        try await eventually("external archival") { owner.detail?.current?.active == true && owner.selection != session.id }
        precondition(owner.detail?.canRestore(item(owner, nested.id)!) == false)
        precondition(owner.detail?.canRestore(item(owner, space.id)!) == true)
        // The guests poll independently. Both can lose their only visible
        // workspace before the owner restores it.
        viewer.refresh()
        editor.refresh()
        try await eventually("guests observed archive") {
            viewer.selection == 0 && editor.selection == 0
        }
        precondition(WorkspaceLocation(editor.detail).description == "Workspace")
        try await owner.organize(.restore, item: item(owner, space.id)!)
        try await eventually("restored parent") { owner.detail?.selected == space.id }
        owner.select(session.id)
        try await eventually("preserved archived message") { owner.detail?.selected == session.id }
        precondition(owner.draft?.text == "archived draft")
        viewer.refresh()
        editor.refresh()
        try await eventually("guests observed restore") {
            viewer.detail?.current?.active == true && editor.detail?.current?.active == true
        }
        precondition(viewer.selection == nested.id && editor.selection != session.id)
        // Archiving on another window must not associate an orphaned file
        // with the replacement selection or lose its later recovery route.
        let scratch = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        try FileManager.default.createDirectory(at: scratch, withIntermediateDirectories: false)
        defer { try? FileManager.default.removeItem(at: scratch) }
        let recovery = DraftArchive(directory: scratch)
        let file = try await api.files(id: session.id, path: "note.txt", folder: project)
        let tabs = EditorTabs(ProjectDraft(id: session.id, folder: project, path: "note.txt", file: file)!)
        tabs.enableRecovery(recovery)
        tabs.active.text = "unsaved in the original project"
        precondition(tabs.finishRecovery(discard: false))
        let original = recovery.restore([]).windows[0]
        _ = try await api.perform(Command(op: "archive", id: session.id, flag: true))
        let relaunched = WorkspaceStore(api: api, restoring: original.layout, recovery: recovery, drafts: original.drafts)
        defer { relaunched.close() }
        relaunched.refresh()
        try await eventually("restore fallback") { relaunched.detail?.current?.active == true }
        precondition(relaunched.fileEditor == nil && relaunched.recoverableFiles.isEmpty)
        _ = try await api.perform(Command(op: "archive", id: session.id, flag: false))
        _ = try await api.perform(Command(op: "defaults", id: space.id, folder: project + "/Samples"))
        relaunched.select(session.id)
        try await eventually("redirected project") { relaunched.detail?.selected == session.id }
        precondition(relaunched.recoverableFiles.isEmpty && relaunched.fileEditor == nil)
        _ = try await api.perform(Command(op: "defaults", id: space.id, folder: project))
        relaunched.refresh()
        try await eventually("offer on the right project only") { relaunched.recoverableFiles.count == 1 }
        var ownerLayout = original.layout
        ownerLayout.frame = NSRect(x: 10, y: 30, width: 900, height: 600)
        let separate = WorkspaceStore(api: viewerAPI, restoring: ownerLayout, recovery: recovery, drafts: original.drafts)
        defer { separate.close() }
        precondition(separate.windowFrame == nil && separate.windowLayout.frame == nil)
        separate.refresh()
        try await eventually("unrelated account") { separate.detail != nil }
        precondition(separate.fileEditor == nil && separate.recoverableFiles.isEmpty)
        precondition(separate.windowLayout.frame == nil && !separate.hasUnsavedWork)
        relaunched.recoverFiles()
        try await eventually("draft after archival") { relaunched.fileEditor?.active.text == tabs.active.text }
        precondition(relaunched.fileEditor!.finishRecovery(discard: true))
        relaunched.fileEditor = nil
        precondition(relaunched.recoverableFiles.isEmpty && recovery.restore([]).windows.isEmpty)
        _ = try await api.perform(Command(op: "grant", id: nested.id, subject: viewer.snapshot!.who, role: 0))
        viewer.refresh()
        try await eventually("viewer revoked") { viewer.snapshot?.rows.isEmpty == true && viewer.detail == nil }
        viewer.showSearch = true
        viewer.go(to: hit)
        precondition(viewer.showSearch && !viewer.navigating)
        viewer.showSearch = false
        viewer.go(to: hit)
        try await eventually("inaccessible search hit") { !viewer.navigating && viewer.detail == nil }
        precondition(!viewer.canGoBack && viewer.draft == nil)
        editor.select(session.id)
        try await eventually("editor session") { editor.detail?.selected == session.id }
        editor.draft?.text = "Remove on loss of access"
        editor.select(space.id)
        try await eventually("independent draft") { editor.detail?.selected == space.id }
        editor.draft?.text = "Keep this authorized message"
        precondition(editor.unsentDrafts.count == 2)
        _ = try await api.perform(Command(op: "grant", id: session.id, subject: editor.snapshot!.who, role: 0))
        editor.refresh()
        try await eventually("remove only revoked text") { editor.unsentDrafts.count == 1 }
        precondition(editor.hasUnsavedWork && owner.hasUnsavedWork)
        precondition(editor.draft?.text == "Keep this authorized message" && editor.restoreNotice != nil)
        _ = try await collaborator.perform(Command(op: "logout"))
        editor.refresh()
        try await eventually("expired guest") { editor.expired }
        precondition(!editor.hasUnsent && editor.offline?.contains("drafts") == true)
        precondition(!editor.hasUnsavedWork && owner.hasUnsavedWork)
        precondition(WorkspaceLocation(editor.detail).description == "Workspace")
    }
}
