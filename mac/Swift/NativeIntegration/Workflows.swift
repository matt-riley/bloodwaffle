import Foundation
import WaffleCore

extension NativeIntegration {
    static func verifyWorkflows(api: WorkspaceAPI, project: String) async throws {
        try verifyFindings()
        let fm = FileManager.default
        let path = URL(fileURLWithPath: project).appendingPathComponent("Workflows")
        let prompts = path.appendingPathComponent(".bloodwaffle/prompts")
        try fm.createDirectory(at: prompts, withIntermediateDirectories: true)
        try "one\ntwo\nthree\n".write(to: path.appendingPathComponent("code.swift"), atomically: true, encoding: .utf8)
        let made = try await api.perform(Command(op: "create", id: 2, name: "Workflows", kind: "project", folder: path.path))
        let store = WorkspaceStore(api: api)
        store.select(made.id)
        defer { store.close() }
        try await eventually("workflow folder") { store.detail?.selected == made.id }
        let menu = PromptSuggestions()
        func show(_ input: String) async {
            store.draft?.text = input
            await menu.update(PromptQuery(store, cursor: NSRange(location: input.utf16.count, length: 0)), store: store)
        }
        func submission(_ text: String) throws -> Command {
            guard let state = store.detail, let item = state.current, let draft = store.draft else { throw ClientError.malformed }
            return try draft.submission(text: text, item: item, state: state, instance: store.instance, requestId: "workflow")
        }

        // An untrusted folder offers each one with its source and purpose.
        await show("/")
        precondition(menu.items.map(\.name) == ["review", "debug", "test", "init"])
        precondition(menu.items.allSatisfy { $0.detail.hasPrefix("Built-in · ") && $0.detail.count > 20 })
        for (index, name, before, after) in [(0, "review", Audience.agent, Audience.review), (1, "debug", .agent, .agent),
                                             (1, "debug", .review, .inspect), (2, "test", .inspect, .inspect),
                                             (3, "init", .agent, .inspect)] {
            store.draft?.audience = before
            await show("/")
            _ = try await menu.choose(index, store: store)
            precondition(store.draft?.text == "/\(name) " && store.draft?.audience == after)
            let request = try submission("/\(name) this")
            precondition(request.command?.hasPrefix("builtin:\(name):") == true)
            precondition(request.review == (name == "review" ? "changes" : nil))
            precondition((request.purpose == "inspect") == (after != .agent))
            store.discardComposer()
        }
        precondition(store.detail?.events.isEmpty == true && store.pendingSend == nil)

        // The choice follows its own name only, and survives a private copy.
        store.draft?.audience = .agent
        await show("/")
        _ = try await menu.choose(0, store: store)
        store.chooseMode(.agent)
        precondition(store.draft?.inspects == true && store.draft?.audience == .agent)
        let copy = ConversationCopy(store.draft!)!
        let saved = try JSONDecoder().decode(ConversationCopy.self, from: JSONEncoder().encode(copy))
        precondition(saved.chosen == store.draft?.chosen && saved.chosen != nil)
        let older = try JSONDecoder().decode(ConversationCopy.self, from: Data(
            #"{"text":"/review","audience":"Ask agent","planning":false}"#.utf8))
        precondition(older.chosen == nil)
        store.draft?.text = "/reviews"
        precondition(store.draft?.chosen == nil)
        store.draft?.text = "/review typed"
        let typed = try submission("/review typed")
        precondition(typed.command == nil)
        // An older server lists no identity, so the request keeps its old shape.
        let old = try JSONDecoder().decode(PromptSuggestion.self, from: Data(
            #"{"name":"review","kind":"template","description":"","path":"p","version":"1","source":"project"}"#.utf8))
        store.draft?.choose(old, in: store.detail!)
        precondition(store.draft?.chosen == nil && store.draft?.audience == .agent)
        // Typed names narrow the draft wherever the server reads them.
        var legacy = store.detail!
        legacy.capabilities = []
        for (text, readOnly) in [("/builtin:review x", true), (" /builtin:review\nx", true), ("/inspect x", true),
                                 ("/builtin:reviews", false), ("See /builtin:review", false), ("/builtin:debug", false)] {
            store.draft?.text = text
            for audience in [Audience.agent, .request, .steer, .followUp, .team] {
                store.draft?.audience = audience
                let narrowed = readOnly && audience != .team
                precondition(store.draft?.inspects == narrowed, text)
                let refused = store.draft?.deliveryProblem(in: legacy)?.contains("read-only inspection") == true
                precondition(refused == narrowed, text)
            }
        }
        store.draft?.audience = .agent
        store.discardComposer()

        // Search drafts an exact current command and keeps other work.
        var listed = try await store.listedCommands()
        precondition(listed.map(\.name) == ["review", "debug", "test", "init"])
        await store.draftCommand(listed[3])
        precondition(store.draft?.text == "/init " && store.draft?.audience == .inspect)
        precondition(!store.canDraftCommand)
        await store.draftCommand(listed[1])
        precondition(store.draft?.text == "/init ")
        store.error = nil
        store.discardComposer()

        // A collision keeps the project's name and mode. Both stay reachable.
        try "---\ndescription: House rules\n---\nOurs $1".write(to: prompts.appendingPathComponent("review.md"),
                                                               atomically: true, encoding: .utf8)
        _ = try await api.perform(Command(op: "defaults", id: made.id, flag: true, folder: path.path))
        store.refresh()
        listed = try await store.listedCommands()
        precondition(listed.map(\.name) == ["review", "builtin:review", "debug", "test", "init"])
        precondition(listed[0].detail == "Project · House rules")
        store.draft?.audience = .agent
        await store.draftCommand(listed[0])
        precondition(store.draft?.audience == .agent && store.draft?.inspects == false)
        let own = try submission("/review x")
        precondition(own.command?.hasPrefix("project:review:") == true && own.purpose == nil)
        // The project file changes after the choice. Nothing is substituted.
        store.draft?.text = "/review x"
        try "Theirs $1".write(to: prompts.appendingPathComponent("review.md"), atomically: true, encoding: .utf8)
        await store.send()
        precondition(store.error?.contains("Choose it again") == true && store.draft?.text == "/review x")
        precondition(store.detail?.events.isEmpty == true && store.pendingSend == nil)
        store.error = nil
        store.discardComposer()
        await store.draftCommand(listed[0])
        precondition(store.error?.contains("changed") == true && store.draft?.text == "")
        store.error = nil

        // Evidence opens through the ordinary file request and its checks.
        try await eventually("evidence access") { store.canSearchProject }
        await store.openEvidence(ReviewFinding.Evidence("code.swift:2")!)
        precondition(store.fileEditor?.active.base.path == "code.swift" && store.error == nil)
        for missing in ["code.swift:99", "absent.swift:1"] {
            await store.openEvidence(ReviewFinding.Evidence(missing)!)
            precondition(store.error != nil && store.fileEditor?.active.base.path == "code.swift")
            store.error = nil
        }
    }

    private static func verifyFindings() throws {
        func findings(_ source: String) -> [ReviewFinding] {
            NativeMarkdown(source).blocks.compactMap { block in
                if case .paragraph(let value) = block { ReviewFinding(value) } else { nil }
            }
        }
        let report = findings("""
        - **High** `src/a b.swift:12` Loses the draft
        - **Medium** `web/app.js:3-9` Skips a check

        **Low** `README.md:1` Stale name

        Unresolved: the first finding.
        """)
        precondition(report.map(\.severity) == [.high, .medium, .low])
        precondition(report.map(\.evidence.path) == ["src/a b.swift", "web/app.js", "README.md"])
        precondition(report.map(\.evidence.line) == [12, 3, 1] && report[1].evidence.text == "web/app.js:3-9")
        precondition(report.map { String($0.detail.characters) } == ["Loses the draft", "Skips a check", "Stale name"])
        for prose in ["**High** risk", "See **High** `a.swift:1`", "**Critical** `a.swift:1`", "High `a.swift:1`",
                      "**High** [`a.swift:1`](https://example.org)", "    **High** `a.swift:1`", "# **High** `a.swift:1`",
                      "**High** and `a.swift:1`"] {
            precondition(findings(prose).isEmpty, prose)
        }
        for unsafe in ["/etc/passwd:1", "../a:1", "a/../b:1", "a//b:1", "https://x:1", "a\\b:1", "a:0", "a", "a:1:2",
                       "a\u{202E}b:1", " a:1", "a\nb:1"] {
            precondition(ReviewFinding.Evidence(unsafe) == nil, unsafe)
        }
    }
}
