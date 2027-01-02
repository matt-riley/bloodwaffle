import Foundation
import WaffleCore

extension NativeIntegration {
    static func verifySuggestions(api: WorkspaceAPI, project: String) async throws {
        let fm = FileManager.default
        let path = URL(fileURLWithPath: project).appendingPathComponent("Suggestions")
        let prompts = path.appendingPathComponent(".bloodwaffle/prompts")
        let skills = path.appendingPathComponent(".agents/skills/check")
        try fm.createDirectory(at: prompts, withIntermediateDirectories: true)
        try fm.createDirectory(at: skills, withIntermediateDirectories: true)
        try "---\ndescription: Check files\n---\nReview $1".write(to: prompts.appendingPathComponent("review.md"), atomically: true, encoding: .utf8)
        try "---\nname: check\ndescription: Inspect changes\n---\nRun tests".write(to: skills.appendingPathComponent("SKILL.md"), atomically: true, encoding: .utf8)
        let made = try await api.perform(Command(op: "create", id: 2, name: "Hints", kind: "project", folder: path.path))
        _ = try await api.perform(Command(op: "defaults", id: made.id, flag: true, folder: path.path))
        let page = try await api.perform(Command(op: "create", id: made.id, name: "Design", kind: "document", text: "Some text"))
        let store = WorkspaceStore(api: api)
        store.select(made.id)
        defer { store.close() }
        try await eventually("suggestions folder") { store.detail?.selected == made.id }
        for starter in PromptStarter.allCases {
            store.insertStarter(starter)
            precondition(store.draft?.text == starter.prompt)
            precondition(store.draft?.audience == (starter == .review ? .review : starter.selectsInspect ? .inspect : .agent))
            store.draft?.text = "keep"
            store.insertStarter(starter)
            precondition(store.draft?.text == "keep")
            store.discardComposer()
        }
        // Verify Inspect submission carries purpose: "inspect" and keeps its mode when attaching a document.
        if let state = store.detail, let current = state.current {
            store.insertStarter(.review)
            try store.attachDocument(page.id)
            precondition(store.draft?.audience == .review && store.draft?.attachments.count == 1)
            let cmd = try store.draft!.submission(text: "Check this attachment", item: current, state: state, instance: store.instance, requestId: "inspect-mac-1")
            precondition(cmd.op == "prompt" && cmd.purpose == "inspect" && cmd.review == "changes" && cmd.files?.count == 1)
            // Editing the suggestion keeps the activation. Another mode or an
            // older server must not send it.
            store.draft?.text = "Check only the tests"
            let edited = try store.draft!.submission(text: "Check only the tests", item: current, state: state, instance: store.instance, requestId: "inspect-mac-2")
            precondition(edited.review == "changes")
            precondition(Audience.reviewNotice("test/model").contains("HEAD to working tree · Selected changes may reach test/model"))
            store.draft?.text = "/plan Review"
            precondition(store.draft?.deliveryProblem(in: state)?.contains("/plan") == true)
            store.chooseMode(.inspect)
            store.draft?.text = "Inspect"
            let plain = try store.draft!.submission(text: "Inspect", item: current, state: state, instance: store.instance, requestId: "inspect-mac-3")
            precondition(plain.review == nil)
            store.discardComposer()
            store.chooseMode(.inspect)
            try store.attachDocument(page.id)
            precondition(store.draft?.audience == .inspect)
            store.discardComposer()
        }
        let menu = PromptSuggestions()
        // Drive the same query identity used by the composer's .task(id:).
        // Fast keystrokes cancel work during the debounce. Three unrelated
        // conversations must not restart a settled template lookup.
        let start = try await api.perform(Command(op: "count-suggestions")).id
        for input in ["/", "/r", "/re"] {
            store.draft?.text = input
            let query = PromptQuery(store, cursor: NSRange(location: input.utf16.count, length: 0))
            let typing = Task { await menu.update(query, store: store) }
            await Task.yield()
            typing.cancel()
            await typing.value
        }
        store.draft?.text = "/rev"
        let caret = NSRange(location: 4, length: 0)
        var settled = PromptQuery(store, cursor: caret)
        await menu.update(settled, store: store)
        for n in 1...3 {
            let item = try await api.perform(Command(op: "create", id: 2, name: "Other conversation \(n)", kind: "session"))
            store.refresh()
            try await eventually("unrelated conversation") { store.detail?.place(item.id) != nil }
            let next = PromptQuery(store, cursor: caret)
            if next != settled { await menu.update(next, store: store) }
            settled = next
        }
        let count = try await api.perform(Command(op: "count-suggestions")).id - start
        guard count == 1 else { throw ClientError.rejected("Unrelated conversations caused \(count) suggestion requests.") }
        precondition(menu.items.map(\.name) == ["review", "builtin:review"])
        let template = prompts.appendingPathComponent("review.md")
        let original = try String(contentsOf: template, encoding: .utf8)
        try (original + " changed").write(to: template, atomically: true, encoding: .utf8)
        do {
            try await menu.choose(0, store: store)
            preconditionFailure("Accepted a changed template under the same name and description")
        } catch ClientError.rejected {}
        precondition(store.draft?.text == "/rev")
        try original.write(to: template, atomically: true, encoding: .utf8)
        store.discardComposer()
        try await verifyPromptInput(store: store, menu: menu, sample: prompts.appendingPathComponent("review.md"))
        func show(_ input: String, _ prefix: String? = nil) async {
            store.draft?.text = input
            let length = (prefix ?? input).utf16.count
            let query = PromptQuery(store, cursor: NSRange(location: length, length: 0))
            await menu.update(query, store: store)
        }
        await show("🧇 @ch ok", "🧇 @ch")
        precondition(!menu.items.contains { $0.kind == "skill" })
        menu.cancel()
        precondition(menu.items.isEmpty && store.draft?.text == "🧇 @ch ok")
        await show("@ch ok", "@ch")
        precondition(menu.items.contains { $0.name == "check" && $0.kind == "skill" })
        await show("🧇 @Des tail", "🧇 @Des")
        precondition(menu.items.first?.document == page.id)
        let cursor = try await menu.choose(0, store: store)
        precondition(store.draft?.text == "🧇 @Design  tail" && cursor == "🧇 @Design ".utf16.count)
        precondition(store.draft?.attachments.count == 1)
        await show("@des")
        _ = try await menu.choose(0, store: store)
        precondition(store.draft?.attachments.count == 1)
        await show("/rev")
        precondition(menu.items.map(\.name) == ["review", "builtin:review"])
        _ = try await menu.choose(0, store: store)
        precondition(store.draft?.text == "/review ")
        await show("a /rev")
        precondition(menu.items.isEmpty)
        await show("/plan")
        precondition(menu.items.isEmpty && store.draft?.text == "/plan")
        await show("@")
        precondition(menu.move(1) && menu.index == 1)
        store.draft?.audience = .team
        do {
            _ = try await menu.choose(0, store: store)
            preconditionFailure("An outdated suggestion was inserted")
        } catch ClientError.rejected {}
        store.discardComposer()
        try await verifySpelling(store: store, menu: menu, prompts: prompts, skills: skills.deletingLastPathComponent())
        // Turning trust off changes the query, so the composer reloads the list.
        store.draft?.text = "/rev"
        let trusted = PromptQuery(store, cursor: NSRange(location: 4, length: 0))
        await menu.update(trusted, store: store)
        precondition(menu.items.map(\.name) == ["review", "builtin:review"])
        _ = try await api.perform(Command(op: "defaults", id: made.id, flag: false, folder: path.path))
        store.refresh()
        try await eventually("revoked trust") { trusted?.current(store) == false }
        do {
            _ = try await menu.choose(0, store: store)
            preconditionFailure("A suggestion outlived project trust")
        } catch ClientError.rejected {}
        precondition(store.draft?.text == "/rev")
        store.refresh()
        await show("/rev")
        precondition(menu.items.map(\.name) == ["review"] && menu.items[0].builtin)
        await show("@check")
        precondition(!menu.items.contains { $0.kind == "skill" })
        await show("/unavailable")
        precondition(menu.items.isEmpty && menu.query?.term == "unavailable")
        precondition(menu.key(53) { _ in preconditionFailure("An empty result was selected.") })
        precondition(menu.query == nil && store.draft?.text == "/unavailable")
        precondition(store.detail?.events.isEmpty == true)

        let session = try await api.perform(Command(op: "create", id: made.id, name: "Discussion", kind: "session"))
        store.select(session.id)
        try await eventually("empty discussion") { store.detail?.selected == session.id }
        store.insertStarter(.tests)
        precondition(store.draft?.text == PromptStarter.tests.prompt)
        store.discardComposer()
        for n in 1...32 {
            _ = try await api.perform(Command(op: "message", id: session.id, text: "Message \(n)"))
        }
        store.refresh()
        try await eventually("established discussion") { store.detail?.events.count == 32 }
        store.draft?.text = "Changed my mind"
        store.draft?.text = ""
        store.insertStarter(.review)
        precondition(store.draft?.text == "")
        await show("@Des")
        precondition(menu.items.first?.document == page.id)
    }

