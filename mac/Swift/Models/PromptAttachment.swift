import Foundation

// Encode only the reference or payload intended for the server. In
// particular, no local URL or Finder path becomes part of a prompt.
package struct PromptFile: Codable, Sendable {
    package var name: String?
    package var data: Data?
    package var path: String?
    package var root: String?
    package var document, version: UInt64?
}

package struct AttachmentTarget: Equatable, Sendable {
    package let item: UInt64
    package let window, draft: UUID
    package let folder, instance: String
}

package struct PromptAttachment: Identifiable, Equatable, Sendable {
    package enum Source: Equatable, Sendable {
        case pending, local(Data), project(String, String), document(UInt64, UInt64), inaccessible
    }
    package let id = UUID()
    package var name: String
    package var size: Int
    package var source: Source
    package var pending: Bool { source == .pending }

    package func sizeLabel(locale: Locale = .current) -> String? {
        if pending || source == .inaccessible { return nil }
        let exact = size.formatted(.number.locale(locale)) + (size == 1 ? " byte" : " bytes")
        if size < 1024 { return exact }
        let mib = size >= 1024 * 1024
        // Truncate the compact value so a file just below a limit stays below it.
        let tenths = size * 10 / (mib ? 1024 * 1024 : 1024)
        let compact = (Double(tenths) / 10).formatted(.number.locale(locale))
        return compact + (mib ? " MiB" : " KiB") + " · " + exact
    }

    package static func validate(_ data: Data) throws {
        guard data.count <= LocalImport.limit else { throw ClientError.rejected("The file limit is 4 MiB.") }
        if data.count >= 12, data.starts(with: [137,80,78,71,13,10,26,10]) ||
            data.starts(with: [255,216,255]) || data.starts(with: "GIF8".utf8) ||
            data.starts(with: "RIFF".utf8) && data.dropFirst(8).starts(with: "WEBP".utf8) { return }
        guard data.count <= 262144 else { throw ClientError.rejected("Limit each text attachment to 256 KiB.") }
        guard !data.contains(0), String(data: data, encoding: .utf8) != nil else {
            throw ClientError.rejected("Choose UTF-8 text, PNG, JPEG, GIF or WebP.")
        }
    }

    package static func validate(_ items: [Self]) throws {
        guard items.count <= 8 else { throw ClientError.rejected("Attach up to eight items.") }
        guard items.reduce(0, { $0 + $1.size }) <= LocalImport.limit else {
            throw ClientError.rejected("Attachments exceed 4 MiB in total.")
        }
    }

    package func file(in state: Snapshot) throws -> PromptFile {
        switch source {
        case .local(let bytes): return PromptFile(name: name, data: bytes)
        case .project(let path, let root): return PromptFile(path: path, root: root)
        case .document(let id, let version):
            if let row = state.place(id), row.active && row.kind == "document" && row.version == version {
                return PromptFile(document: id, version: version)
            }
        case .pending: throw ClientError.rejected("Wait for the attachments to finish loading.")
        case .inaccessible: break
        }
        throw ClientError.rejected("An attachment changed or is no longer available. Remove it and review the prompt.")
    }
    package init(name: String, size: Int, source: Source) {
        self.name = name
        self.size = size
        self.source = source
    }
}

extension Draft {
    package var hasContent: Bool { !text.isEmpty || !attachments.isEmpty }

    package mutating func checkDocuments(_ state: Snapshot) {
        for index in attachments.indices {
            guard case .document(let id, _) = attachments[index].source else { continue }
            if state.place(id)?.active != true {
                attachments[index].source = .inaccessible
                attachments[index].name = "Unavailable document"
                attachments[index].size = 0
            }
        }
    }

    package func promptFiles(in state: Snapshot, instance: String) throws -> [PromptFile]? {
        guard !attachments.isEmpty else { return nil }
        guard let target = attachmentTarget, target.item == state.selected,
              target.instance == instance, target.folder.utf8.elementsEqual(state.folder.utf8), state.canReview else {
            throw ClientError.rejected("The project changed. Remove the attachments and choose them again.")
        }
        try PromptAttachment.validate(attachments)
        return try attachments.map { try $0.file(in: state) }
    }
}
