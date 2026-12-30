import SwiftUI
import WaffleCore

struct IssuedLink: Identifiable {
    let id = UUID()
    let link: WorkspaceLink
    let target: String
}

struct CopyLinkSheet: View {
    let issued: IssuedLink
    @Environment(\.dismiss) private var dismiss
    @State private var copied = false

    var body: some View {
        VStack(alignment: .leading, spacing: 14) {
            let login = issued.link.kind == .login
            Label(login ? "One-use sign-in link" : "One-use invitation", systemImage: login ? "key" : "person.badge.plus")
                .font(.title2.bold())
            Text(verbatim: issued.target).font(.headline)
            Text(verbatim: issued.link.origin).textSelection(.enabled)
            if issued.link.local {
                Label("Local link. This address works only on this Mac.", systemImage: "desktopcomputer").foregroundStyle(.orange)
            }
            Text(login ? "Anyone with the link can sign in as this person with all their permissions. It expires in 15 minutes." :
                 "Anyone with the link can accept this invitation once within 24 hours. It grants no machine access.")
            Text("Share privately. After you close this sheet you can revoke the link, but you can’t copy it again.")
                .foregroundStyle(.secondary)
            HStack {
                Button(copied ? "Copied" : "Copy Link", systemImage: copied ? "checkmark" : "doc.on.doc") {
                    let board = NSPasteboard.general
                    board.prepareForNewContents(with: .currentHostOnly)
                    board.setData(Data(), forType: .init("org.nspasteboard.ConcealedType"))
                    board.setData(Data(), forType: .init("org.nspasteboard.TransientType"))
                    copied = board.setString(issued.link.forCopy, forType: .string)
                }.buttonStyle(.borderedProminent)
                Spacer()
                Button("Done") { dismiss() }.keyboardShortcut(.cancelAction)
            }
        }.frame(width: 410).fixedSize(horizontal: false, vertical: true).padding(22)
    }
}

struct AccessPanelView: View {
    let store: WorkspaceStore
    let item: Place?
    @State private var editor: AccessEditor
    @State private var invitationRole = WorkspaceRole.viewer
    @State private var groupName = ""
    @State private var failure: String?
    @State private var issued: IssuedLink?
    @State private var review: Review?
    @Environment(\.dismiss) private var dismiss

    private struct Review {
        let title, description, action: String
        let command: Command
    }

    init(store: WorkspaceStore, item: Place? = nil) {
        self.store = store
        self.item = item
        _editor = State(initialValue: AccessEditor(api: store.api, id: item?.id ?? 1))
    }

    private var allowed: Bool {
        guard let state = store.snapshot, !store.expired else { return false }
        if let item { return state.place(item.id)?.canShare == true }
        return state.who == 1
    }

    var body: some View {
        VStack(spacing: 0) {
            if let item {
                HStack {
                    Label("Share", systemImage: "person.2").font(.title2.bold())
                    Text(verbatim: store.snapshot?.path(to: item) ?? item.name)
                        .lineLimit(1).truncationMode(.middle)
                    Spacer()
                    Button("Done") { dismiss() }.keyboardShortcut(.cancelAction)
                }.padding()
                Divider()
            }
            if allowed {
                Form {
                    if let panel = editor.panel {
                        if let item { sharing(panel, item: item) }
                        else { directory(panel) }
                    } else if editor.busy { ProgressView() }
                }.formStyle(.grouped)
                HStack {
                    Button("Reload", systemImage: "arrow.clockwise") { perform { try await editor.load() } }
                    if let failure { Text(failure).foregroundStyle(.red).font(.callout).fixedSize(horizontal: false, vertical: true) }
                    Spacer()
                    if editor.busy { ProgressView().controlSize(.small) }
                }.padding(.horizontal, 18).padding(.bottom, 12)
            } else {
                ContentUnavailableView("Access changed", systemImage: "lock")
            }
        }
        .disabled(editor.busy || store.busy)
        .interactiveDismissDisabled(editor.busy)
        .task {
            do { if allowed { try await editor.load() } }
            catch { failed(error) }
        }
        .onChange(of: allowed) { if !allowed { issued = nil; review = nil } }
        .sheet(item: $issued) { CopyLinkSheet(issued: $0) }
        .alert(review?.title ?? "", isPresented: Binding(get: { review != nil }, set: { if !$0 { review = nil } }),
               presenting: review) { value in
            Button("Cancel", role: .cancel) {}
            Button(value.action, role: .destructive) { change(value.command) }
        } message: { Text($0.description) }
    }

