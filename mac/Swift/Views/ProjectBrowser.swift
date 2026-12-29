import SwiftUI
import ImageIO

struct ProjectBrowser: View {
    let store: WorkspaceStore
    let id: UInt64
    let folder: String
    @State private var components: [String] = []
    @State private var items: [ProjectFiles.Item] = []
    @State private var query = ""
    @State private var selected: String?
    @State private var loading = true
    @State private var failure: String?
    @State private var reload = 0
    @State private var previewRevision = 0

    private var directory: String { components.joined(separator: "/") }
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
                Button { reload += 1; previewRevision += 1 } label: { Image(systemName: "arrow.clockwise") }
                    .help("Refresh files").accessibilityLabel("Refresh files")
            }.buttonStyle(.borderless).padding(.horizontal, 12).frame(height: 36)
            Divider()
            HSplitView {
                VStack(spacing: 0) {
                    TextField("Filter files", text: $query).textFieldStyle(.roundedBorder).padding(8)
                    List(visible, selection: Binding(get: { selected }, set: { name in
                        guard let name else { return }
                        if items.first(where: { $0.name == name })?.directory == true {
                            navigate(components + [name])
                        } else { selected = name }
                    })) { item in
                        HStack(spacing: 6) {
                            Image(systemName: item.directory ? "folder.fill" : "doc.text")
                                .foregroundStyle(item.directory ? Color.accentColor : Color.secondary)
                            Text(verbatim: item.name).lineLimit(1).truncationMode(.middle)
                            Spacer(minLength: 0)
                            if item.directory { Image(systemName: "chevron.right").font(.caption2) }
                        }
                        .frame(minHeight: 23).contentShape(Rectangle()).help(item.name).tag(item.name)
                    }
                    .listStyle(.inset)
                    .overlay {
                        if loading { ProgressView().controlSize(.small) }
                        else if visible.isEmpty && failure == nil {
                            Text(items.isEmpty ? "Empty folder" : "No matches").foregroundStyle(.secondary)
                        }
                    }
                    if items.count == 5000 { Text("First 5,000 entries").font(.caption).padding(6) }
                }.frame(minWidth: 132, idealWidth: 185, maxWidth: 245)
                Group {
                    if let failure {
                        ContentUnavailableView("Cannot open folder", systemImage: "folder.badge.questionmark",
                                               description: Text(failure))
                    } else if let selected, !loading {
                        let path = (components + [selected]).joined(separator: "/")
                        FilePreview(store: store, id: id, folder: folder, path: path)
                            .id(Listing(path: path, reload: store.fileRevision + previewRevision))
                    } else {
                        ContentUnavailableView("Select a file", systemImage: "doc.text.magnifyingglass",
                                               description: Text("Preview a file or edit its source."))
                    }
                }.frame(minWidth: 214, maxWidth: .infinity, maxHeight: .infinity)
            }
        }
        .task(id: directory) {
            await ProjectFileWatcher.observe(folder: folder, path: directory, initial: false) {
                reload += 1
            }
        }
        .task(id: selected) {
            guard let selected else { return }
            let path = (components + [selected]).joined(separator: "/")
            await ProjectFileWatcher.observe(folder: folder, path: path, initial: false) {
                previewRevision += 1
            }
        }
        .task(id: Listing(path: directory, reload: reload)) {
            // A change to a sibling should not reset the preview's selection
            // and scroll position while refreshing the listing.
            loading = items.isEmpty
            failure = nil
            do {
                let listing = try await store.api.files(id: id, path: directory, folder: folder)
                guard !Task.isCancelled else { return }
                guard listing.directory else { throw ClientError.rejected("This path is no longer a folder.") }
                items = listing.ordered
                if !items.contains(where: { !$0.directory && $0.name == selected }) { selected = nil }
            } catch {
                guard !Task.isCancelled else { return }
                items = []
                failure = error.localizedDescription
                if case ClientError.expired = error { store.refresh() }
            }
            loading = false
        }
    }

    private func navigate(_ path: [String]) {
        selected = nil
        items = []
        query = ""
        components = path
        reload += 1
    }

    private struct Listing: Hashable {
        let path: String
        let reload: Int
    }
}

struct FilePreview: View {
    let store: WorkspaceStore
    let id: UInt64
    let folder: String
    let path: String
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
                if file.directory { message = "This file is now a directory." }
                else if file.preview.isEmpty {
                    text = file.text
                    editable = ProjectDraft(id: id, folder: folder, path: path, file: file)
                }
                else if ["png", "jpg", "jpeg", "gif", "webp", "heic", "tiff"].contains((path as NSString).pathExtension.lowercased()) {
                    let data = try await store.api.download(id: id, path: path, root: file.root)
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
