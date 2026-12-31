import AppKit
import WaffleCore

extension NativeIntegration {
    // A linked Linux workspace can list both names even on a Mac that cannot
    // create them side by side. The directory sorts first and must not win.
    static func verifyProjectFileIdentity() throws {
        let directory = ProjectFiles.Item(name: "caf\u{e9}", directory: true)
        let file = ProjectFiles.Item(name: "cafe\u{301}", directory: false)
        let listing = ProjectFiles(directory: true, files: [file, directory], text: "", preview: "", root: nil)
        let rows = listing.ordered
        precondition(directory.name == file.name && rows.first?.directory == true)
        guard let selected = rows.first(where: { $0.id == file.id }), !selected.directory,
              selected.name.utf8.elementsEqual(file.name.utf8) else {
            throw ClientError.rejected("Files selected the equivalent directory instead of the byte-distinct file.")
        }
        var tree = ProjectOutline()
        let other = ProjectFiles.Item(name: "second", directory: true)
        let root = ProjectFiles(directory: true, files: [directory, file, other], text: "", preview: "", root: "A")
        try tree.load(root, at: "")
        precondition(tree.node(file.id)?.directory == false && tree.node(directory.id)?.directory == true)
        precondition(tree.matches("main").isEmpty && !tree.loaded(directory.name))
        let children = ProjectFiles(directory: true, files: [.init(name: "main.swift", directory: false)],
                                    text: "", preview: "", root: "A", truncated: true)
        try tree.load(children, at: directory.name)
        try tree.load(children, at: other.name)
        precondition(tree.matches("MAIN").count == 2 && tree.partial)
        precondition(Set(tree.matches("main").map(\.parent)) == [directory.name, other.name])
        try tree.load(.init(directory: true, files: [other], text: "", preview: "", root: "A"), at: "")
        precondition(tree.matches("main").map(\.path) == ["second/main.swift"] && !tree.loaded(directory.name))
        try tree.load(.init(directory: true, files: [other], text: "", preview: "", root: "B"), at: "")
        precondition(!tree.partial && tree.matches("main").isEmpty)
        do {
            try tree.load(children, at: other.name)
            preconditionFailure("Accepted an old project's listing")
        } catch ClientError.rejected {}
    }