    @ViewBuilder private func sharing(_ panel: AccessPanel, item: Place) -> some View {
        if item.id != 1 {
            Section {
                HStack {
                    Label(panel.isolated ? "Private" : "Inheriting access", systemImage: panel.isolated ? "lock" : "person.2")
                    Spacer()
                    Button(panel.isolated ? "Inherit Access…" : "Make Private…") {
                        review = Review(title: panel.isolated ? "Restore inherited access?" : "Make this item private?",
                            description: "This changes ordinary inherited access for this item and its descendants. Explicit roles stay in place. Ancestor Admins always retain access.",
                            action: panel.isolated ? "Inherit access" : "Make private",
                            command: Command(op: "privacy", id: item.id, flag: !panel.isolated))
                    }
                }
            }
        }
        Section {
            Picker("Invitation role", selection: $invitationRole) {
                ForEach(WorkspaceRole.allCases.dropFirst(), id: \.self) { role in Text(role.title).tag(role) }
            }
            Text(invitationRole.explanation).font(.callout).foregroundStyle(.secondary)
            Button("Create Invitation…", systemImage: "link") {
                issue(.invite, target: item.id, description: item.name + " · " + invitationRole.title)
            }
        } footer: {
            Text("A single-use link lasts 24 hours and grants no machine access.")
        }
        if !panel.invites.isEmpty {
            Section("Pending invitations") {
                ForEach(panel.invites) { invitation in
                    HStack {
                        Text(WorkspaceRole.label(invitation.role))
                        Text("Expires " + Date(timeIntervalSince1970: Double(invitation.expires) / 1000).formatted())
                            .font(.callout).foregroundStyle(.secondary)
                        Spacer()
                        Button("Withdraw", role: .destructive) {
                            change(Command(op: "withdraw", id: item.id, subject: invitation.id))
                        }
                    }
                }
            }
        }
        Section {
            ForEach(panel.rows) { row in
                HStack {
                    VStack(alignment: .leading, spacing: 3) {
                        Label(row.name, systemImage: row.isGroup ? "person.3" : "person")
                        if !row.isGroup {
                            Text("Effective access · " + row.effectiveRole).font(.caption).foregroundStyle(.secondary)
                        }
                    }
                    Spacer()
                    if let who = store.snapshot?.who, row.canEdit(by: who) {
                        Menu(row.assignedRole) {
                            Button("Inherit") { change(Command(op: "inherit", id: item.id, subject: row.id)) }
                            Divider()
                            ForEach(WorkspaceRole.allCases, id: \.self) { role in
                                Button(role.title) {
                                    change(Command(op: "grant", id: item.id, subject: row.id, role: role.rawValue))
                                }.help(role.explanation)
                            }
                        }.fixedSize().accessibilityLabel("Role for " + row.name)
                    } else { Text(row.id == 1 ? "Owner" : "You").foregroundStyle(.secondary) }
                }
            }
        } header: { Text("People and groups") } footer: {
            Text("Changes apply immediately. Inherit removes the explicit role. None blocks ordinary inherited access here. Ancestor Admins retain access.")
        }
    }

