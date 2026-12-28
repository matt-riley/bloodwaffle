import SwiftUI

// Presented by the owning workspace so a second window cannot redirect a save.
struct SettingsView: View {
    let store: WorkspaceStore
    let initial: SettingsPage
    @State private var page: SettingsPage
    @State private var scope: UInt64
    @State private var dirty = false
    @State private var discard = false
    @Environment(\.dismiss) private var dismiss

    init(store: WorkspaceStore, initial: SettingsPage) {
        self.store = store
        self.initial = initial
        _page = State(initialValue: initial)
        let place = store.detail?.current
        _scope = State(initialValue: place?.canWrite == true ? store.selection : store.detail?.space?.id ?? 1)
    }

    private var scopes: [Place] {
        guard let state = store.snapshot else { return [] }
        var scopes: [Place] = []
        var id = store.selection
        while let item = state.rows.first(where: { $0.id == id }) {
            if item.canWrite { scopes.append(item) }
            id = item.parent
        }
        return scopes
    }

    var body: some View {
        VStack(spacing: 0) {
            if page == .add {
                ProviderForm(store: store) {
                    if initial == .add { dismiss() }
                    else { page = .providers }
                }
            } else {
                HStack {
                    Text("Settings").font(.title2.bold())
                    Spacer()
                    Picker("Section", selection: $page) {
                        ForEach([SettingsPage.providers, .defaults, .tools]) { tab in
                            Text(tab.rawValue).tag(tab)
                        }
                    }
                    .labelsHidden().pickerStyle(.segmented).fixedSize()
                    .disabled(dirty || store.busy)
                }.padding()
                Divider()
                if page == .providers {
                    ProviderList(store: store, add: { page = .add })
                } else {
                    Picker("Applies to", selection: $scope) {
                        ForEach(scopes) { place in
                            Label(place.name, systemImage: place.icon).tag(place.id)
                        }
                    }
                    .disabled(dirty || store.busy).padding(.horizontal, 20).padding(.top, 14)
                    if let place = scopes.first(where: { $0.id == scope }) {
                        AgentEditor(store: store, place: place, page: page, dirty: $dirty)
                            .id("\(scope)-\(page.rawValue)")
                    } else {
                        ContentUnavailableView("Settings unavailable", systemImage: "lock")
                    }
                }
                Divider()
                HStack {
                    Spacer()
                    Button("Done") {
                        if dirty { discard = true } else { dismiss() }
                    }.keyboardShortcut(.cancelAction).disabled(store.busy)
                }.padding(14)
            }
        }
        .frame(width: 570, height: 610)
        .interactiveDismissDisabled(dirty || store.busy || page == .add)
        .confirmationDialog("Discard unsaved changes?", isPresented: $discard, titleVisibility: .visible) {
            Button("Discard changes", role: .destructive) { dismiss() }
            Button("Keep editing", role: .cancel) {}
        }
    }
}
