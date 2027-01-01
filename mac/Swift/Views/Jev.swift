import SwiftUI
import WaffleCore

struct JevSettings: View {
    let store: WorkspaceStore
    let state: Snapshot
    let access: JevAccess
    @State private var failure: String?

    var body: some View {
        Section("TypeSafe · Ask Jev") {
            Text(verbatim: state.folder).textSelection(.enabled)
            LabeledContent("Model", value: access.model)
            Text("https://api.typesafe.ai/v1/systemone").textSelection(.enabled)
            Text(access.configured ? "Dedicated key configured" : "Set TYPESAFE_API_KEY on the server and restart.")
            if !access.trusted { Text("Trust the project folder in settings first.") }
            Text("Each direct batch requires Send once and may incur charges. Only the displayed state and questions are sent. Answers and usage remain in machine activity. Tool answers also return to the coding model.")
                .font(.callout).foregroundStyle(.secondary)
            if let failure { Text(failure).foregroundStyle(.red) }
            if state.current?.kind == "session" {
                Button(access.disabled ? "Inherit project access" : "Disable for this session") {
                    save(JevPolicy(direct: false, disabled: !access.disabled))
                }
            } else {
                Button(access.directGrant ? "Disable direct questions" : "Enable direct questions for this project") {
                    save(JevPolicy(direct: !access.directGrant, disabled: false))
                }
                .disabled(!access.directGrant && (!access.configured || !access.trusted))
            }
        }
    }

    private func save(_ policy: JevPolicy) {
        var command = Command(op: "jev-settings", id: state.selected, name: access.model, folder: state.folder)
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
