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
            DisclosureGroup("Show link for manual copying") {
                Text(verbatim: issued.link.forCopy).textSelection(.enabled)
                    .fixedSize(horizontal: false, vertical: true)
            }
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
    @State private var query = ""
    @State private var failure: String?
    @State private var issued: IssuedLink?
    @State private var review: Review?
    @Environment(\.dismiss) private var dismiss
    @Environment(\.settingsNavigation) private var navigation
    @FocusState private var focus: Control?

    private enum Control: Hashable {
        case reload, principal(UInt64), member(UInt64, UInt64), newGroup
    }

    private struct Review {
        let title, description, action: String
        let command: Command
        var destructive = false
    }

    init(store: WorkspaceStore, item: Place? = nil) {
        self.store = store
        self.item = item
        _editor = State(initialValue: AccessEditor(api: store.api, id: item?.id ?? 1))
    }

    private var allowed: Bool {
        guard let state = store.snapshot, !store.closed, !store.expired else { return false }
        if let item { return state.place(item.id)?.canShare == true }
        return state.who == 1
    }

    var body: some View {
        VStack(spacing: 0) {
            if let item, let state = store.snapshot, let current = state.place(item.id), allowed {
                HStack {
                    Label("Share", systemImage: "person.2").font(.title2.bold())
                    Text(verbatim: state.path(to: current))
                        .lineLimit(2).truncationMode(.middle).textSelection(.enabled)
                    Spacer()
                    Button("Done") { dismiss() }.keyboardShortcut(.cancelAction)
                }.padding()
                Divider()
            }
            if allowed {
                Form {
                    if let panel = editor.panel {
                        if let item, let current = store.snapshot?.place(item.id) { sharing(panel, item: current) }
                        else { directory(panel) }
                    } else if editor.busy {
                        ProgressView("Loading people and groups…")
                    } else if let failure {
                        Label(failure, systemImage: "exclamationmark.triangle")
                    }
                }.formStyle(.grouped)
                HStack {
                    Button("Reload access", systemImage: "arrow.clockwise") { perform { try await editor.load() } }
                        .focused($focus, equals: .reload)
                    if let failure, editor.panel != nil {
                        Text(failure).foregroundStyle(.red).font(.callout).fixedSize(horizontal: false, vertical: true)
                    }
                    Spacer()
                    if editor.busy { ProgressView().controlSize(.small) }
                }.padding(.horizontal, 18).padding(.bottom, 12)
            } else {
                ContentUnavailableView("Access changed", systemImage: "lock",
                    description: Text("Return to the workspace and reopen this item if access is restored."))
            }
        }
        .disabled(editor.busy || store.busy || store.offline != nil || store.reviewingClose)
        .interactiveDismissDisabled(editor.busy)
        .task(id: allowed) {
            do { if allowed { try await editor.load() } }
            catch { failed(error) }
        }
        .onChange(of: groupName) { navigation?.dirty = !groupName.isEmpty }
        .onChange(of: editor.busy) { navigation?.working = editor.busy }
        .onChange(of: allowed) {
            if !allowed {
                navigation?.working = false
                navigation?.dirty = false
                issued = nil
                review = nil
                failure = nil
                groupName = ""
                query = ""
                editor = AccessEditor(api: store.api, id: item?.id ?? 1)
            }
        }
        .sheet(item: $issued) { CopyLinkSheet(issued: $0) }
        .alert(review?.title ?? "", isPresented: Binding(get: { review != nil }, set: { if !$0 { review = nil } }),
               presenting: review) { value in
            Button("Cancel", role: .cancel) {}
            Button(value.action, role: value.destructive ? .destructive : nil) { change(value.command) }
        } message: { Text($0.description) }
    }

    @ViewBuilder private func sharing(_ panel: AccessPanel, item: Place) -> some View {
        Section {
            let me = store.snapshot.flatMap { panel.entry($0.who) }
            LabeledContent("Your access", value: me?.effectiveRole ?? WorkspaceRole.label(item.role))
            LabeledContent("Source", value: me?.sourceLabel ?? "Source unavailable")
            Text("Item roles alone never grant machine access. Ancestor Admins retain access even to private items.")
                .foregroundStyle(.secondary)
        }
        if item.id != 1 {
            Section {
                HStack {
                    Label(panel.isolated ? "Private" : "Inheriting access", systemImage: panel.isolated ? "lock" : "person.2")
                    Spacer()
                    Button(panel.isolated ? "Inherit Access…" : "Make Private…") {
                        let name = item.name
                        review = Review(title: panel.isolated ? "Restore inherited access to \(name)?" : "Make \(name) private?",
                            description: panel.isolated ?
                                "People with ordinary access to a parent may regain access to this item and its descendants. Explicit roles stay in place." :
                                "People relying on ordinary inherited access may lose this item and its descendants. Explicit roles and ancestor Admins retain access.",
                            action: panel.isolated ? "Inherit access" : "Make private",
                            command: Command(op: "privacy", id: item.id, flag: !panel.isolated),
                            destructive: !panel.isolated)
                    }
                }
            }
        }
        Section {
            Picker("Invitation role", selection: $invitationRole) {
                ForEach(WorkspaceRole.allCases.dropFirst(), id: \.self) { role in Text(role.title).tag(role) }
            }
            Text(invitationRole.explanation).font(.callout).foregroundStyle(.secondary)
            Button("Create invitation link…", systemImage: "link") {
                issue(.invite, target: item.id, description: item.name + " · " + invitationRole.title)
            }.accessibilityLabel("Create invitation link for \(item.name) · \(invitationRole.title)")
        } footer: {
            Text("A single-use link lasts 24 hours and grants no machine access.")
        }
        if !panel.invites.isEmpty {
            Section("Invitations") {
                ForEach(panel.invites) { invitation in
                    TimelineView(.explicit([Date.now, invitation.expiry].sorted())) { context in
                        let role = WorkspaceRole.label(invitation.role)
                        let status = invitation.status(at: context.date)
                        let expiry = invitation.expiry.formatted()
                        HStack {
                            VStack(alignment: .leading, spacing: 4) {
                                Text(role + " · " + status)
                                Text((status == "Pending" ? "Expires " : "Expired ") + expiry)
                                    .font(.callout).foregroundStyle(.secondary)
                            }
                            Spacer()
                            Button("Revoke link…", role: .destructive) {
                                review = Review(title: "Withdraw \(role) invitation to \(item.name)?",
                                    description: "The link expiring on \(expiry) will stop working. Existing members keep their access.",
                                    action: "Withdraw", command: Command(op: "withdraw", id: item.id, subject: invitation.id),
                                    destructive: true)
                            }.accessibilityLabel("Revoke link for \(role) invitation to \(item.name), \(expiry)")
                        }
                    }
                }
            }
        }
        Section {
            TextField("Find people or groups", text: $query)
            let rows = matching(panel.rows)
            if rows.isEmpty { Text(panel.rows.isEmpty ? "No people or groups are available." : "No matches") }
            ForEach(rows) { row in
                HStack {
                    VStack(alignment: .leading, spacing: 3) {
                        Label(row.name, systemImage: row.isGroup ? "person.3" : "person")
                        if !row.isGroup {
                            Text("Effective access · " + row.effectiveRole).font(.callout)
                            if row.id != 1 && !row.blocked && row.role != 0 {
                                Text(row.sourceLabel).font(.callout).foregroundStyle(.secondary)
                            }
                        }
                        if row.id != 1 {
                            Text("Role here · " + row.assignedRole).font(.callout).foregroundStyle(.secondary)
                        }
                        if !row.isGroup {
                            let groups = panel.groups.filter { $0.members.contains(row.id) }
                            if !groups.isEmpty {
                                Text("Groups · " + groups.map(\.name).joined(separator: ", ")).font(.callout)
                            }
                        }
                    }
                    Spacer()
                    if let who = store.snapshot?.who, row.canEdit(by: who) {
                        Menu(row.assignedRole) {
                            Button("Inherit…") { reviewRole(nil, row: row, item: item) }
                            Divider()
                            ForEach(WorkspaceRole.allCases, id: \.self) { role in
                                Button(role.title + "…") {
                                    reviewRole(role, row: row, item: item)
                                }.help(role.explanation)
                            }
                        }.fixedSize().focused($focus, equals: .principal(row.id))
                            .accessibilityLabel("Role for \(row.name) on \(item.name)")
                            .accessibilityValue(row.assignedRole)
                    } else { Text(row.id == 1 ? "Owner" : "You").foregroundStyle(.secondary) }
                }
            }
        } header: { Text("People and groups") } footer: {
            Text("Inherit removes the explicit role. None blocks ordinary inherited access here. Other grants can still apply.")
        }
    }

    private func matching(_ rows: [AccessPanel.Principal]) -> [AccessPanel.Principal] {
        let term = query.trimmingCharacters(in: .whitespacesAndNewlines)
        return term.isEmpty ? rows : rows.filter { $0.name.localizedStandardContains(term) }
    }

    private func reviewRole(_ role: WorkspaceRole?, row: AccessPanel.Principal, item: Place) {
        let title = role?.title ?? "Inherit"
        let consequence = role?.explanation ?? "Remove the explicit role here. Access will depend on other grants."
        let details = "Current role here is \(row.assignedRole). " + consequence +
            " Other grants and ancestor Admins can still apply. Machine access stays separate."
        review = Review(title: "Set \(row.name) to \(title) on \(item.name)?", description: details,
            action: "Set " + title, command: Command(op: role == nil ? "inherit" : "grant",
                id: item.id, subject: row.id, role: role?.rawValue), destructive: role == WorkspaceRole.none)
    }

    @ViewBuilder private func directory(_ panel: AccessPanel) -> some View {
        Section {
            TextField("Find people or groups", text: $query)
            let people = matching(panel.people)
            if people.isEmpty { Text(panel.people.isEmpty ? "No people in this workspace." : "No matching people") }
            ForEach(people) { person in
                HStack {
                    VStack(alignment: .leading, spacing: 4) {
                        Label(person.name, systemImage: "person").font(.headline)
                        Text(person.id == 1 ? "Owner" : person.blocked ? "Blocked" :
                                person.work ? "Machine access granted" : "No machine access")
                            .foregroundStyle(person.work && person.id != 1 ? Color.orange : Color.secondary)
                        let groups = panel.groups.filter { $0.members.contains(person.id) }
                        if !groups.isEmpty {
                            Text("Groups · " + groups.map(\.name).joined(separator: ", ")).font(.callout)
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
                                        command: Command(op: "work", subject: person.id, flag: !person.work),
                                        destructive: person.work)
                                }
                                Divider()
                                Button("Block account…", role: .destructive) {
                                    review = Review(title: "Block \(person.name)?",
                                        description: "This revokes sign-ins, links, terminals and machine access. Unblocking restores item roles only.",
                                        action: "Block", command: Command(op: "block", subject: person.id, flag: true),
                                        destructive: true)
                                }
                            } else {
                                Button("Unblock account") {
                                    change(Command(op: "block", subject: person.id, flag: false))
                                }
                                Button("Remove account…", role: .destructive) { remove(person) }
                            }
                        }.fixedSize().focused($focus, equals: .principal(person.id))
                            .accessibilityLabel("Manage " + person.name)
                    }
                }
            }
        } header: { Text("People") } footer: {
            Text("Machine access applies across the workspace wherever this person has Participant access or higher. A shell runs with the server account’s permissions and can reach other projects and credentials.")
        }
        Section("Groups") {
            HStack {
                TextField("New group", text: $groupName).focused($focus, equals: .newGroup)
                Button("Create") {
                    let name = groupName
                    perform {
                        try await editor.change(Command(op: "group", name: name))
                        groupName = ""
                        focus = .newGroup
                    }
                }.disabled(groupName.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
            }
            let groups = matching(panel.groups)
            if groups.isEmpty { Text(panel.groups.isEmpty ? "No groups yet." : "No matching groups") }
            ForEach(groups) { group in
                DisclosureGroup {
                    ForEach(panel.people) { person in
                        Toggle(isOn: Binding(get: { group.members.contains(person.id) }, set: { member in
                            let action = member ? "Add" : "Remove"
                            let direction = member ? "to" : "from"
                            review = Review(title: "\(action) \(person.name) \(direction) \(group.name)?",
                                description: "This can change access to every item shared with this group. Direct roles and other group grants remain.",
                                action: action, command: Command(op: "member", id: group.id, subject: person.id, flag: member),
                                destructive: !member)
                        })) { Text(verbatim: person.name) }
                        .focused($focus, equals: .member(group.id, person.id))
                        .accessibilityLabel("\(person.name) in \(group.name)")
                    }
                    if group.members.isEmpty {
                        Button("Remove group…", role: .destructive) { remove(group) }
                    }
                } label: {
                    let count = group.members.count
                    Label("\(group.name) · \(count.formatted()) " + (count == 1 ? "member" : "members"), systemImage: "person.3")
                        .monospacedDigit()
                }
            }
        }
    }

    private func remove(_ entry: AccessPanel.Principal) {
        review = Review(title: "Permanently remove \(entry.name)?",
            description: "This removes memberships and explicit roles, which may change inherited access. Historical messages keep their author. This cannot be undone.",
            action: "Remove", command: Command(op: "retire", subject: entry.id, name: entry.name, kind: entry.isGroup ? "group" : "person"),
            destructive: true)
    }

    private func failed(_ error: Error) {
        if case ClientError.expired = error { store.refresh() }
        guard !(error is CancellationError) else { return }
        failure = editor.panel == nil ? "Could not load access. Reload access to try again." :
            "Could not confirm the access change. Reload access to check current permissions."
    }

    private func perform(_ operation: @escaping @MainActor () async throws -> Void) {
        guard allowed, !editor.busy, !store.reviewingClose, store.offline == nil,
              navigation?.working != true else { return }
        failure = nil
        navigation?.working = true
        Task {
            defer {
                navigation?.working = false
                store.refresh()
            }
            do { try await operation() }
            catch { failed(error) }
        }
    }

    private func change(_ command: Command) {
        perform {
            defer { restoreFocus(after: command) }
            try await editor.change(command)
        }
    }

    private func restoreFocus(after command: Command) {
        guard allowed, let id = command.subject, let panel = editor.panel, panel.entry(id) != nil else {
            focus = .reload
            return
        }
        if command.op == "member", let group = command.id, panel.entry(group) != nil {
            focus = .member(group, id)
        } else if command.op != "withdraw" {
            focus = .principal(id)
        } else {
            focus = .reload
        }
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
