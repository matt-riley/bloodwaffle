import SwiftUI
import ImageIO
import WaffleCore

struct ProjectBrowser: View {
    let store: WorkspaceStore
    let id: UInt64
    let folder: String
    @State private var outline = ProjectOutline()
    @State private var expanded = Set<Data>()
    @State private var directory = ""
    @State private var query = ""
    @State private var selected: Data?
    // Filtering may deselect a row while its preview remains open.
    @State private var highlighted: Data?
    @State private var previewOpen = false
    @State private var reload = 0
    @State private var previewRevision = 0
    @State private var uploading = false
    @State private var visible = false
    @State private var report: String?
    @State private var pending: Upload?
    @State private var dropping = false
    @FocusState private var listFocused: Bool

    private struct Listing: Hashable {
        let path: Data
        let reload: Int
    }

    private struct Upload: Identifiable {
        let id = UUID()
        let files: [URL]
        let target: ProjectSelection
    }

    private var file: ProjectOutline.Node? {
        guard let selected, let node = outline.node(selected), !node.directory else { return nil }
        return node
    }

    private var location: ProjectSelection? {
        guard outline.loaded(directory), store.selection == id, store.detail?.folder.pathBytes == folder.pathBytes,
              let target = ProjectSelection(store, directory: directory, root: outline.root),
              target.current(in: store) else { return nil }
        return target
    }

    private func accepts(_ target: ProjectSelection) -> Bool {
        target.path.pathBytes == directory.pathBytes && target == location && target.current(in: store)
    }

    var body: some View {
        GeometryReader { proxy in
            let narrow = proxy.size.width < 540
            let showPreview = !narrow || (previewOpen && file != nil)
            VStack(spacing: 0) {
                header(back: narrow && showPreview)
                Divider()
                if let report {
                    HStack {
                        Text(verbatim: report).textSelection(.enabled).lineLimit(4).help(report)
                        Spacer()
                        Button("Dismiss") { self.report = nil }
                    }.padding(9).background(.secondary.opacity(0.06))
                }
                HStack(spacing: 0) {
                    browser
                        .frame(width: narrow ? (showPreview ? 0 : proxy.size.width) : min(245, proxy.size.width * 0.38))
                        .clipped().disabled(narrow && showPreview).accessibilityHidden(narrow && showPreview)
                    if !narrow { Divider() }
                    if showPreview {
                        if let file {
                            FilePreview(store: store, id: id, folder: folder, path: file.path,
                                        listed: location?.child(file.name))
                                .id(Listing(path: file.id, reload: store.fileRevision + previewRevision))
                        } else {
                            ContentUnavailableView("Select a file", systemImage: "doc.text.magnifyingglass",
                                                   description: Text("Preview a file or edit its source."))
                        }
                    }
                }
            }
        }
        .dropDestination(for: URL.self, isEnabled: location != nil && !uploading) { files, _ in
            guard let location, !files.isEmpty, files.allSatisfy(\.isFileURL) else { return }
            pending = Upload(files: files, target: location)
        }
        .onDropSessionUpdated { session in
            dropping = session.phase == .entering || session.phase == .active
        }
        .overlay {
            if dropping, let location {
                Text("Review upload to \(location.displayPath)").padding().background(.regularMaterial, in: .rect(cornerRadius: 8))
                    .allowsHitTesting(false)
            }
        }
        .sheet(item: $pending) { review in
            VStack(alignment: .leading, spacing: 12) {
                Text("Upload new files?").font(.headline)
                Text(verbatim: review.target.displayPath).textSelection(.enabled)
                List(review.files.indices, id: \.self) { i in Text(verbatim: review.files[i].lastPathComponent) }
                    .frame(height: 138)
                Text("Up to 4 MiB each. Existing files stay unchanged.")
                HStack {
                    Spacer()
                    Button("Cancel") { pending = nil }.keyboardShortcut(.cancelAction)
                    Button("Upload") { pending = nil; upload(review) }.disabled(!accepts(review.target))
                }
            }.padding(20).frame(width: 420)
        }
        .onChange(of: directory.pathBytes) { pending = nil }
        .onChange(of: location) { if let pending, !accepts(pending.target) { self.pending = nil } }
        .onAppear { visible = true }
        .onDisappear { visible = false; pending = nil }
        .task(id: directory.pathBytes) {
            guard store.canUseLocalFiles else { return }
            await ProjectFileWatcher.observe(folder: folder, path: directory, initial: false) { reload += 1 }
        }
        .task(id: file?.id) {
            guard store.canUseLocalFiles, let file else { return }
            await ProjectFileWatcher.observe(folder: folder, path: file.path, initial: false) { previewRevision += 1 }
        }
        .task(id: Listing(path: directory.pathBytes, reload: reload)) {
            await refresh(directory)
            // A second disclosure can interrupt a pending load. Finish only
            // the folders still requested, never scan unopened descendants.
            for key in expanded where !Task.isCancelled {
                if let node = outline.node(key), node.directory, !outline.loaded(node.path),
                   node.id != directory.pathBytes { await refresh(node.path) }
            }
        }
    }

