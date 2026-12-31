import AppKit
import WaffleCore

extension NativeIntegration {
    static func verifyWidgets(api: WorkspaceAPI) async throws {
        let session = try await api.perform(Command(op: "create", id: 2, name: "Widget session", kind: "session"))
        let owner = WorkspaceStore(api: api)
        defer { owner.close() }
        owner.select(session.id)
        try await eventually("new widget parent") { owner.detail?.selected == session.id }
        var fresh = DocumentDraft(id: session.id, kind: .widget, name: "Native checklist", text: Checklist.html)
        fresh.isolated = true
        do {
            try await owner.saveDocument(DocumentDraft(id: 2, kind: .widget, name: "Wrong parent"))
            preconditionFailure("Created a widget in the wrong space")
        } catch ClientError.rejected {}
        try await owner.saveDocument(fresh)
        try await eventually("private checklist") { owner.detail?.current?.kind == "widget" }
        let item = owner.detail!.current!
        let id = item.id
        precondition(item.parent == session.id && item.version == 1 && item.isolated == true)
        precondition(owner.detail!.text.utf8.elementsEqual(Checklist.html.utf8))
        let link = try await api.issueLink(.invite, id: id, role: 1, stamp: nil, host: "")
        let guest = try await WorkspaceAPI.connect(link, name: "Checklist viewer")
        let viewer = WorkspaceStore(api: guest.api)
        defer { viewer.close() }
        viewer.select(id)
        try await eventually("individual viewer") { viewer.detail?.selected == id }
        let who = viewer.detail!.who
        precondition(viewer.detail?.current?.canEditSource == false && viewer.detail?.rows.count == 1)
        let history = try await guest.api.history(id: id, version: 1)
        precondition(history.text == Checklist.html)
        let custom = #"<script>bloodwaffle.send('never send'); window.open('file:///');</script>"#
        var draft = DocumentDraft(id: id, kind: .widget, version: 1, name: item.name, text: history.text)
        draft.text = custom
        do {
            try await viewer.saveDocument(draft)
            preconditionFailure("A Viewer changed source")
        } catch ClientError.rejected {}
        let syntax = SourceSyntax(path: "widget.html")!
        let tags = syntax.spans("🍩<!-- test --><button id=\"x\">Go</button>")
        precondition(tags.contains { $0.style == .comment && $0.range.location == 2 })
        precondition(tags.contains { $0.style == .type } && tags.contains { $0.style == .key })
        let coordinator = EditorTextView.Coordinator()
        let (_, text) = EditorTextView.makeBuffer(text: custom, path: "widget.html", editable: false, delegate: coordinator)
        precondition(!text.isEditable && !text.isRichText && text.string == custom)
        _ = try await api.perform(Command(op: "grant", id: id, subject: who, role: 2))
        viewer.refresh()
        try await eventually("widget participant") { viewer.detail?.current?.canEditSource == true }
        viewer.editor = draft
        let cancel = CloseReview([viewer]) { _ in .cancel }
        precondition(cancel == nil && viewer.editor == draft && draft.dirty)
        let browserEdit = Checklist.html + "\n"
        _ = try await api.perform(Command(op: "edit", id: id, version: 1, text: browserEdit))
        do {
            try await viewer.saveDocument(draft)
            preconditionFailure("Stale source replaced a concurrent edit")
        } catch ClientError.rejected {}
        viewer.refresh()
        try await eventually("concurrent edit") { viewer.detail?.current?.version == 2 }
        precondition(viewer.editor?.text == custom && !viewer.detail!.isChecklist)
        draft.updateBase(viewer.detail!, reload: false)
        precondition(draft.version == 2 && draft.dirty && draft.text == custom)
        let data = #"{"task-1-0.1":{"name":"Browser edit","done":true}}"#
        _ = try await api.perform(Command(op: "widget-state", id: id, subject: 2, version: 1, text: data))
        viewer.editor = draft
        try await viewer.saveDocument(draft)
        viewer.editor = nil
        try await eventually("custom source") { viewer.detail?.current?.version == 3 }
        precondition(viewer.detail?.text == custom && viewer.detail?.isChecklist == false)
        precondition(viewer.detail?.data == data && viewer.detail?.dataVersion == 2)
        try await viewer.restoreRevision(id: id, from: 1, current: 3, text: Checklist.html)
        try await eventually("restored widget") { viewer.detail?.current?.version == 4 }
        precondition(viewer.detail?.isChecklist == true && viewer.detail?.data == data)
        let prior = try await api.history(id: id, version: 3)
        precondition(prior.text == custom && prior.versions.map(\.version) == [1, 2, 3, 4])
        owner.select(2)
        try await eventually("widget in space") { owner.detail?.selected == 2 }
        try await owner.saveDocument(DocumentDraft(id: 2, kind: .widget, name: "Custom", text: custom))
        try await eventually("inert custom widget") { owner.detail?.text == custom && owner.detail?.current?.parent == 2 }
        precondition(owner.detail?.isChecklist == false)
        let handoff = try await api.browserLogin(who: owner.detail!.who, widget: owner.detail!.current)
        let browser = try await WorkspaceAPI.connect(WorkspaceLink(handoff.url.absoluteString), name: "")
        precondition(browser.destination == owner.selection && !browser.api.localOwner)
        _ = try await browser.api.perform(Command(op: "logout"))
        let legacy = try await api.perform(Command(op: "create", id: 2, name: "Previous checklist",
                                                   kind: "widget", text: Checklist.legacyHTML))
        owner.select(legacy.id)
        try await eventually("previous checklist") { owner.checklistContext?.id == legacy.id }
        try await owner.changeChecklist(.adding("From the previous widget"), in: owner.checklistContext!)
        let saved = try await api.read(id: legacy.id, frame: "browser", revision: 0, instance: "")!.0
        precondition(saved.text.utf8.elementsEqual(Checklist.legacyHTML.utf8))
        let list = try Checklist(data: saved.data!)
        precondition(list.items.map(\.name) == ["From the previous widget"])
        _ = try await api.perform(Command(op: "edit", id: legacy.id, version: 1, text: Checklist.legacyHTML + " "))
        owner.refresh()
        try await eventually("modified legacy source") {
            owner.detail?.current?.version == 2 && owner.checklistContext == nil
        }
        try await verifyChecklist(api: api, owner: owner, viewer: viewer, id: id, who: who)
    }
}
