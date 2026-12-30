import SwiftUI
import ImageIO

struct ProjectBrowser: View {
    let store: WorkspaceStore
    let id: UInt64
    let folder: String
    @State private var components: [String] = []
    @State private var items: [ProjectFiles.Item] = []
    @State private var truncated = false
    @State private var query = ""
    @State private var selected: ProjectFiles.Item.ID?
    @State private var loading = true
    @State private var failure: String?
    @State private var reload = 0
    @State private var previewRevision = 0
    @State private var location: ProjectSelection?
    @State private var uploading = false
    @State private var report: String?

    private var directory: String { components.joined(separator: "/") }
    private var selectedName: String? { selected.map { String(decoding: $0, as: UTF8.self) } }
    private var visible: [ProjectFiles.Item] {
        query.isEmpty ? items : items.filter { $0.name.localizedCaseInsensitiveContains(query) }
    }

    var body: some View {
        VStack(spacing: 0) {
            HStack {
                Button { navigate(Array(components.dropLast())) } label: { Image(systemName: "chevron.left") }
                    .disabled(components.isEmpty).help("Parent folder").accessibilityLabel("Parent folder")
                Menu {
                    Button("Project root") { navigate([]) }
                    ForEach(components.indices, id: \.self) { index in
                        Button(components[index]) { navigate(Array(components.prefix(index + 1))) }
                    }
                } label: {
                    Label(directory.isEmpty ? "Project root" : directory, systemImage: "folder")
                        .lineLimit(1).truncationMode(.middle)
                }
                .menuStyle(.borderlessButton).fixedSize(horizontal: false, vertical: true)
                .help(folder + "/" + directory)
                Spacer()
                if let location, location.current(in: store) {
                    Button("Upload Here…", systemImage: "square.and.arrow.up") { upload(to: location) }
                        .disabled(uploading).help("Upload new files to " + location.displayPath)
                    if uploading { ProgressView().controlSize(.small) }
                }
                Button { reload += 1; previewRevision += 1 } label: { Image(systemName: "arrow.clockwise") }
                    .help("Refresh files").accessibilityLabel("Refresh files")
            }.buttonStyle(.borderless).padding(.horizontal, 12).frame(height: 36)
            Divider()
            if let report {
                HStack {
                    Text(verbatim: report).textSelection(.enabled).lineLimit(4).help(report)
                    Spacer()
                    Button("Dismiss") { self.report = nil }
                }.padding(9).background(.secondary.opacity(0.06))
            }
            HSplitView {
                VStack(spacing: 0) {
                    TextField("Filter files", text: $query).textFieldStyle(.roundedBorder).padding(8)
                    List(visible, selection: Binding(get: { selected }, set: { key in
                        guard let key, let item = items.first(where: { $0.id == key }) else { return }
                        if item.directory {
                            navigate(components + [item.name])
                        } else { selected = key }
                    })) { item in
                        HStack(spacing: 6) {
                            Image(systemName: item.directory ? "folder.fill" : "doc.text")
                                .foregroundStyle(item.directory ? Color.accentColor : Color.secondary)
                            Text(verbatim: item.name).lineLimit(1).truncationMode(.middle)
                            Spacer(minLength: 0)
                            if item.directory { Image(systemName: "chevron.right").font(.caption2) }
                        }
                        .frame(minHeight: 23).contentShape(Rectangle()).help(item.name).tag(item.id)
                    }
                    .listStyle(.inset)
                    .overlay {
                        if loading { ProgressView().controlSize(.small) }
                        else if visible.isEmpty && failure == nil {
                            Text(items.isEmpty ? "Empty folder" : "No matches").foregroundStyle(.secondary)
                        }
                    }
                    if truncated { Text("Showing only the first 5,000 entries").font(.caption).padding(6) }
                }.frame(minWidth: 132, idealWidth: 185, maxWidth: 245)
                Group {
                    if let failure {
                        ContentUnavailableView("Cannot open folder", systemImage: "folder.badge.questionmark",
                                               description: Text(failure))
                    } else if let name = selectedName, !loading {
                        let path = (components + [name]).joined(separator: "/")
                        FilePreview(store: store, id: id, folder: folder, path: path, listed: location?.child(name))
                            .id(Listing(path: path.pathBytes, reload: store.fileRevision + previewRevision))
                    } else {
                        ContentUnavailableView("Select a file", systemImage: "doc.text.magnifyingglass",
                                               description: Text("Preview a file or edit its source."))
                    }
                }.frame(minWidth: 214, maxWidth: .infinity, maxHeight: .infinity)
            }
        }
        .onChange(of: store.instance) { navigate([]) }
        .task(id: directory.pathBytes) {
            guard store.canUseLocalFiles else { return }
            await ProjectFileWatcher.observe(folder: folder, path: directory, initial: false) {
                reload += 1
            }
        }
        .task(id: selected) {
            guard store.canUseLocalFiles, let name = selectedName else { return }
            let path = (components + [name]).joined(separator: "/")
            await ProjectFileWatcher.observe(folder: folder, path: path, initial: false) {
                previewRevision += 1
            }
        }
        .task(id: Listing(path: directory.pathBytes, reload: reload)) {
            // A change to a sibling should not reset the preview's selection
            // and scroll position while refreshing the listing.
            loading = items.isEmpty
            failure = nil
            do {
                let listing = try await store.api.files(id: id, path: directory, folder: folder)
                guard !Task.isCancelled else { return }
                guard listing.directory else { throw ClientError.rejected("This path is no longer a folder.") }
                location = ProjectSelection(store, directory: directory, root: listing.root)
                items = listing.ordered
                truncated = listing.truncated == true
                if let selected, !items.contains(where: { !$0.directory && $0.id == selected }) { self.selected = nil }
            } catch {
                guard !Task.isCancelled else { return }
                items = []
                truncated = false
                location = nil
                failure = error.localizedDescription
                if case ClientError.expired = error { store.refresh() }
            }
            loading = false
        }
    }

