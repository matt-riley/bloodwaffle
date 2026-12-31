import Foundation
import WaffleCore

extension NativeIntegration {
    static func verifyChecklist(api: WorkspaceAPI, owner: WorkspaceStore, viewer: WorkspaceStore,
                                id: UInt64, who: UInt64) async throws {
        _ = try await api.perform(Command(op: "grant", id: id, subject: who, role: 1))
        owner.select(id)
        viewer.refresh()
        try await eventually("live viewer presence") {
            owner.checklistContext != nil && viewer.detail?.current?.role == 1 &&
            owner.detail?.people.contains { $0.id == who } == true && viewer.detail?.people.contains { $0.id == 1 } == true
        }
        let context = viewer.checklistContext!
        let initial = try Checklist(data: viewer.detail!.data!)
        precondition(initial.items.count == 1 && initial.items[0].done)
        do {
            try await viewer.changeChecklist(.adding("Background"), in: context, visible: { false })
            preconditionFailure("An invisible control submitted a task")
        } catch ClientError.rejected {}
        let addition = Checklist.Change.adding("  From the Mac 🧇  ")
        // The proxy commits another browser-format task before this write.
        try await viewer.changeChecklist(addition, in: context)
        try await eventually("concurrent checklist changes") {
            owner.detail?.dataVersion == 4 && viewer.detail?.dataVersion == 4
        }
        let current = try Checklist(data: owner.detail!.data!)
        precondition(Set(current.items.map(\.name)) == Set(["From the Mac 🧇", "Browser edit", "Simultaneous browser task"]))
        try await viewer.changeChecklist(addition, in: context)
        let witness = try await api.read(id: id, frame: "browser", revision: 0, instance: "")!.0
        precondition(witness.dataVersion == 4, "A retried task must not be added twice")
        try await viewer.changeChecklist(.set(initial.items[0], false), in: context)
        try await eventually("viewer toggles a browser task") { owner.detail?.dataVersion == 5 }
        let after = try Checklist(data: owner.detail!.data!)
        precondition(after.items.count == 3 && !after.items[0].done && owner.detail?.current?.version == 4)

        let otherData = #"{"task-1-0.1":{"name":"Replaced elsewhere","done":false}}"#
        let renamed = try Checklist(data: otherData)
        do {
            _ = try renamed.applying(.set(after.items[0], true))
            preconditionFailure("A stale toggle changed a renamed task")
        } catch ClientError.rejected {}
        let empty = try Checklist(data: "{}")
        for invalid in ["[]", #"{"task-a":{"name":"x","done":1}}"#, #"{"metadata":"extra"}"#,
                        #"{"task-b":{"name":"z","done":true,"extra":42}}"#] {
            do {
                _ = try Checklist(data: invalid)
                preconditionFailure("Unexpected state would have been overwritten")
            } catch ClientError.rejected {}
        }
        for input in ["  \n", String(repeating: "🧇", count: 65536), String(repeating: "\"", count: 131072)] {
            do {
                _ = try empty.applying(.adding(input))
                preconditionFailure("Accepted an invalid or oversized task")
            } catch ClientError.rejected {}
        }
        let sample = Checklist.Change.adding("First")
        let small = try empty.applying(sample)!
        let roundTrip = try Checklist(data: small)
        precondition(roundTrip.items.count == 1)

        let before = owner.checklistContext!
        owner.select(2)
        try await eventually("left widget") { owner.detail?.selected == 2 && owner.checklistContext == nil }
        owner.select(id)
        try await eventually("reopen checklist") { owner.detail?.selected == id }
        do {
            try await owner.changeChecklist(.adding("After dismissal"), in: before)
            preconditionFailure("Reopening revived an action from a dismissed view")
        } catch ClientError.rejected {}

        let active = owner.checklistContext!
        _ = try await api.perform(Command(op: "edit", id: id, version: 4, text: Checklist.html + "<!-- custom -->"))
        do {
            try await owner.changeChecklist(.adding("After source edit"), in: active)
            preconditionFailure("Old control wrote data for a new widget source")
        } catch ClientError.rejected {}
        owner.refresh()
        try await eventually("source change detaches checklist") {
            owner.detail?.current?.version == 5 && owner.checklistContext == nil && viewer.checklistContext == nil
        }
        try await owner.restoreRevision(id: id, from: 4, current: 5, text: Checklist.html)
        try await eventually("reopen after restore") { viewer.detail?.current?.version == 6 }
        let live = viewer.checklistContext!
        _ = try await api.perform(Command(op: "grant", id: id, subject: who, role: 0))
        viewer.refresh()
        try await eventually("lost widget access") { viewer.checklistContext == nil && viewer.snapshot?.place(id) == nil }
        do {
            try await viewer.changeChecklist(.adding("Revoked access"), in: live)
            preconditionFailure("A revoked Viewer changed the widget")
        } catch ClientError.rejected {}
        let final = try await api.read(id: id, frame: "browser", revision: 0, instance: "")!.0
        precondition(final.dataVersion == 5 && final.data == owner.detail?.data)
        precondition(!final.people.contains { $0.id == who })
    }
}
