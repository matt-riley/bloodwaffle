import SwiftUI
import WaffleCore

struct AccountView: View {
    let store: WorkspaceStore
    @Environment(\.settingsNavigation) private var navigation
    @State private var name = ""
    @State private var original = ""
    @State private var devices: [AccountDevice] = []
    @State private var issued: IssuedLink?
    @State private var failure: String?
    @State private var revoke: AccountDevice?
    @State private var signOut: SignOut?

    private enum SignOut: String {
        case device = "Sign out", all = "Sign out on all devices"
    }

    var body: some View {
        VStack {
            Form {
                Section {
                    LabeledContent("Server", value: store.api.origin)
                    HStack {
                        TextField("Display name", text: $name)
                        Button("Save name") { saveProfile() }
                            .disabled(name == original || name.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
                    }
                } footer: {
                    Text("Your name appears in shared items and on future messages.")
                }
                Section("Devices and sign-in links") {
                    ForEach(devices) { device in
                        HStack(spacing: 10) {
                            Image(systemName: device.pending ? "key" : "desktopcomputer")
                            VStack(alignment: .leading, spacing: 4) {
                                Text(verbatim: (device.pending ? "Unused sign-in link for " : "") +
                                     (device.name.isEmpty ? "Signed-in device" : device.name) + (device.current ? " · This device" : ""))
                                    .font(.headline)
                                if device.created != 0 { Text("Signed in " + date(device.created)).font(.caption) }
                                Text("Expires " + date(device.expires)).font(.caption).foregroundStyle(.secondary)
                            }.monospacedDigit()
                            Spacer()
                            if !device.current {
                                Button(device.pending ? "Revoke link…" : "Sign out device…", role: .destructive) { revoke = device }
                                    .accessibilityLabel((device.pending ? "Revoke link" : "Sign out device") + " · " + device.name)
                            }
                        }
                    }
                    HStack {
                        Button("Sign in on another device…", systemImage: "link") {
                            perform(.link)
                        }
                        Spacer()
                        Button("Reload devices") { perform(.reload) }
                    }
                }
                Section {
                    HStack {
                        Button("Sign out…") { reviewSignOut(.device) }.fixtureTarget("signOut")
                        Spacer()
                        Button("Sign out on all devices…", role: .destructive) { reviewSignOut(.all) }
                    }
                } footer: {
                    Text("Finish edits and send or discard drafts in the affected windows first. Signing out clears saved conversation drafts for this identity.")
                }
            }.formStyle(.grouped)
            if let failure {
                Text(failure).foregroundStyle(.red).fixedSize(horizontal: false, vertical: true).padding(.horizontal)
                    .fixtureTarget("accountError")
            }
        }
        .onAppear { original = store.snapshot?.name ?? ""; name = original; perform(.reload) }
        .onChange(of: name != original) { _, dirty in navigation?.dirty = dirty }
        .onChange(of: navigation?.saveRequest) { saveProfile() }
        .disabled(store.busy || store.offline != nil)
        .sheet(item: $issued) { CopyLinkSheet(issued: $0) }
        .alert(revoke?.pending == true ? "Revoke this unused link?" : "Sign out this device?",
               isPresented: Binding(get: { revoke != nil }, set: { if !$0 { revoke = nil } }), presenting: revoke) { device in
            Button("Cancel", role: .cancel) {}
            Button(device.pending ? "Revoke link" : "Sign out device", role: .destructive) {
                perform(.revoke(device))
            }
        } message: { device in
            Text(device.pending ? "The link will no longer work." :
                 "This ends the device’s session, its terminals and active turns. Unsent work on that device may be lost.")
        }
        .alert((signOut?.rawValue ?? "Sign out") + "?",
               isPresented: Binding(get: { signOut != nil }, set: { if !$0 { signOut = nil } }), presenting: signOut) { action in
            Button("Cancel", role: .cancel) {}
            Button(action.rawValue, role: .destructive) {
                perform(.signOut(everywhere: action == .all))
            }
        } message: { action in
            Text(action == .all ?
                 "End all sessions, terminals and active agent turns for this account and revoke unused sign-in links. Work on other devices may be lost." :
                 "End this device session and its terminals. Agent turns already running continue. Other devices stay signed in.")
        }
    }

    private func saveProfile() {
        let value = name.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !value.isEmpty else {
            failure = "Enter a display name to save changes."
            navigation?.finishSave(success: false)
            return
        }
        perform(.profile(value))
    }

    // Explain the block before offering a destructive confirmation. The
    // store checks every affected window again when the user confirms.
    private func reviewSignOut(_ action: SignOut) {
        do {
            try store.checkSignOut(everywhere: action == .all)
            signOut = action
        } catch { failure = error.localizedDescription }
    }

    private func date(_ milliseconds: UInt64) -> String {
        Date(timeIntervalSince1970: Double(milliseconds) / 1000).formatted()
    }

    private func perform(_ action: WorkspaceStore.AccountAction) {
        guard let task = store.accountAction(action) else {
            navigation?.finishSave(success: false)
            return
        }
        failure = nil
        Task {
            do {
                let result = try await task.value
                guard !store.closed, let state = store.snapshot else { return }
                if case .profile(let saved) = action {
                    original = saved
                    name = saved
                    navigation?.finishSave(success: true)
                }
                if let current = result.devices { devices = current }
                if let link = result.link { issued = IssuedLink(link: link, target: state.name) }
                if result.warning != nil {
                    failure = "Could not refresh the devices list. Reload devices to check their status."
                }
            } catch {
                switch action {
                case .profile:
                    failure = "Could not save your name. Check your name and try again."
                    navigation?.finishSave(success: false)
                case .reload: failure = "Could not load devices. Reload devices to try again."
                case .revoke: failure = "Could not confirm the device change. Reload devices to check its status."
                case .link: failure = "Could not create a sign-in link. Reload devices to check for unused links."
                case .signOut: failure = error.localizedDescription
                }
            }
        }
    }
}

struct JoinWorkspace: View {
    let store: WorkspaceStore
    @State private var input = ""
    @State private var name = ""
    @State private var existing = false
    @State private var connecting = false
    @State private var failure: String?
    @FocusState private var linkFocused: Bool
    @Environment(\.dismiss) private var dismiss