    private func header(back: Bool) -> some View {
        HStack {
            if back {
                Button("Back", systemImage: "chevron.left") {
                    previewOpen = false
                    listFocused = true
                }.help("Back to files")
            }
            Menu {
                Button("Project root") { navigate("") }
                let components = directory.split(separator: "/")
                ForEach(components.indices, id: \.self) { index in
                    let path = components[...index].joined(separator: "/")
                    Button(path) { navigate(path) }
                }
            } label: {
                Label(directory.isEmpty ? "Project root" : directory, systemImage: "folder")
                    .lineLimit(1).truncationMode(.middle)
            }
            .menuStyle(.borderlessButton).help(folder + "/" + directory)
            Spacer(minLength: 0)
            if let location {
                Button("Upload Here…", systemImage: "square.and.arrow.up") { chooseFiles(location) }
                    .labelStyle(.iconOnly).disabled(uploading).help("Upload new files to " + location.displayPath)
                    .accessibilityLabel("Upload to " + location.displayPath)
                if uploading { ProgressView().controlSize(.small) }
            }
            Button { report = nil; reload += 1; previewRevision += 1 } label: { Image(systemName: "arrow.clockwise") }
                .help("Refresh files").accessibilityLabel("Refresh files")
        }.buttonStyle(.borderless).padding(.horizontal, 12).frame(height: 36)
    }

    private var browser: some View {
        let matches = query.isEmpty ? [] : outline.matches(query)
        let touched = Set(store.detail?.reviewRun?.paths.map(\.pathBytes) ?? [])
        return VStack(spacing: 0) {
            TextField("Filter loaded files", text: $query).textFieldStyle(.roundedBorder).padding(8)
            List(selection: $highlighted) {
                if query.isEmpty {
                    ProjectRows(tree: outline, expanded: expanded, toggle: disclose, touched: touched)
                } else {
                    ForEach(matches) { item in
                        ProjectRow(item: item, touched: touched.contains(item.id), context: true).tag(item.id)
                    }
                }
            }
            .listStyle(.inset).focused($listFocused)
            .onChange(of: highlighted) { select(highlighted) }
            .onChange(of: selected) { highlighted = selected }
            .onChange(of: query) { if query.isEmpty { highlighted = selected } }
            .onKeyPress(.return) { select(selected); return .handled }
            .overlay {
                if report == nil {
                    if !outline.loaded("") { ProgressView().controlSize(.small) }
                    else if query.isEmpty && outline.rows("").isEmpty { Text("Empty project").foregroundStyle(.secondary) }
                    else if !query.isEmpty && matches.isEmpty { Text("No loaded matches").foregroundStyle(.secondary) }
                }
            }
            if let file, !previewOpen {
                Button("Preview " + file.name) { previewOpen = true }.lineLimit(1).padding(6)
            }
            if outline.partial {
                Label("Partial listing · up to 5,000 entries per folder", systemImage: "exclamationmark.triangle")
                    .font(.caption).padding(6)
            }
        }
    }

    private func select(_ key: Data?) {
        guard let key, let item = outline.node(key) else { return }
        if item.directory { navigate(item.path) }
        else {
            selected = key
            directory = item.parent
            previewOpen = true
        }
    }

    private func disclose(_ node: ProjectOutline.Node, _ open: Bool) {
        if open { navigate(node.path) }
        else {
            expanded.remove(node.id)
            if directory.pathBytes == node.id || directory.pathBytes.starts(with: node.id + [47]) {
                navigate(node.parent)
            }
        }
    }