    static func verifyTransfers(api: WorkspaceAPI, project: String) async throws {
        try verifyProjectFileIdentity()
        let fm = FileManager.default
        let scratch = fm.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        try fm.createDirectory(at: scratch, withIntermediateDirectories: false)
        defer { try? fm.removeItem(at: scratch) }
        let made = try await api.perform(Command(op: "create", id: 2, name: "Transfers", kind: "project", folder: project))
        let store = WorkspaceStore(api: api)
        store.select(made.id)
        defer { store.close() }
        try await eventually("transfer project") { store.detail?.selected == made.id }
        let listing = try await api.files(id: made.id, path: "Samples", folder: project)
        let window = NSWindow(contentRect: .zero, styleMask: [.titled], backing: .buffered, defer: false)
        store.window = window
        let destination = ProjectSelection(store, directory: "Samples", root: listing.root)!
        precondition(destination.displayPath == project + "/Samples")
        let bytes = Data([0,1,2,255,0,9])
        for (name, data) in [("tést-🧇.txt", Data("こんにちは".utf8)), ("opaque.bin", bytes)] {
            let input = scratch.appendingPathComponent(name)
            let output = scratch.appendingPathComponent("copy-" + name)
            try data.write(to: input)
            do {
                try await destination.upload(input, in: store, stillSelected: { false })
                preconditionFailure("Published a file after leaving its destination")
            } catch ClientError.rejected {}
            try await destination.upload(input, in: store)
            let file = destination.child(name)!
            let refreshed = try await api.files(id: made.id, path: "Samples", folder: project)
            precondition(refreshed.files.contains { $0.name == name })
            try await file.download(to: output, in: store)
            let copy = try Data(contentsOf: output)
            precondition(copy == data)
            try Data("other".utf8).write(to: input)
            do {
                try await destination.upload(input, in: store)
                preconditionFailure("An upload replaced a project file")
            } catch ClientError.rejected {}
            let original = try await file.bytes(in: store)
            precondition(original == data)
            do {
                try await file.download(to: input, in: store)
                preconditionFailure("A download overwrote an unrelated local file")
            } catch {
                precondition(error.localizedDescription.contains("Choose a different name"),
                             "Explain how to recover from a name conflict")
            }
            let unchanged = try Data(contentsOf: input)
            precondition(unchanged == Data("other".utf8))
            let late = scratch.appendingPathComponent("late-" + name)
            let retry = scratch.appendingPathComponent("retry-" + name)
            var choices = 0
            let saved = try await file.download(in: store) { collision in
                choices += 1
                let panel = file.downloadPanel(after: collision)
                precondition(panel.prompt == "Save New File")
                if choices == 1 {
                    precondition(collision == nil && panel.message.contains("Choose an unused name"))
                    precondition(!fm.fileExists(atPath: late.path))
                    // Another writer wins after the destination has been chosen.
                    precondition(fm.createFile(atPath: late.path, contents: unchanged))
                    return late
                }
                precondition(choices == 2 && collision == late && panel.message.contains("Choose a different name"))
                precondition(panel.nameFieldStringValue == late.lastPathComponent)
                return retry
            }
            precondition(saved == retry && choices == 2)
            precondition((try? Data(contentsOf: late)) == unchanged && (try? Data(contentsOf: retry)) == data)
            let cancelled = try await file.download(in: store) { $0 == nil ? input : nil }
            precondition(cancelled == nil && (try? Data(contentsOf: input)) == unchanged)
        }
        let maximum = Data(repeating: 255, count: LocalImport.limit)
        let full = scratch.appendingPathComponent("full.bin")
        try maximum.write(to: full)
        try await destination.upload(full, in: store)
        let roundTrip = try await destination.child("full.bin")!.bytes(in: store)
        precondition(roundTrip == maximum)
        let link = scratch.appendingPathComponent("alias")
        try fm.createSymbolicLink(at: link, withDestinationURL: scratch.appendingPathComponent("opaque.bin"))
        let tooLarge = scratch.appendingPathComponent("large.bin")
        try Data(repeating: 0, count: 4 * 1024 * 1024 + 1).write(to: tooLarge)
        for file in [tooLarge, link, scratch] {
            do {
                try await destination.upload(file, in: store)
                preconditionFailure("Expected a file boundary failure")
            } catch {}
        }
        precondition(destination.child("../private") == nil && destination.child("") == nil)
        let before = scratch.appendingPathComponent("forbidden")
        let invitation = try await api.perform(Command(op: "invite", id: made.id, role: 3))
        let account = try await api.joinInvitation(invitation.token, name: "Transfer editor")
        let who = try await account.read(id: made.id, frame: "transfers", revision: 0, instance: "")!.0.who
        _ = try await api.perform(Command(op: "work", subject: who, flag: true))
        let guest = WorkspaceStore(api: account)
        defer { guest.close() }
        guest.select(made.id)
        try await eventually("transfer permission") { guest.detail?.canReview == true }
        let visible = try await account.files(id: made.id, path: "Samples", folder: project)
        let panel = ProjectSelection(guest, directory: "Samples", root: visible.root)!
        guest.window = window
        let chosen = try await guest.chooseFiles(NSOpenPanel(), present: { _, owner in
            precondition(owner === window)
            _ = try? await api.perform(Command(op: "work", subject: who, flag: false))
            return [before]
        })
        precondition(chosen.isEmpty, "A pending panel retained a revoked permission")
        do {
            try await panel.child("opaque.bin")!.download(to: before, in: guest)
            preconditionFailure("An outdated panel kept access")
        } catch ClientError.rejected {}
        let input = scratch.appendingPathComponent("revoked.bin")
        try bytes.write(to: input)
        do {
            try await panel.upload(input, in: guest)
            preconditionFailure("A revoked upload wrote to the project")
        } catch ClientError.rejected {}
        precondition(!fm.fileExists(atPath: before.path) && !fm.fileExists(atPath: project + "/Samples/revoked.bin"))
        _ = try await api.perform(Command(op: "defaults", id: made.id, folder: project + "/Samples"))
        do {
            try await destination.child("opaque.bin")!.download(to: before, in: store)
            preconditionFailure("A stale transfer followed a changed root")
        } catch ClientError.rejected {}
        precondition(!fm.fileExists(atPath: before.path))
        _ = try await api.perform(Command(op: "defaults", id: made.id, folder: project))
        let stale = try await store.chooseFiles(NSOpenPanel(), present: { _, owner in
            precondition(owner === window)
            store.goHome()
            return [before]
        })
        precondition(stale.isEmpty)
        try await eventually("left transfer location") { store.detail?.selected == 2 }
        do {
            try await destination.child("opaque.bin")!.download(to: before, in: store)
            preconditionFailure("A stale panel wrote after a selection change")
        } catch ClientError.rejected {}
        precondition(!fm.fileExists(atPath: before.path))
    }
}
