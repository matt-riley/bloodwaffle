import Foundation

// Small lexical scanner for the native preview and editor. Keep offsets in
// UTF-16 so TextKit can apply these ranges directly, even after emoji.
package struct SourceSyntax: Sendable {
    package enum Style { case keyword, string, comment, number, type, function, key }
    package struct Span: Sendable {
        package let style: Style
        package let range: NSRange
    }

    package let language: String
    private let comment: String
    private let block: Bool
    private let keywords: Set<String>

    package init?(language: String) {
        let name = language.lowercased()
        guard !name.isEmpty, name.count <= 20, name.allSatisfy({ $0.isASCII && ($0.isLetter || $0.isNumber) })
        else { return nil }
        let ext = switch name {
        case "javascript": "js"
        case "typescript": "ts"
        case "python": "py"
        default: name
        }
        self.init(path: "source." + ext)
    }

    package init?(path: String) {
        let ext = (path as NSString).pathExtension.lowercased()
        let file = (path as NSString).lastPathComponent
        let common = "if else for while break continue return switch case default try catch throw true false null const let var import export in as is async await class static public private enum struct new this self super type void int bool char double float long unsigned"
        var words = common
        var line = "//"
        var blocks = true
        switch ext {
        case "markdown", "md":
            language = "Markdown"
            words = ""
            line = ""
            blocks = false
        case "blood":
            language = "Blood"
            words += " namespace fn needs fails fail mut move match service extern loop str test derive use u8 u32 u64 i32 i64 f64"
        case "swift":
            language = "Swift"
            words += " func guard defer actor protocol extension throws rethrows do nil mutating nonisolated weak unowned some any init override final fileprivate internal open where associatedtype typealias repeat"
        case "js", "mjs", "cjs", "jsx", "ts", "tsx", "mts", "cts":
            language = ["ts", "tsx", "mts", "cts"].contains(ext) ? "TypeScript" : "JavaScript"
            words += " function interface from extends implements typeof instanceof undefined of delete yield finally do require string number boolean readonly keyof any unknown"
        case "c", "h", "cpp", "cc", "hpp", "m", "mm", "java", "cs", "kt", "rs", "go", "zig", "scala", "dart":
            language = ext.uppercased()
            words += " fn fun func mut pub impl use mod match trait move ref unsafe crate package defer go range chan map select interface extends implements protected final do throws finally namespace template typename typedef auto include define using sizeof static_cast comptime"
        case "py", "pyi":
            language = "Python"
            line = "#"; blocks = false
            words = "def class from import as if elif else for while in is not and or True False None return break continue async await lambda yield try except finally raise with assert pass global nonlocal del match case"
        case "sh", "zsh", "bash", "fish", "rb", "pl", "r":
            language = ext.uppercased()
            line = "#"; blocks = false
            words = "if then elif else fi case esac function do done until while for in return break continue export local set unset echo exit source def end class puts require true false nil"
        case "json", "jsonc", "yaml", "yml", "toml":
            language = ext.uppercased()
            line = ext.hasPrefix("json") ? "//" : "#"; blocks = ext == "jsonc"
            words = "true false null"
        case "html", "htm":
            language = "HTML"
            words += " function from extends typeof instanceof undefined of delete yield finally"
        case "css", "scss", "less":
            language = ext.uppercased()
            if ext == "css" { line = "" }
        case "sql":
            language = "SQL"
            line = "--"
            words = "select from where as and or not null insert into values update set delete table create drop alter index join on order by group limit having distinct left inner outer primary key default"
        default:
            guard ["Makefile", "Dockerfile"].contains(file) else { return nil }
            language = file
            line = "#"; blocks = false
            words = "FROM RUN COPY ADD ENV ARG WORKDIR ENTRYPOINT CMD EXPOSE USER include export"
        }
        comment = line
        block = blocks
        keywords = Set(words.components(separatedBy: " "))
    }

    package func spans(_ text: String) -> [Span] {
        if language == "Markdown" {
            let pattern = #"(?m)^ {0,3}(?:#{1,6}|>|[-+*](?: +\[[ xX]\])?)(?= +)|`[^`\n]+`"#
            let re = try? NSRegularExpression(pattern: pattern)
            let range = NSRange(location: 0, length: text.utf16.count)
            return re?.matches(in: text, range: range).map { Span(style: .type, range: $0.range) } ?? []
        }
        let source = Array(text.utf16)
        let marker = Array(comment.utf16)
        var result: [Span] = []
        var i = 0
        func at(_ j: Int) -> UInt16 { j < source.count ? source[j] : 0 }
        func digit(_ c: UInt16) -> Bool { (48...57).contains(c) }
        func letter(_ c: UInt16) -> Bool { (65...90).contains(c) || (97...122).contains(c) || c == 95 }
        func newline(_ c: UInt16) -> Bool { c == 10 || c == 13 }
        func following() -> UInt16 {
            var j = i
            while at(j) == 32 || at(j) == 9 { j += 1 }
            return at(j)
        }
        while i < source.count {
            let start = i
            let c = source[i]
            i += 1
            let style: Style
            if language == "HTML" && c == 60 && at(i) == 33 && at(i+1) == 45 && at(i+2) == 45 {
                i += 3
                while i < source.count && !(at(i) == 45 && at(i+1) == 45 && at(i+2) == 62) { i += 1 }
                i = min(source.count, i + 3)
                style = .comment
            } else if language == "HTML" && c == 60 && (letter(at(i)) || at(i) == 47 || at(i) == 33) {
                i += 1
                while letter(at(i)) || digit(at(i)) || at(i) == 45 { i += 1 }
                style = .type
            } else if c == marker.first && (marker.count == 1 || at(i) == marker[1]) {
                while i < source.count && !newline(at(i)) { i += 1 }
                style = .comment
            } else if block && c == 47 && at(i) == 42 {
                i += 1
                while i < source.count && !(at(i) == 42 && at(i + 1) == 47) { i += 1 }
                i = min(i + 2, source.count)
                style = .comment
            } else if c == 34 || c == 39 || c == 96 {
                if language == "RS", c == 39, letter(at(i)) || at(i) >= 128 {
                    // A Rust lifetime or loop label has no closing quote.
                    var end = i + 1
                    while letter(at(end)) || digit(at(end)) || at(end) >= 128 { end += 1 }
                    if at(end) != 39 { i = end; continue }
                }
                let triple = at(i) == c && at(i + 1) == c
                if triple { i += 2 }
                while i < source.count {
                    if at(i) == 92 { i = min(i + 2, source.count); continue }
                    if !triple && c != 96 && newline(at(i)) { break }
                    if at(i) == c && (!triple || (at(i + 1) == c && at(i + 2) == c)) {
                        i += triple ? 3 : 1
                        break
                    }
                    i += 1
                }
                style = following() == 58 ? .key : .string
            } else if digit(c) {
                while digit(at(i)) || letter(at(i)) || (at(i) == 46 && digit(at(i + 1))) { i += 1 }
                style = .number
            } else if letter(c) {
                while letter(at(i)) || digit(at(i)) { i += 1 }
                let word = String(decoding: source[start..<i], as: UTF16.self)
                if keywords.contains(language == "SQL" ? word.lowercased() : word) { style = .keyword }
                else if following() == 40 { style = .function }
                else if following() == 58 || (language == "HTML" && following() == 61) { style = .key }
                else if (65...90).contains(c) { style = .type }
                else { continue }
            } else { continue }
            result.append(Span(style: style, range: NSRange(location: start, length: i - start)))
        }
        return result
    }
}