    private func navigate(_ path: String) {
        report = nil
        directory = path
        selected = path.isEmpty ? nil : path.pathBytes
        previewOpen = false
        if !path.isEmpty { expanded.insert(path.pathBytes) }
    }

    private func refresh(_ path: String) async {
        let visit = store.navigation, instance = store.instance
        do {
            let result = try await store.api.files(id: id, path: path, folder: folder)
            guard !Task.isCancelled, store.navigation == visit, store.instance == instance, store.selection == id,
                  store.detail?.canReview == true, store.detail?.folder.pathBytes == folder.pathBytes else { return }
            let previous = outline.root
            if !path.isEmpty && previous != result.root {
                outline = ProjectOutline()
                expanded = []
                pending = nil
                navigate("")
                return
            }
            try outline.load(result, at: path)
            if previous != result.root { selected = nil; expanded = []; pending = nil }
            expanded = expanded.filter { outline.node($0)?.directory == true }
            if let selected, outline.node(selected) == nil {
                self.selected = nil
                report = "The selected file is no longer listed. Refresh or choose another file."
            }
        } catch {
            guard !Task.isCancelled else { return }
            outline.clear(path)
            report = error.localizedDescription + " Refresh Files to try again."
            if case ClientError.expired = error { store.refresh() }
        }
    }

    private func chooseFiles(_ target: ProjectSelection) {
        let panel = NSOpenPanel()
        panel.canChooseDirectories = false
        panel.allowsMultipleSelection = true
        panel.resolvesAliases = false
        panel.message = "Upload to \(target.displayPath)\nNew files only, up to 4 MiB each."
        panel.prompt = "Upload Here"
        Task {
            do {
                let files = try await store.chooseFiles(panel)
                guard !files.isEmpty, visible, accepts(target) else { return }
                upload(Upload(files: files, target: target))
            } catch { report = error.localizedDescription }
        }
    }

    private func upload(_ review: Upload) {
        let target = review.target, urls = review.files
        guard !uploading, accepts(target) else { return }
        uploading = true
        Task {
            defer { uploading = false }
            var failures = [String]()
            var count = 0
            for file in urls {
                do {
                    guard accepts(target) else { throw ClientError.rejected("The open folder changed.") }
                    try await target.upload(file, in: store) { accepts(target) }
                    count += 1
                } catch {
                    if case ClientError.expired = error { store.refresh() }
                    failures.append("\(file.lastPathComponent) · \(error.localizedDescription)")
                }
            }
            if accepts(target) {
                if count != 0 { reload += 1 }
                let summary = "Uploaded \(count) of \(urls.count) to \(target.displayPath)"
                report = ([summary] + failures).joined(separator: "\n")
            } else if !store.closed && !failures.isEmpty {
                store.error = "The destination changed. Uploaded \(count) of \(urls.count) files."
            }
        }
    }
}

private struct ProjectRows: View {
    let tree: ProjectOutline
    let expanded: Set<Data>
    let toggle: (ProjectOutline.Node, Bool) -> Void
    let touched: Set<Data>
    var parent = ""

    var body: some View {
        ForEach(tree.rows(parent)) { item in
            if item.directory {
                DisclosureGroup(isExpanded: Binding(get: { expanded.contains(item.id) }, set: { toggle(item, $0) })) {
                    if expanded.contains(item.id) {
                        if tree.loaded(item.path) && tree.rows(item.path).isEmpty {
                            Text("Empty folder").foregroundStyle(.secondary)
                        }
                        ProjectRows(tree: tree, expanded: expanded, toggle: toggle, touched: touched, parent: item.path)
                    }
                } label: {
                    ProjectRow(item: item, touched: false)
                }.tag(item.id)
            } else {
                ProjectRow(item: item, touched: touched.contains(item.id)).tag(item.id)
            }
        }
    }
}

private struct ProjectRow: View {
    let item: ProjectOutline.Node
    let touched: Bool
    var context = false

