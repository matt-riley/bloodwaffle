import SwiftUI
import WaffleCore

enum JevCategory: String, CaseIterable {
    case skills, failure, claims, context

    var title: String {
        switch self {
        case .skills: "Skill ranking"
        case .failure: "Failure triage"
        case .claims: "Completion claims"
        case .context: "Context ranking"
        }
    }

    var disclosure: String {
        switch self {
        case .skills: "When matching skills, send up to 1,024 bytes of your task and 2–30 skill names and descriptions. Ask which fits best."
        case .failure: "After a failed local check, send its family, exit category, revision status and up to 2,000 bytes of diagnostic text. Ask for the likely cause."
        case .claims: "When checking a completion claim, send up to 2,048 bytes of the passage and its evidence status. Ask about a pass, a verification gap and remote success."
        case .context: "When selecting context, send up to 1,024 bytes of your task and 2–8 observation IDs and descriptions. Ask which observations are relevant."
        }
    }

    static func labels(_ categories: [String]) -> String {
        categories.compactMap { Self(rawValue: $0)?.title }.joined(separator: ", ")
    }
}

struct JevSettings: View {
    let store: WorkspaceStore
    let state: Snapshot
    let access: JevAccess
    @State private var policy: JevPolicy
    @State private var failure: String?

    init(store: WorkspaceStore, state: Snapshot, access: JevAccess) {
        self.store = store
        self.state = state
        self.access = access
        _policy = State(initialValue: JevPolicy(direct: access.directGrant, disabled: access.disabled,
            specialist: access.specialistGrant == true && access.available?.contains("specialist") == true,
            categories: (access.grants ?? []).filter { access.available?.contains($0) == true }))
    }

    private var summary: String {
        var labels = [String]()
        if access.direct { labels.append("Direct questions") }
        if access.specialist == true { labels.append("Specialist actions") }
        let categories = JevCategory.labels(access.categories ?? [])
        if !categories.isEmpty { labels.append(categories) }
        return labels.isEmpty ? "Off" : labels.joined(separator: ", ")
    }

    var body: some View {
        Section("TypeSafe · Ask Jev") {
            LabeledContent("Project", value: state.place(access.project)?.name ?? state.folder)
            Text(verbatim: state.folder).textSelection(.enabled)
            LabeledContent("Model", value: access.model)
            Text("https://api.typesafe.ai/v1/systemone").textSelection(.enabled)
            Text(access.configured ? "Dedicated key configured" : "Set TYPESAFE_API_KEY on the server and restart.")
            if !access.trusted { Text("Trust the project folder in settings first.") }
            LabeledContent("Effective access", value: summary)
            Text("Direct and specialist batches require Send once for the exact state and questions. Tool answers also return to the coding model. Each request may incur charges. Machine activity retains advisory results and usage with the session history.")
                .font(.callout).foregroundStyle(.secondary)
            Text("Up to six attempts per turn within run limits. One direct batch, one per reviewed specialist action and up to four automatic judgements, once per category and five seconds total. Automatic judgements apply only to eligible coding turns.")
                .font(.callout).foregroundStyle(.secondary)
            if let failure { Text(failure).foregroundStyle(.red) }
            if state.current?.kind == "session" {
                Button(access.disabled ? "Inherit project access" : "Disable for this session") {
                    save(JevPolicy(direct: false, disabled: !access.disabled))
                }
            } else {
                let ready = access.configured && access.trusted
                Toggle("Enable direct questions for this project", isOn: $policy.direct).disabled(!ready)
                let specialist = access.available?.contains("specialist") == true
                Toggle("Specialist actions", isOn: $policy.specialist).disabled(!ready || !specialist)
                Text(specialist ? "Review the selected scope and exact batch before each send." : "Unavailable on this server.")
                    .font(.callout).foregroundStyle(.secondary)
                Text("Automatic judgements").font(.headline)
                ForEach(JevCategory.allCases, id: \.self) { category in
                    let available = access.available?.contains(category.rawValue) == true
                    Toggle(category.title, isOn: Binding(
                        get: { policy.categories.contains(category.rawValue) },
                        set: { enabled in
                            if enabled { policy.categories.append(category.rawValue) }
                            else { policy.categories.removeAll { $0 == category.rawValue } }
                        })).disabled(!ready || !available)
                    Text(available ? category.disclosure : "Unavailable on this server.")
                        .font(.callout).foregroundStyle(.secondary)
                }
                HStack {
                    Button("Save Jev settings") { save(policy) }.disabled(!ready)
                    if access.directGrant || access.specialistGrant == true || access.grants?.isEmpty == false {
                        Button("Disable Jev") { save(JevPolicy(direct: false, disabled: false)) }
                    }
                }
            }
        }
    }

    private func save(_ policy: JevPolicy) {
        var command = Command(op: "jev-settings", id: state.selected, name: access.model, token: access.stamp, folder: state.folder)
        command.jev = policy
        Task {
            do { try await store.configure(command); failure = nil }
            catch { failure = error.localizedDescription }
        }
    }
}

struct AskJev: View {
    let store: WorkspaceStore
    let session: UInt64
    @State private var editing = false
    @State private var batch = """
    {
      "state": {"symptom": "The test times out before a response arrives."},
      "questions": {
        "plausible": {"type":"noul", "instructions":"Is a network delay plausible?"},
        "cause": {"type":"choice", "instructions":"Which explanation best fits?",
          "criteria":{"slow":"Slow network","unknown":"Insufficient evidence"}},
        "impact": {"type":"score", "instructions":"How severe is the symptom?",
          "criteria":["Cosmetic","Blocking"]}
      }
    }
    """

    var body: some View {
        Button("Ask Jev") { editing = true }
            .sheet(isPresented: $editing) {
                VStack(alignment: .leading, spacing: 12) {
                    Text("Ask Jev").font(.headline)
                    Text("Only this JSON goes to TypeSafe after you review it. The answer stays in machine activity. Your coding draft is unchanged.")
                    TextEditor(text: $batch).font(.system(.body, design: .monospaced))
                        .accessibilityLabel("State and named questions")
                    Text("Up to 8 questions and 32 KiB. Noul estimates yes probability. Choice selects a named option. Score uses ordered levels starting at zero.")
                        .font(.callout).foregroundStyle(.secondary)
                    HStack {
                        Button("Cancel") { editing = false }.keyboardShortcut(.cancelAction)
                        Spacer()
                        Button("Review disclosure") {
                            editing = false
                            Task { await store.askJev(session, batch: batch) }
                        }.disabled(batch.isEmpty || batch.utf8.count > 32768 || store.busy)
                    }
                }.padding().frame(width: 580, height: 480)
            }
    }
}