    private var link: WorkspaceLink? { try? WorkspaceLink(input) }
    private var canAccept: Bool {
        link?.kind == .invite && link?.origin == store.api.origin && store.snapshot != nil &&
        !store.closed && store.offline == nil && !store.editing
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 13) {
            Text("Open a workspace").font(.system(size: 24, weight: .bold)).accessibilityAddTraits(.isHeader)
            Text("Discuss work with your team and supervise a coding agent.")
            VStack(alignment: .leading, spacing: 5) {
                Text("Invitation or one-use sign-in link")
                SecureField("Invitation or one-use sign-in link", text: $input)
                    .labelsHidden().textFieldStyle(.roundedBorder).focused($linkFocused)
            }
            if let link {
                Label(link.origin, systemImage: link.local ? "desktopcomputer" : "network")
                    .font(.headline).textSelection(.enabled)
                if link.kind == .invite {
                    if canAccept {
                        Toggle("Accept as \(store.snapshot?.name ?? "") on this server", isOn: $existing)
                    }
                    if !existing || !canAccept {
                        LabeledContent("Display name") {
                            TextField("Display name", text: $name).labelsHidden()
                        }
                        Text("Create a new account for the shared item. It opens in a separate window.")
                    } else { Text("Add the shared item to this account and open it here.") }
                } else {
                    Text("Sign in as the account named by the link. This creates a separate device session in a new window.")
                }
                Text("Check the server address before continuing. Only use a link from someone you trust.")
                    .foregroundStyle(.secondary)
            } else if !input.isEmpty {
                Text("Use the full HTTPS link, or an HTTP link to localhost or 127.0.0.1 with a port.").foregroundStyle(.orange)
            }
            if let failure {
                Label(failure, systemImage: "exclamationmark.triangle").foregroundStyle(Reading.danger)
            }
            HStack {
                if connecting { ProgressView().controlSize(.small) }
                Spacer()
                Button("Cancel") { input = ""; dismiss() }.keyboardShortcut(.cancelAction)
                Button(link?.kind == .invite ? "Accept Invitation" : "Sign In") {
                    if let link { connect(link) }
                }.buttonStyle(.borderedProminent).keyboardShortcut(.defaultAction)
                .disabled(link == nil || link?.kind == .invite && !(existing && canAccept) &&
                    name.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
            }
        }
        .onAppear { linkFocused = true }
        .onChange(of: failure) { _, message in
            if let message { AccessibilityNotification.Announcement(message).post() }
        }
        .onChange(of: input) { existing = false; failure = nil }
        .disabled(connecting).interactiveDismissDisabled(connecting)
        .frame(width: 440).fixedSize(horizontal: false, vertical: true).padding(20)
    }

    private func connect(_ link: WorkspaceLink) {
        guard !connecting, let open = store.openConnection else { return }
        connecting = true
        failure = nil
        let accepting = canAccept && existing
        Task {
            defer { connecting = false }
            do {
                if accepting {
                    let id = try await store.api.accept(link)
                    input = ""
                    dismiss()
                    store.openAccepted(id)
                } else {
                    let result = try await WorkspaceAPI.connect(link, name: name)
                    input = ""
                    dismiss()
                    open(result)
                }
            } catch ClientError.expired {
                if accepting { store.refresh() }
                failure = accepting ? ClientError.expired.localizedDescription :
                    "This sign-in link is no longer usable. Ask for a new link."
            } catch ClientError.rejected(let reason) {
                failure = reason + " Check the account and server, or ask for a new link."
            } catch { failure = error.localizedDescription }
        }
    }
}
