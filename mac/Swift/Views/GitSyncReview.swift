import SwiftUI
import WaffleCore

struct GitSyncReview: View {
    let request: GitSyncRequest
    let submit: (GitSyncRequest) -> Void
    @Environment(\.dismiss) private var dismiss
    @State private var name = ""
    @State private var address = ""
    @FocusState private var editingName: Bool
    @FocusState private var cancelFocused: Bool

    private var plan: GitSyncRequest {
        var updated = request
        updated.name = name
        updated.address = address
        return updated
    }
    private var state: GitSyncState { request.state }
    private var destructive: Bool { if case .delete = request.action { true } else { false } }
    private var adding: Bool { if case .addRemote = request.action { true } else { false } }

    var body: some View {
        VStack(alignment: .leading, spacing: 14) {
            Text(request.action.title).font(.title2.bold())
            Text(verbatim: state.snapshot.root).foregroundStyle(.secondary).lineLimit(2)
                .truncationMode(.middle).textSelection(.enabled)
            Divider()
            description
            if request.action.needsName || adding {
                TextField(adding ? "Remote name" : "Local branch name", text: $name)
                    .textFieldStyle(.roundedBorder).focused($editingName)
                if adding {
                    TextField("Git URL or absolute path", text: $address).textFieldStyle(.roundedBorder)
                        .autocorrectionDisabled()
                    if GitSyncRepository.endpoint(address)?.insecure == true { insecureWarning }
                }
                if let issue = plan.nameIssue, !name.isEmpty, adding ? !address.isEmpty : name != request.name {
                    Text(issue).font(.callout).foregroundStyle(.orange)
                }
            }
            HStack {
                Spacer()
                Button("Cancel") { dismiss() }.keyboardShortcut(.cancelAction).focused($cancelFocused)
                if destructive {
                    Button(request.action.title, role: .destructive) { submit(plan) }
                } else {
                    Button(request.action.title) { submit(plan) }
                        .buttonStyle(.borderedProminent)
                        .disabled(plan.nameIssue != nil)
                }
            }
        }
        .padding(20).frame(width: 540)
        .onAppear {
            name = request.name
            editingName = request.action.needsName || adding
            cancelFocused = !editingName
        }
    }

    @ViewBuilder private var description: some View {
        let local = state.snapshot
        switch request.action {
        case .addRemote:
            Text("Save this remote in the local repository. Fetch when you’re ready to connect.")
            Text("Use a credential helper or SSH agent for authentication.").foregroundStyle(.secondary)
        case .create:
            Label(local.destination, systemImage: "arrow.triangle.branch").font(.headline)
            Text("Start at \(local.head.prefix(8)) and keep your staged and unstaged changes.")
        case .switchTo(let branch):
            route(from: local.destination, to: branch.display)
            Text("Update project files to match commit \(branch.oid.prefix(8)).")
        case .checkout(let branch):
            Label(branch.display, systemImage: "cloud").font(.headline)
            Text("Create a local tracking branch at \(branch.oid.prefix(8)) and switch to it.")
        case .rename(let branch):
            Label(branch.display, systemImage: "arrow.triangle.branch").font(.headline)
            Text("Rename the local branch. Its existing upstream and remote branch keep their names.")
        case .delete(let branch):
            Label(branch.display, systemImage: "arrow.triangle.branch").font(.headline)
            Text("Delete this local branch at \(branch.oid.prefix(8)) if it is fully merged. The remote branch stays intact.")
        case .track(let branch):
            route(from: local.destination, to: branch.display)
            Text("Use this upstream for future pulls and pushes. Your project files stay unchanged.")
        case .pull(let remote):
            if let transfer = request.transfer, let tip = transfer.tip {
                route(from: transfer.target.display, to: local.branch)
                endpoint(remote.fetch)
                Text("Fast-forward from \(local.head.prefix(8)) to \(tip.prefix(8)) and update project files.")
                commits("Incoming commits", transfer)
            } else {
                Text("Fetch the upstream branch and review any incoming commits before updating files.")
                endpoint(remote.fetch)
            }
        case .push(let remote):
            if let transfer = request.transfer {
                route(from: local.branch, to: transfer.target.display)
                endpoint(remote.push)
                Text("Send commit \(local.head.prefix(8)) and its history to this remote. Git will reject a non-fast-forward update.")
                if remote.separatePush {
                    Label("The push address differs from the fetch address. Check this destination before sending.",
                          systemImage: "exclamationmark.triangle").foregroundStyle(.orange)
                } else if state.upstream == nil {
                    Text("This will also set \(transfer.target.display) as the upstream.").foregroundStyle(.secondary)
                }
                if transfer.tip == nil {
                    Text("No fetched tip for this destination. The list shows local history.").foregroundStyle(.secondary)
                }
                commits(transfer.tip == nil ? "Branch history" : "Outgoing since last fetch", transfer)
            }
        case .fetch(let remote):
            Text("Fetch branches from this remote and update the local tracking refs.")
            endpoint(remote.fetch)
        }
    }

    private func route(from: String, to: String) -> some View {
        HStack {
            Text(verbatim: from)
            Image(systemName: "arrow.right").foregroundStyle(.secondary)
            Text(verbatim: to)
        }.font(.headline).textSelection(.enabled)
    }

    private var insecureWarning: some View {
        Label("This transfer is unencrypted. Use HTTPS or SSH to protect the connection.",
              systemImage: "exclamationmark.triangle").foregroundStyle(.orange)
    }

    @ViewBuilder private func endpoint(_ endpoint: GitRemote.Endpoint?) -> some View {
        Text(verbatim: endpoint?.label ?? "").textSelection(.enabled).foregroundStyle(.secondary)
        if endpoint?.insecure == true { insecureWarning }
    }

    private func commits(_ title: String, _ transfer: GitSyncRequest.Transfer) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            Text("\(title) (\(transfer.count))").font(.headline)
            if !transfer.subjects.isEmpty {
                ScrollView {
                    VStack(alignment: .leading, spacing: 6) {
                        ForEach(transfer.subjects.indices, id: \.self) { index in
                            Text(verbatim: transfer.subjects[index]).font(.system(.callout, design: .monospaced))
                                .textSelection(.enabled)
                        }
                    }.frame(maxWidth: .infinity, alignment: .leading)
                }.frame(maxHeight: 155)
                if transfer.count > transfer.subjects.count {
                    Text("Showing the latest \(transfer.subjects.count) commits.").font(.caption).foregroundStyle(.secondary)
                }
            }
        }
    }
}