    private func upload(to target: ProjectSelection) {
        let panel = NSOpenPanel()
        panel.canChooseDirectories = false
        panel.allowsMultipleSelection = true
        panel.resolvesAliases = false
        panel.message = "Upload to \(target.displayPath)\nNew files only, up to 4 MiB each."
        panel.prompt = "Upload Here"
        guard panel.runModal() == .OK, !panel.urls.isEmpty else { return }
        let urls = panel.urls
        uploading = true
        Task {
            defer { uploading = false }
            var failures = [String]()
            var count = 0
            for file in urls {
                do {
                    guard location == target else { throw ClientError.rejected("The open folder changed.") }
                    try await target.upload(file, in: store)
                    count += 1
                } catch {
                    if case ClientError.expired = error { store.refresh() }
                    failures.append("\(file.lastPathComponent) · \(error.localizedDescription)")
                }
            }
            if location == target && count != 0 { reload += 1 }
            let summary = "Uploaded \(count) of \(urls.count) to \(target.displayPath)"
            if target.current(in: store) && location == target {
                report = ([summary] + failures).joined(separator: "\n")
            } else if !store.closed && !failures.isEmpty {
                store.error = "The destination changed. Uploaded \(count) of \(urls.count) files."
            }
        }
    }

    private func navigate(_ path: [String]) {
        location = nil
        report = nil
        selected = nil
        items = []
        truncated = false
        query = ""
        components = path
        reload += 1
    }

    private struct Listing: Hashable {
        let path: Data
        let reload: Int
    }
}

struct FilePreview: View {
    let store: WorkspaceStore
    let id: UInt64
    let folder: String
    let path: String
    var listed: ProjectSelection?
    @State private var location: ProjectSelection?
    @State private var downloading = false
    @State private var transferable = false
    @State private var transferNote: String?
    @State private var jump: SourceJump?
    @State private var editable: ProjectDraft?
    @State private var text: String?
    @State private var image: CGImage?
    @State private var message: String?

