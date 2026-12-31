import SwiftUI
import WaffleCore

// The review holds only choices against an immutable snapshot. Cancel can
// always return to the original AppKit buffer, including its undo history.
struct MergeReview: View {
    let store: WorkspaceStore
    @Environment(\.dismiss) private var dismiss
    @State private var review: FileReview
    @State private var comparison: (id: UUID, plan: ThreeWayMerge)?
    private var plan: ThreeWayMerge? { comparison?.id == review.id ? comparison?.plan : nil }
    @State private var index = 0
    @State private var choices: [Int: ThreeWayMerge.Choice] = [:]
    @State private var applying = false
    @State private var failed = false

    init(store: WorkspaceStore, review: FileReview) {
        self.store = store
        _review = State(initialValue: review)
    }

    var body: some View {
        VStack(spacing: 0) {
            HStack(spacing: 10) {
                Image(systemName: review.merging ? "arrow.triangle.merge" : "doc.text.magnifyingglass")
                    .foregroundStyle(.secondary)
                Text(review.merging ? "Merge Changes" : "Review Changes").font(.headline)
                Text(verbatim: review.disk.path).lineLimit(1).truncationMode(.middle).foregroundStyle(.secondary)
                Spacer()
                if let plan, !plan.changes.isEmpty { navigation(plan) }
            }.padding(16)
            Divider()
            PendingToolReview(store: store)
            if !review.current || failed || !store.canWatch(review.disk) {
                HStack {
                    Label(review.tab.diskIssue ?? (review.current
                          ? "Couldn’t verify this version. Your draft is unchanged."
                          : "This comparison is out of date. Your draft is unchanged."),
                          systemImage: "exclamationmark.triangle").foregroundStyle(.orange)
                    Spacer()
                    Button("Refresh Review") { refresh() }.disabled(!store.canWatch(review.disk))
                        .help("Keep choices for unchanged sections and compare the latest file.")
                }.padding(12)
                Divider()
            }
            if let plan {
                if plan.changes.indices.contains(index) {
                    comparison(plan.changes[index])
                    if review.merging {
                        Divider()
                        preview(plan, jumpID: plan.changes[index].jumpID)
                    }
                } else {
                    ContentUnavailableView("No text differences", systemImage: "equal")
                }
                Divider()
                footer(plan)
            } else {
                ProgressView("Comparing versions…").frame(maxWidth: .infinity, maxHeight: .infinity)
                Button("Cancel") { dismiss() }.keyboardShortcut(.cancelAction).padding()
            }
        }
        .id(review.id)
        .frame(minWidth: min(1040, max(720, (NSScreen.main?.visibleFrame.width ?? 1140) - 100)),
               minHeight: review.merging ? 530 : 320,
               idealHeight: review.merging ? 620 : 470)
        .disabled(applying)
        .interactiveDismissDisabled()
        .task(id: review.id) {
            let original = review.original, mine = review.mine, disk = review.disk.text
            let job = Task.detached(priority: .userInitiated) {
                ThreeWayMerge(base: original, mine: mine, disk: disk)
            }
            let result = await job.value
            guard !Task.isCancelled else { return }
            choices = comparison.map { result.retained(choices, from: $0.plan) } ?? [:]
            comparison = (review.id, result)
            index = result.unresolved(choices).first ?? 0
        }
    }

    private func navigation(_ plan: ThreeWayMerge) -> some View {
        HStack(spacing: 8) {
            Button { index -= 1 } label: { Image(systemName: "chevron.left") }
                .accessibilityLabel("Previous change").disabled(index == 0)
            Text("Change \(index + 1) of \(plan.changes.count)").monospacedDigit()
                .accessibilityValue(review.merging ? "\(plan.unresolved(choices).count) unresolved" : "")
            Button { index += 1 } label: { Image(systemName: "chevron.right") }
                .accessibilityLabel("Next change").disabled(index + 1 == plan.changes.count)
        }
    }

    private func comparison(_ change: ThreeWayMerge.Change) -> some View {
        let selected = choices[index] ?? change.automatic
        return VStack(spacing: 10) {
            HStack {
                Text("Original line \(change.line)").foregroundStyle(.secondary)
                Spacer()
                if review.merging {
                    if change.automatic == nil {
                        if selected == nil {
                            Label("Choose a resolution", systemImage: "exclamationmark.triangle").foregroundStyle(.orange)
                        } else { Label("Resolved", systemImage: "checkmark.circle").foregroundStyle(.green) }
                    } else if choices[index] == nil {
                        Label("Merged automatically", systemImage: "checkmark.circle").foregroundStyle(.secondary)
                    } else {
                        Button("Reset to Automatic") { choices[index] = nil }.buttonStyle(.link)
                    }
                }
            }
            HStack(spacing: 10) {
                version(review.merging ? "Original" : "Before", text: review.original, range: change.originalRange,
                        selected: selected == .base, jumpID: change.jumpID)
                if review.merging {
                    version("Your draft", text: review.mine, range: change.mineRange,
                            selected: selected == .mine || selected == .both, jumpID: change.jumpID)
                }
                version("On disk", text: review.disk.text, range: change.diskRange,
                        selected: review.merging && (selected == .disk || selected == .both), jumpID: change.jumpID)
            }
            if review.merging {
                HStack(spacing: 8) {
                    ForEach(ThreeWayMerge.Choice.allCases, id: \.self) { option in
                        Button { choices[index] = option } label: {
                            HStack(spacing: 5) {
                                if selected == option { Image(systemName: "checkmark") }
                                Text(option.rawValue)
                            }
                        }
                        .accessibilityLabel(option.rawValue)
                        .accessibilityValue(selected == option ? "Selected" : "")
                        .disabled(option == .both && (change.mine.isEmpty || change.disk.isEmpty ||
                                    change.mine.utf8.elementsEqual(change.disk.utf8)))
                    }
                }
            }
        }.padding(14).frame(maxHeight: .infinity)
    }