    @ViewBuilder private func directory(_ panel: AccessPanel) -> some View {
        Section {
            ForEach(panel.people) { person in
                HStack {
                    VStack(alignment: .leading, spacing: 4) {
                        Text(verbatim: person.name).font(.headline)
                        Text(person.id == 1 ? "Owner" : person.blocked ? "Blocked" :
                                person.work ? "Machine access granted" : "No machine access")
                            .foregroundStyle(person.work && person.id != 1 ? Color.orange : Color.secondary)
                        let groups = panel.groups.filter { $0.members.contains(person.id) }
                        if !groups.isEmpty {
                            Text(verbatim: groups.map(\.name).joined(separator: ", ")).font(.caption)
                        }
                    }
                    Spacer()
                    if person.id != 1 {
                        Menu("Manage") {
                            if !person.blocked {
                                Button("Create sign-in link…") {
                                    issue(.login, target: person.id, description: person.name)
                                }
                                Button(person.work ? "Revoke machine access…" : "Grant machine access…") {
                                    review = Review(title: (person.work ? "Revoke machine access for " : "Grant machine access to ") + person.name + "?",
                                        description: person.work ?
                                            "This ends their terminals and removes machine permissions across the workspace. Ordinary roles remain." :
                                            "This account will be able to run the agent, approve tools, change project files and use a shell with the server account’s permissions wherever it has Participant access or higher. Shell commands can reach other projects and credentials.",
                                        action: person.work ? "Revoke access" : "Grant access",
                                        command: Command(op: "work", subject: person.id, flag: !person.work))
                                }
                                Divider()
                                Button("Block account…", role: .destructive) {
                                    review = Review(title: "Block \(person.name)?",
                                        description: "This revokes sign-ins, links, terminals and machine access. Unblocking restores item roles only.",
                                        action: "Block", command: Command(op: "block", subject: person.id, flag: true))
                                }
                            } else {
                                Button("Unblock account") {
                                    change(Command(op: "block", subject: person.id, flag: false))
                                }
                                Button("Remove account…", role: .destructive) { remove(person) }
                            }
                        }.fixedSize().accessibilityLabel("Manage " + person.name)
                    }
                }
            }
        } header: { Text("People") } footer: {
            Text("Machine access applies across the workspace wherever this person has Participant access or higher.")
        }
        Section("Groups") {
            HStack {
                TextField("New group", text: $groupName)
                Button("Create") {
                    let name = groupName
                    perform {
                        try await editor.change(Command(op: "group", name: name))
                        groupName = ""
                    }
                }.disabled(groupName.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
            }
            ForEach(panel.groups) { group in
                DisclosureGroup {
                    ForEach(panel.people) { person in
                        Toggle(isOn: Binding(get: { group.members.contains(person.id) }, set: { member in
                            change(Command(op: "member", id: group.id, subject: person.id, flag: member))
                        })) { Text(verbatim: person.name) }
                    }
                    if group.members.isEmpty {
                        Button("Remove group…", role: .destructive) { remove(group) }
                    }
                } label: { Text(verbatim: "\(group.name) · \(group.members.count)") }
            }
        }
    }

    private func remove(_ entry: AccessPanel.Principal) {
        review = Review(title: "Permanently remove \(entry.name)?",
            description: "This removes memberships and explicit roles, which may change inherited access. Historical messages keep their author. This cannot be undone.",
            action: "Remove", command: Command(op: "retire", subject: entry.id, name: entry.name, kind: entry.isGroup ? "group" : "person"))
    }

    private func failed(_ error: Error) {
        if case ClientError.expired = error { store.refresh() }
        if !(error is CancellationError) { failure = error.localizedDescription }
    }

    private func perform(_ operation: @escaping @MainActor () async throws -> Void) {
        guard allowed && !editor.busy else { return }
        failure = nil
        Task {
            defer { store.refresh() }
            do { try await operation() }
            catch { failed(error) }
        }
    }

    private func change(_ command: Command) {
        perform { try await editor.change(command) }
    }

    private func issue(_ kind: WorkspaceLink.Kind, target: UInt64, description: String) {
        perform {
            let link = try await editor.issue(kind, for: target, role: invitationRole.rawValue,
                                              host: store.snapshot?.publicHost ?? "")
            guard allowed else { return }
            issued = IssuedLink(link: link, target: description)
        }
    }
}
