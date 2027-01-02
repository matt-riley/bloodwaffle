import Foundation

// The command a person chose from a list. The server compares its identity, so
// a project file that appears, changes or goes away cannot take its place.
package struct ChosenCommand: Codable, Equatable, Sendable {
    package let token, command: String
    // The server keeps built-in Review read-only in every mode.
    package let inspects: Bool

    package init?(_ item: PromptSuggestion) {
        guard item.kind == "template", let command = item.command, !command.isEmpty else { return nil }
        token = "/" + item.name
        self.command = command
        inspects = item.builtin && item.mode == "review"
    }

    // Typed text means whatever its name means, so a choice covers only its own.
    package func covers(_ text: String) -> Bool {
        text.split(maxSplits: 1, whereSeparator: \.isWhitespace).first.map(String.init) == token
    }
}

extension Draft {
    // Built-in workflows name a mode. They can narrow a draft, never widen it,
    // and a project command leaves the chosen mode alone.
    package mutating func choose(_ item: PromptSuggestion, in state: Snapshot) {
        chosen = ChosenCommand(item)
        guard item.builtin else { return }
        if item.mode == "review" { audience = state.supportsReview ? .review : .inspect }
        else if item.mode == "inspect" || audience == .review { audience = .inspect }
    }

    package func command(for text: String) -> String? {
        chosen.flatMap { $0.covers(text) ? $0.command : nil }
    }

    // The server reads these names from the text in every mode, so a typed one
    // is as read-only as a listed one. Team messages run nothing.
    package var inspects: Bool {
        if audience.isInspect { return true }
        guard audience.isAgent || audience == .request || audience.duringTurn else { return false }
        let first = text.split(maxSplits: 1, whereSeparator: \.isWhitespace).first
        return first == "/inspect" || first == "/builtin:review" || chosen?.inspects == true
    }
}

extension WorkspaceStore {
    // Search drafts a command. It never replaces other unsent work.
    package var canDraftCommand: Bool {
        canSuggest && detail?.folder.isEmpty == false && draft?.hasContent == false &&
            draft?.needsAttachmentReview == false
    }

    package func listedCommands() async throws -> [PromptSuggestion] {
        guard canDraftCommand else { return [] }
        return try await api.suggestions(id: selection).filter { $0.kind == "template" }
    }

    package func draftCommand(_ item: PromptSuggestion) async {
        let origin = navigation
        do {
            // Project files can change without a workspace revision.
            let latest = try await listedCommands()
            guard origin == navigation else { return }
            guard canDraftCommand, let state = detail, latest.contains(where: item.matches) else {
                error = "This command changed. Reopen search."
                return
            }
            draft?.text = "/" + item.name + " "
            draft?.choose(item, in: state)
            focusComposer += 1
        } catch ClientError.expired { refresh() }
        catch { if origin == navigation { self.error = error.localizedDescription } }
    }

    // The reference is model text. Only the ordinary file request, with its
    // own access and path checks, decides what it can open.
    package func openEvidence(_ place: ReviewFinding.Evidence) async {
        guard canSearchProject, !busy, let state = detail else {
            error = "This file is unavailable."
            return
        }
        let origin = navigation
        do {
            let file = try await api.files(id: state.selected, path: place.path, folder: state.folder)
            guard origin == navigation, detail?.folder.pathBytes == state.folder.pathBytes else { return }
            guard var opened = ProjectDraft(id: state.selected, folder: state.folder, path: place.path, file: file,
                                            allowReadOnly: true) else {
                error = "Cannot preview this file."
                return
            }
            let buffer = fileEditor?.draftText(for: place.path) ?? opened.text
            opened.jump = SourceJump.position(line: place.line, in: buffer)
            guard opened.jump != nil else {
                error = "Line \(place.line) is past the end of this file. It may have changed."
                return
            }
            openFile(opened)
        } catch ClientError.expired { refresh() }
        catch { if origin == navigation { self.error = error.localizedDescription } }
    }
}

// A review reports each defect as a list item or paragraph that opens with a
// bold severity and a code reference. Both come from a model, so accept only
// these words and a plain project path. Anything else stays ordinary prose.
package struct ReviewFinding: Equatable, Sendable {
    package enum Severity: String, Sendable { case high = "High", medium = "Medium", low = "Low" }

    package struct Evidence: Equatable, Sendable {
        package let text, path: String
        package let line: Int

        package init?(_ text: String) {
            let hidden: Set<Unicode.GeneralCategory> = [.control, .format, .lineSeparator, .paragraphSeparator]
            guard let match = text.wholeMatch(of: /([^:\\]{1,512}):([1-9][0-9]{0,6})(?:-[1-9][0-9]{0,6})?/),
                  let line = Int(match.2) else { return nil }
            let path = String(match.1)
            guard path.trimmingCharacters(in: .whitespacesAndNewlines) == path,
                  !path.unicodeScalars.contains(where: { hidden.contains($0.properties.generalCategory) }),
                  path.split(separator: "/", omittingEmptySubsequences: false)
                      .allSatisfy({ !$0.isEmpty && $0 != "." && $0 != ".." }) else { return nil }
            self.text = text
            self.path = path
            self.line = line
        }
    }

    package let severity: Severity
    package let evidence: Evidence
    package let detail: AttributedString

    package init?(_ paragraph: NativeMarkdown.Paragraph) {
        guard !paragraph.code, paragraph.heading == nil else { return nil }
        let text = paragraph.text
        var runs = Array(text.runs).filter { !text[$0.range].characters.allSatisfy(\.isWhitespace) }[...]
        guard let strong = runs.popFirst(), let code = runs.popFirst(),
              strong.inlinePresentationIntent == .stronglyEmphasized, strong.link == nil,
              code.inlinePresentationIntent == .code, code.link == nil,
              let severity = Severity(rawValue: String(text[strong.range].characters)),
              let evidence = Evidence(String(text[code.range].characters)) else { return nil }
        self.severity = severity
        self.evidence = evidence
        let rest = text[code.range.upperBound...]
        let start = rest.characters.firstIndex { !$0.isWhitespace } ?? rest.endIndex
        detail = AttributedString(rest[start...])
    }
}
