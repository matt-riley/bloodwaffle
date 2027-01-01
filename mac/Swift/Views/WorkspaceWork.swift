import SwiftUI
import WaffleCore

struct WorkspaceWork: View {
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.accessibilityReduceTransparency) private var reduceTransparency
    @Bindable var store: WorkspaceStore
    let state: Snapshot
    let place: Place
    let layout: WorkspacePlacement
    // Measure the parent. A maximised terminal with an explicit height can
    // otherwise keep the entire stack at its previous size as a window shrinks.
    let workHeight: CGFloat
    @FocusState private var switchFocused: Bool
    @State private var conversationHeight: CGFloat = 520

    private var paneAnimation: Animation? {
        reduceMotion || reduceTransparency ? nil : .timingCurve(0.2, 0, 0, 1, duration: 0.2)
    }

    private var hasReview: Bool { store.planPane != nil || ((store.showFiles || store.showChanges) && state.canReview) }
    private var hasPane: Bool { store.showingEditor || hasReview }
    private var paneName: String { store.showChanges ? "Changes" : store.planPane == nil ? "Files" : "Plan" }
    private var switching: Bool { hasPane && layout.review == 0 }
    private var showingConversation: Bool { !switching || !store.reviewSelected }
    private var showingReview: Bool { hasReview && !store.showingEditor && (!switching || store.reviewSelected) }
    private var showingEditor: Bool { store.showingEditor && (!switching || store.reviewSelected) }

    private enum Surface { case conversation, review, editor }

    private var surface: Binding<Surface> {
        Binding(get: {
            if switching && !store.reviewSelected { return .conversation }
            if showingEditor { return .editor }
            return showingReview ? .review : .conversation
        }, set: { choice in
            switch choice {
            case .conversation:
                store.switchPane(toReview: false)
                if !switching { store.focusComposer += 1 }
            case .review:
                store.editorSelected = false
                store.switchPane(toReview: true)
            case .editor: store.revealEditor()
            }
        })
    }

    var body: some View {
        let full = store.terminal?.maximised == true
        VStack(spacing: 0) {
            VStack(spacing: 0) {
                if switching || (store.fileEditor != nil && (hasReview || !store.showingEditor)) {
                    Picker("Work surface", selection: surface) {
                        if switching || !hasReview { Text("Conversation").tag(Surface.conversation) }
                        if hasReview { Text(paneName).tag(Surface.review) }
                        if let editor = store.fileEditor {
                            Text(editor.hasChanges ? "Editor · Unsaved" : "Editor").tag(Surface.editor)
                        }
                    }
                    .pickerStyle(.segmented).labelsHidden().focused($switchFocused)
                    .padding(8)
                }
                ZStack(alignment: .leading) {
                    // Keeping this node mounted preserves the transcript, editor
                    // and IME even when Files occupies the entire work area.
                    VStack(spacing: 0) {
                        Conversation(store: store, state: state, place: place)
                            .environment(\.conversationTextSize, store.conversationTextSize)
                            .environment(\.conversationHeight, conversationHeight)
                            .foregroundStyle(Reading.text)
                            .background(Reading.canvas)
                    }
                    .frame(width: layout.conversation)
                    .frame(minHeight: 0, maxHeight: .infinity)
                    .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { conversationHeight = $0 }
                    .opacity(showingConversation ? 1 : 0)
                    .animation(paneAnimation, value: store.reviewSelected)
                    .allowsHitTesting(showingConversation)
                    .disabled(!showingConversation)
                    .accessibilityHidden(!showingConversation)
                    .accessibilityElement(children: .contain)
                    .accessibilityLabel("Conversation")
                    .fixtureTarget(showingConversation ? "conversation" : "hiddenConversation")
                    if hasReview {
                        HStack(spacing: 0) {
                            if !switching { Divider().frame(width: 1) }
                            Group {
                                if let plan = store.planPane {
                                    PlanView(store: store, session: state)
                                        .id(plan.id)
                                        .environment(\.conversationTextSize, store.conversationTextSize)
                                        .fixtureTarget(showingReview ? "plan" : "hiddenPlan")
                                } else if store.showChanges {
                                    ChangesView(store: store, id: state.selected, folder: state.folder)
                                        .id(state.folder.pathBytes)
                                        .environment(\.conversationTextSize, store.conversationTextSize)
                                        .fixtureTarget(showingReview ? "changes" : "hiddenChanges")
                                } else {
                                    ProjectBrowser(store: store, id: state.selected, folder: state.folder)
                                        .id(state.folder.pathBytes)
                                        .fixtureTarget(showingReview ? "files" : "hiddenFiles")
                                }
                            }
                            .frame(width: switching ? layout.work : layout.review)
                            .accessibilityElement(children: .contain)
                            .accessibilityLabel(paneName)
                        }
                        .frame(maxWidth: .infinity, alignment: .trailing)
                        .opacity(showingReview ? 1 : 0)
                        .animation(paneAnimation, value: store.reviewSelected)
                        .allowsHitTesting(showingReview)
                        .disabled(!showingReview)
                        .accessibilityHidden(!showingReview)
                    }
                    // This is the only editor host. Resizing or showing a review
                    // must not replace an NSTextView, its undo stack or marked text.
                    if let editor = store.fileEditor {
                        HStack(spacing: 0) {
                            if !switching { Divider().frame(width: 1) }
                            ProjectFileEditor(store: store, editor: editor, visible: showingEditor)
                                .frame(width: layout.review > 0 ? layout.review : layout.work)
                                .accessibilityElement(children: .contain)
                                .accessibilityLabel("Editor")
                                .fixtureTarget(showingEditor ? "editor" : "hiddenEditor")
                        }
                        .frame(maxWidth: .infinity, alignment: .trailing)
                        .opacity(showingEditor ? 1 : 0)
                        .animation(paneAnimation, value: store.reviewSelected)
                        .allowsHitTesting(showingEditor)
                        .accessibilityHidden(!showingEditor)
                    }
                }
                if !showingConversation { RepeatChecks(store: store, state: state) }
                if !showingConversation, let decision = state.pendingDecision {
                    ApprovalPrompt(store: store, state: state).id(decision.id)
                }
            }
            .frame(minHeight: full ? 0 : 240, maxHeight: full ? 0 : .infinity)
            .clipped().allowsHitTesting(!full).disabled(full).accessibilityHidden(full)
            if let terminal = store.terminal {
                if !full {
                    if terminal.maximumDockHeight(in: workHeight) > 140 {
                        TerminalDivider(session: terminal, height: workHeight)
                    } else { Divider().frame(height: 1) }
                }
                TerminalPane(store: store, session: terminal)
                    .frame(height: terminal.dockHeight(in: workHeight))
                    .id(ObjectIdentifier(terminal))
            }
        }
        .frame(width: layout.work)
        .frame(maxHeight: .infinity)
        .onChange(of: state.pendingDecision?.id ?? state.pendingRequest.map { "request-\($0.id)" }, initial: true) {
            if let review = ToolDecisionReview(state), review.matches(state) {
                AccessibilityNotification.Announcement("Needs you. " + review.question).post()
            } else if let request = state.pendingRequest {
                AccessibilityNotification.Announcement("Needs you. Run request from " + request.name).post()
            }
        }
        .onChange(of: store.reviewSelected) { _, selected in
            let focus = selected ? store.reviewFocus : store.conversationFocus
            if !showingEditor {
                if switching && selected { switchFocused = true }
                focus.restore(store.selection)
            }
            AccessibilityNotification.Announcement(selected ? (showingEditor ? "Editor" : paneName) : "Conversation").post()
        }
        .onChange(of: layout.review) { oldSize, newSize in
            // A resize should keep the active editor visible. Opening Files
            // explicitly at a compact width must still show the new pane.
            if oldSize > 0, newSize == 0, hasPane, !store.showingEditor, store.window?.firstResponder is PromptText {
                store.reviewSelected = false
            }
        }
    }
}