    var body: some View {
        HStack(spacing: 6) {
            Image(systemName: item.directory ? "folder.fill" : "doc.text")
                .foregroundStyle(item.directory ? Color.accentColor : Color.secondary)
            Text(verbatim: context ? item.path : item.name).lineLimit(1).truncationMode(.middle)
            Spacer(minLength: 0)
            if touched { Image(systemName: "clock.arrow.circlepath").help("Touched in the last run") }
        }
        .frame(minHeight: 23).contentShape(Rectangle()).help(item.path)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(item.path + (touched ? ", touched in the last run" : ""))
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
    @State private var visible = false
    @State private var transferable = false
    @State private var transferNote: String?
    @State private var jump: SourceJump?
    @State private var editable: ProjectDraft?
    @State private var text: String?
    @State private var image: Thumbnail?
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
                        .help("Attach to prompt").accessibilityLabel("Attach " + path + " to prompt")
                    }
                    Button { download(location) } label: { Image(systemName: "square.and.arrow.down") }
                        .help("Download…").accessibilityLabel("Download " + path).disabled(downloading)
                }
                if let text, !text.isEmpty {
                    LineJumpButton(text: text, jump: $jump).accessibilityLabel("Go to line in " + path)
                }
                if let editable {
                    Button("Edit", systemImage: "pencil") {
                        var draft = editable
                        draft.jump = jump
                        store.openFile(draft)
                    }
                        .help("Edit file (⌘E)").keyboardShortcut("e").accessibilityLabel("Edit " + path)
                        .disabled(!store.canSave(editable))
                } else if text != nil {
                    Label("Read only", systemImage: "lock").foregroundStyle(.secondary)
                        .help("Editing requires a writable file and a server with project editing support.")
                }
                Button {
                    NSPasteboard.general.clearContents()
                    NSPasteboard.general.setString(path, forType: .string)
                } label: { Image(systemName: "doc.on.doc") }
                .buttonStyle(.borderless).help("Copy relative path").accessibilityLabel("Copy path " + path)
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
                    VStack {
                        Image(image.pixels, scale: 1, label: Text(verbatim: path + image.description))
                            .resizable().scaledToFit()
                        if !image.description.isEmpty {
                            Text(verbatim: image.description).font(.caption).accessibilityHidden(true)
                        }
                    }.padding(12)
                } else if let text, !text.isEmpty {
                    EditorTextView(text: .constant(text), vim: false, mode: .constant(""),
                                   focusOnOpen: false, path: path, readOnly: true, jump: jump)
                } else if let message {
                    ContentUnavailableView("Preview unavailable", systemImage: "doc",
                        description: Text(message + (transferable ? " You can still download this file." :
                                                        " Refresh Files or choose another file.")))
                } else if text != nil {
                    Text("Empty file").foregroundStyle(.secondary)
                } else { ProgressView() }
            }.frame(maxWidth: .infinity, maxHeight: .infinity)
        }
        .onAppear { visible = true }
        .onDisappear { visible = false }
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
                    let preview = await Self.thumbnail(data)
                    try location.check(store)
                    image = preview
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
                    guard visible, location == file else { return nil }
                    do {
                        let urls = try await store.chooseFiles(panel)
                        return visible && location == file ? urls.first : nil
                    } catch {
                        transferNote = error.localizedDescription
                        return nil
                    }
                }
                if let saved { transferNote = "Downloaded to \(saved.path)" }
            } catch {
                if case ClientError.expired = error { store.refresh() }
                transferNote = error.localizedDescription
                if !store.closed && !file.current(in: store) { store.error = "The download stopped because the project changed." }
            }
        }
    }

    private struct Thumbnail: Sendable {
        let pixels: CGImage
        let description: String
    }

    nonisolated private static func thumbnail(_ data: Data) async -> Thumbnail? {
        guard let source = CGImageSourceCreateWithData(data as CFData, nil),
              let type = CGImageSourceGetType(source) as String?,
              ["public.png", "public.jpeg", "com.compuserve.gif", "org.webmproject.webp", "public.heic", "public.tiff"].contains(type)
        else { return nil }
        guard let pixels = CGImageSourceCreateThumbnailAtIndex(source, 0, [
            kCGImageSourceCreateThumbnailFromImageAlways: true,
            kCGImageSourceCreateThumbnailWithTransform: true,
            kCGImageSourceThumbnailMaxPixelSize: 2048
        ] as CFDictionary) else { return nil }
        let metadata = CGImageSourceCopyPropertiesAtIndex(source, 0, nil) as? [CFString: Any]
        var description = ""
        if let width = metadata?[kCGImagePropertyPixelWidth] as? Int,
           let height = metadata?[kCGImagePropertyPixelHeight] as? Int {
            description = " \(width) × \(height) pixels"
        }
        return Thumbnail(pixels: pixels, description: description)
    }
}