    private static func verifySpelling(store: WorkspaceStore, menu: PromptSuggestions, prompts: URL,
                                       skills: URL) async throws {
        func show(_ input: String, caret: Int? = nil) async {
            store.draft?.text = input
            let location = caret ?? input.utf16.count
            await menu.update(PromptQuery(store, cursor: NSRange(location: location, length: 0)), store: store)
        }
        // Older servers omit the source and ceiling fields.
        let old = try! JSONDecoder().decode(PromptSuggestion.self, from: Data(#"""
            {"name":"a","kind":"skill","description":"B","path":"p","version":"1","manual":false}
            """#.utf8))
        precondition(old.capped == nil && old.detail == "Project · B")
        for (draft, choice) in [("/reveiw", "/review "), ("/revie", ""), ("@chek", "@check ")] {
            await show(draft)
            precondition(menu.guessing == !choice.isEmpty && store.draft?.text == draft)
            guard !choice.isEmpty else { continue }
            precondition(menu.items.count == 1 && menu.index == -1 && menu.items[0].detail.hasPrefix("Project · "))
            for code: UInt16 in [36, 48, 76] {
                precondition(!menu.key(code) { _ in preconditionFailure("An unselected hint was inserted") })
            }
            precondition(menu.key(125) { _ in } && menu.index == 0 && store.draft?.text == draft)
            _ = try await menu.choose(0, store: store)
            precondition(store.draft?.text == choice)
        }
        for name in ["temp", "pla"] {
            try "Use $1".write(to: prompts.appendingPathComponent(name + ".md"), atomically: true, encoding: .utf8)
        }
        for draft in ["/tmp", "/plan", "/reveiw/notes", "\"/reveiw\"", "see /reveiw", "/reveiw the diff", "see @chek",
                      "/distant-name"] {
            await show(draft)
            precondition(menu.items.isEmpty && !menu.guessing && store.draft?.text == draft)
        }
        // A caret inside the token would leave its tail behind.
        await show("/reveiws", caret: 7)
        precondition(!menu.guessing)
        for name in ["temp", "pla"] { try FileManager.default.removeItem(at: prompts.appendingPathComponent(name + ".md")) }

        // The list stays complete up to the discovery ceiling and says when it stops.
        for n in 10...107 {
            let path = skills.appendingPathComponent("bulk-\(n)")
            try FileManager.default.createDirectory(at: path, withIntermediateDirectories: true)
            try "---\ndescription: Bulk\n---\nBody".write(to: path.appendingPathComponent("SKILL.md"),
                                                       atomically: true, encoding: .utf8)
        }
        await show("@bulk")
        precondition(menu.items.count == 98 && !menu.capped)
        try "Use $1".write(to: prompts.appendingPathComponent("extra.md"), atomically: true, encoding: .utf8)
        await show("@bulk-")
        // The new template takes a place ahead of the last skill, check.
        precondition(menu.items.count == 98 && menu.capped)
        await show("@chec")
        precondition(menu.items.isEmpty && menu.capped)
        try FileManager.default.removeItem(at: prompts.appendingPathComponent("extra.md"))
        for n in 10...107 { try FileManager.default.removeItem(at: skills.appendingPathComponent("bulk-\(n)")) }
        store.discardComposer()
    }
}