    var body: some View {
        VStack(spacing: 0) {
            HStack {
                Text(verbatim: path).lineLimit(1).truncationMode(.middle).help(path)
                Spacer()
                if let location, transferable && location.current(in: store) {
                    if store.detail?.current?.running == false {
                        Button {
                            Task {
                                do {
                                    try await store.attachProject(location)
                                    store.focusComposer += 1
                                } catch { transferNote = error.localizedDescription }
                            }
                        } label: { Image(systemName: "paperclip") }
                        .help("Attach to prompt").accessibilityLabel("Attach to prompt")
                    }
                    Button { download(location) } label: { Image(systemName: "square.and.arrow.down") }
                        .help("Download…").accessibilityLabel("Download").disabled(downloading)
                }
                if let text, !text.isEmpty {
                    LineJumpButton(text: text, jump: $jump)
                }
                if let editable {
                    Button("Edit", systemImage: "pencil") {
                        var draft = editable
                        draft.jump = jump
                        store.fileEditor = EditorTabs(draft)
                    }
                        .help("Edit file (⌘E)").keyboardShortcut("e")
                        .disabled(!store.canSave(editable))
                } else if text != nil {
                    Label("Read only", systemImage: "lock").foregroundStyle(.secondary)
                        .help("Editing requires a writable file and a server with project editing support.")
                }
                Button {
                    NSPasteboard.general.clearContents()
                    NSPasteboard.general.setString(path, forType: .string)
                } label: { Image(systemName: "doc.on.doc") }
                .buttonStyle(.borderless).help("Copy relative path").accessibilityLabel("Copy relative path")
            }.padding(.horizontal, 12).frame(height: 38)
            Divider()
            if let transferNote {
                HStack {
                    Text(verbatim: transferNote).textSelection(.enabled).lineLimit(3).help(transferNote)
                    Spacer()
                    Button("Dismiss") { self.transferNote = nil }
                }.padding(8)
            }
            Group {
                if let image {
                    Image(decorative: image, scale: 1).resizable().scaledToFit().padding(12)
                        .accessibilityLabel(path)
                } else if let text, !text.isEmpty {
                    EditorTextView(text: .constant(text), vim: false, mode: .constant(""),
                                   focusOnOpen: false, path: path, readOnly: true, jump: jump)
                } else if let message {
                    ContentUnavailableView("Preview unavailable", systemImage: "doc", description: Text(message))
                } else if text != nil {
                    Text("Empty file").foregroundStyle(.secondary)
                } else { ProgressView() }
            }.frame(maxWidth: .infinity, maxHeight: .infinity)
        }
        .task {
            do {
                let file = try await store.api.files(id: id, path: path, folder: folder)
                try Task.checkCancellation()
                guard store.selection == id, store.detail?.folder.utf8.elementsEqual(folder.utf8) == true else { return }
                // A Quick Open preview has its own files response instead of a parent listing.
                location = listed ?? ProjectSelection(store, directory: path, root: file.root)
                if let location {
                    try location.check(store)
                    guard location.root == file.root else {
                        throw ClientError.rejected("The project changed. Refresh Files before opening the item.")
                    }
                    transferable = !file.directory && (file.size ?? 0) <= LocalImport.limit
                }
                if file.directory { message = "This file is now a directory." }
                else if file.preview.isEmpty {
                    text = file.text
                    editable = ProjectDraft(id: id, folder: folder, path: path, file: file)
                }
                else if ["png", "jpg", "jpeg", "gif", "webp", "heic", "tiff"].contains((path as NSString).pathExtension.lowercased()) {
                    guard let location, transferable else { message = file.preview; return }
                    let data = try await location.bytes(in: store)
                    try Task.checkCancellation()
                    image = await Self.thumbnail(data)
                    if image == nil { message = file.preview }
                } else { message = file.preview }
            } catch {
                guard !Task.isCancelled else { return }
                message = error.localizedDescription
                if case ClientError.expired = error { store.refresh() }
            }
        }
    }

    private func download(_ file: ProjectSelection) {
        downloading = true
        Task {
            defer { downloading = false }
            do {
                let saved = try await file.download(in: store) { conflict in
                    let panel = file.downloadPanel(after: conflict)
                    return panel.runModal() == .OK ? panel.url : nil
                }
                if let saved { transferNote = "Downloaded to \(saved.path)" }
            } catch {
                if case ClientError.expired = error { store.refresh() }
                transferNote = error.localizedDescription
                if !store.closed && !file.current(in: store) { store.error = "The download stopped because the project changed." }
            }
        }
    }

    nonisolated private static func thumbnail(_ data: Data) async -> CGImage? {
        guard let source = CGImageSourceCreateWithData(data as CFData, nil),
              let type = CGImageSourceGetType(source) as String?,
              ["public.png", "public.jpeg", "com.compuserve.gif", "org.webmproject.webp", "public.heic", "public.tiff"].contains(type)
        else { return nil }
        return CGImageSourceCreateThumbnailAtIndex(source, 0, [
            kCGImageSourceCreateThumbnailFromImageAlways: true,
            kCGImageSourceCreateThumbnailWithTransform: true,
            kCGImageSourceThumbnailMaxPixelSize: 2048
        ] as CFDictionary)
    }
}