    private func version(_ title: String, text: String, range: NSRange, selected: Bool, jumpID: UUID) -> some View {
        VStack(alignment: .leading, spacing: 0) {
            HStack {
                Text(title).font(.callout.bold())
                if selected { Image(systemName: "checkmark").accessibilityLabel("Selected") }
                Spacer()
                if range.length == 0 && !text.isEmpty {
                    Text("No lines here").font(.caption).foregroundStyle(.secondary)
                } else if NSMaxRange(range) == text.utf16.count && !text.isEmpty && text.utf8.last != 10 {
                    Text("No final newline").font(.caption).foregroundStyle(.secondary)
                }
            }
            .padding(.horizontal, 10).frame(height: 28)
            .background(selected ? Color.accentColor.opacity(0.15) : Color.secondary.opacity(0.07))
            Divider()
            if text.isEmpty {
                Text("No lines").foregroundStyle(.secondary)
                    .frame(maxWidth: .infinity, maxHeight: .infinity)
            } else {
                EditorTextView(text: .constant(text), vim: false, mode: .constant(""),
                               focusOnOpen: false, path: review.disk.path, readOnly: true,
                               jump: SourceJump(range: range, id: jumpID), focusOnJump: false)
            }
        }.frame(maxWidth: .infinity, maxHeight: .infinity)
            .clipShape(RoundedRectangle(cornerRadius: 7))
            .overlay(RoundedRectangle(cornerRadius: 7)
                .stroke(selected ? Color.accentColor : Color.secondary.opacity(0.26)))
    }

    private func preview(_ plan: ThreeWayMerge, jumpID: UUID) -> some View {
        let preview = plan.preview(choices, at: index)
        return VStack(alignment: .leading, spacing: 6) {
            HStack {
                Text("Merge preview").bold()
                Spacer()
                if !plan.unresolved(choices).isEmpty {
                    Text("Unresolved changes show your draft.").foregroundStyle(.secondary)
                }
            }.padding(.horizontal, 14).padding(.top, 10)
            EditorTextView(text: .constant(preview.text), vim: false, mode: .constant(""),
                           focusOnOpen: false, path: review.disk.path, readOnly: true,
                           jump: SourceJump(range: preview.range, id: jumpID), focusOnJump: false)
        }.frame(maxHeight: .infinity)
    }

    private func footer(_ plan: ThreeWayMerge) -> some View {
        let remaining = plan.unresolved(choices)
        return HStack(spacing: 12) {
            if review.merging {
                if let first = remaining.first {
                    Button("\(remaining.count) unresolved") { index = remaining.first { $0 > index } ?? first }
                        .help("Jump to the next unresolved change")
                } else {
                    Label("All changes resolved", systemImage: "checkmark.circle").foregroundStyle(Reading.pass)
                        .help("Apply to your draft, then edit or save with ⌘S.")
                }
                Spacer()
                Button("Cancel") { dismiss() }.keyboardShortcut(.cancelAction)
                Button("Apply Merge") {
                    applying = true
                    Task {
                        let applied = await review.tab.applyMerge(review, plan: plan, choices: choices, store: store)
                        applying = false
                        if applied { dismiss() } else { failed = true }
                    }
                }.keyboardShortcut(.defaultAction)
                    .disabled(!remaining.isEmpty || !review.current || !store.canSave(review.disk))
            } else {
                Spacer()
                Button("Done") {
                    if review.current { review.tab.dismissUpdate() }
                    dismiss()
                }.keyboardShortcut(.defaultAction)
            }
        }.padding(14)
    }

    private func refresh() {
        applying = true
        Task {
            defer { applying = false }
            guard await review.tab.checkDisk(store) else { return }
            guard let next = review.tab.review else { dismiss(); return }
            if !review.merging || !next.merging ||
                !review.original.utf8.elementsEqual(next.original.utf8) ||
                !review.mine.utf8.elementsEqual(next.mine.utf8) {
                choices.removeAll()
            }
            failed = false
            review = next
        }
    }
}