struct PaneDivider: View {
    let title: String
    let width: CGFloat
    let range: ClosedRange<CGFloat>
    let direction: CGFloat
    @Binding var preference: CGFloat
    @State private var start: CGFloat?
    @FocusState private var focused: Bool

    var body: some View {
        Divider()
            .frame(width: 1)
            .overlay {
                Rectangle().fill(focused ? Color.accentColor : .clear)
                    .frame(width: focused ? 3 : 8).contentShape(Rectangle())
                    .gesture(DragGesture(minimumDistance: 1, coordinateSpace: .global)
                        .onChanged { gesture in
                            if start == nil { start = width }
                            resize((start ?? width) + gesture.translation.width * direction)
                        }
                        .onEnded { _ in start = nil })
            }
            .focusable().focused($focused)
            .onKeyPress(.leftArrow) { resize(width - 8 * direction); return .handled }
            .onKeyPress(.rightArrow) { resize(width + 8 * direction); return .handled }
            // A custom adjustable Divider is exported as AXUnknown on Mac.
            // Use the system slider role and the same bounds as drag and keys.
            .accessibilityRepresentation {
                Slider(value: $preference, in: range) {
                    Text("Resize " + title)
                }
                .accessibilityValue("\(Int(width)) points")
            }
    }

    private func resize(_ value: CGFloat) {
        preference = max(range.lowerBound, min(range.upperBound, value))
    }
}
