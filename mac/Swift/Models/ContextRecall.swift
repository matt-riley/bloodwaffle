import Foundation

// What the last request kept or left out when history no longer fitted.
// Older servers send only the counts.
package struct ContextRecall: Decodable {
    package struct Source: Decodable {
        package let event: UInt64
        package let kind, state: String

        package var title: String {
            switch kind {
            case "task": "Task as first requested"
            case "plan": "Approved plan"
            case "correction": "Correction"
            case "constraint": "Instruction"
            case "check": "Failed check"
            case "interrupted": "Interrupted work"
            default: "Earlier message"
            }
        }
        package var status: String {
            switch state {
            case "included": "Included for the model"
            case "omitted": "Did not fit"
            case "unavailable": "No longer stored"
            case "excluded": "Left out after an access change"
            default: "Not included"
            }
        }
        // Event zero means that no message records this source.
        package func entry(in events: [Entry]) -> Entry? {
            event == 0 ? nil : events.first { $0.id == event }
        }
        package var missing: String {
            event == 0 ? "No message records this" : "Original message unavailable"
        }
        // A withdrawn source stays readable, but is not offered for reuse.
        package var canQuote: Bool { event != 0 && state != "excluded" }
    }
    package let tokens: UInt64
    package let unclear: Bool
    package let dropped: UInt64
    package let sources: [Source]
}

extension ModelUsage {
    package var contextShortened: Bool {
        omitted != 0 || shortened != 0 || recall?.sources.isEmpty == false
    }

    package func contextNotes(locale: Locale = .current) -> [String] {
        var notes = [String]()
        if omitted != 0 { notes.append(quantity(omitted, "older message", locale: locale) + " omitted") }
        if shortened != 0 { notes.append(quantity(shortened, "tool result", locale: locale) + " shortened") }
        guard let recall else { return notes }
        if recall.tokens != 0 {
            notes.append("Earlier messages quoted · about " + quantity(recall.tokens, "token", locale: locale))
        }
        if recall.unclear { notes.append("The start of this task is unclear") }
        if recall.dropped != 0 {
            notes.append(quantity(recall.dropped, "earlier instruction", locale: locale) + " no longer tracked")
        }
        return notes
    }
}

extension Entry {
    package func quotation(locale: Locale = .current) -> String {
        let when = date.formatted(Date.FormatStyle(date: .abbreviated, time: .shortened, locale: locale))
        let lines = text.replacingOccurrences(of: "\r\n", with: "\n").replacingOccurrences(of: "\r", with: "\n")
            .components(separatedBy: "\n").map { "> " + $0 }
        return "Quoted from \(name.isEmpty ? "Bloodwaffle" : name) · message \(id) · \(when)\n"
            + lines.joined(separator: "\n") + "\n\n"
    }
}
