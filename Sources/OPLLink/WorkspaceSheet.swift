import SwiftUI
import QuickLook
import LinkCore

struct PreviewFile: Identifiable { let url: URL; var id: String { url.absoluteString } }
struct WorkspaceSheet: View {
    let model: HostSession
    let threadID: String
    @Environment(\.dismiss) private var dismiss
    @State private var path = ""
    @State private var entries: [WorkspaceEntry] = []
    @State private var loading = false
    @State private var error: String?
    @State private var preview: PreviewFile?
    var body: some View {
        NavigationStack {
            List {
                if !path.isEmpty { Button { path = path.split(separator: "/").dropLast().joined(separator: "/") } label: { Label("上一级", systemImage: "arrow.up") } }
                if let error { Text(error).foregroundStyle(LinkTheme.danger).font(.subheadline) }
                if loading { ProgressView("正在读取文件…") }
                ForEach(entries) { entry in
                    Button {
                        if entry.isDirectory { path = entry.relativePath }
                        else {
                            loading = true
                            Task {
                                do { preview = PreviewFile(url: try await model.download(threadID: threadID, artifact: ArtifactReference(relativePath: entry.relativePath, kind: .referenced))) }
                                catch { self.error = error.localizedDescription }; loading = false
                            }
                        }
                    } label: {
                        HStack(spacing: 12) {
                            Image(systemName: entry.isDirectory ? "folder" : ArtifactReference(relativePath: entry.relativePath, kind: .referenced).symbol).font(.title3).frame(width: 26)
                            VStack(alignment: .leading, spacing: 4) { Text(entry.name).foregroundStyle(LinkTheme.ink).lineLimit(2); if let size = entry.sizeBytes { Text(Int64(size), format: .byteCount(style: .file)).font(.caption).foregroundStyle(LinkTheme.muted) } }
                            Spacer(); Image(systemName: entry.isDirectory ? "chevron.right" : "arrow.down.circle").font(.caption).foregroundStyle(LinkTheme.muted)
                        }
                    }.disabled(entry.kind == "symlink" || loading || !model.online)
                }
                if !loading, entries.isEmpty, error == nil { ContentUnavailableView(model.demo ? "演示模式" : "文件夹为空", systemImage: "folder", description: Text(model.demo ? "连接设备后可浏览项目文件。" : "当前目录中没有可显示的文件。")) }
            }
            .navigationTitle(path.isEmpty ? "文件" : URL(fileURLWithPath: path).lastPathComponent).navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .confirmationAction) { Button("完成") { dismiss() } } }
            .task(id: path) { await load() }
            .refreshable { await load() }
            .sheet(item: $preview) { file in FilePreview(file: file) }
        }
    }
    private func load() async {
        loading = true; error = nil
        do { let result = try await model.files(threadID: threadID, path: path); guard !Task.isCancelled else { return }; entries = result }
        catch { if !Task.isCancelled { self.error = error.localizedDescription } }
        loading = false
    }
}
struct FilePreview: View {
    let file: PreviewFile
    @Environment(\.dismiss) private var dismiss
    @State private var markdown: String?
    @State private var previewError: String?
    private var isMarkdown: Bool { ["md", "markdown"].contains(file.url.pathExtension.lowercased()) }
    var body: some View {
        NavigationStack {
            Group {
                if isMarkdown {
                    ScrollView {
                        if let markdown { MarkdownText(text: markdown).padding(24).frame(maxWidth: 760).frame(maxWidth: .infinity) }
                        else if let previewError { ContentUnavailableView("可在其他 App 中查看", systemImage: "doc.text", description: Text(previewError)) }
                        else { ProgressView("正在打开文件…").padding() }
                    }
                    .task {
                        do {
                            let size = (try FileManager.default.attributesOfItem(atPath: file.url.path)[.size] as? NSNumber)?.intValue ?? 0
                            guard size <= 2 * 1024 * 1024 else { previewError = "文件较大，请使用右上角的系统分享打开。"; return }
                            markdown = try String(contentsOf: file.url, encoding: .utf8)
                        } catch { previewError = "无法按文本预览，请使用右上角的系统分享打开。" }
                    }
                } else { QuickLookView(url: file.url) }
            }
                .navigationTitle(file.url.lastPathComponent).navigationBarTitleDisplayMode(.inline)
                .toolbar {
                    ToolbarItem(placement: .cancellationAction) { Button("完成") { dismiss() } }
                    ToolbarItem(placement: .primaryAction) { ShareLink(item: file.url) { Image(systemName: "square.and.arrow.up") }.accessibilityLabel("分享文件") }
                }
        }
        .onDisappear { try? FileManager.default.removeItem(at: file.url.deletingLastPathComponent()) }
    }
}
private struct QuickLookView: UIViewControllerRepresentable {
    let url: URL
    func makeCoordinator() -> Coordinator { Coordinator(url: url) }
    func makeUIViewController(context: Context) -> QLPreviewController { let controller = QLPreviewController(); controller.dataSource = context.coordinator; return controller }
    func updateUIViewController(_ controller: QLPreviewController, context: Context) {}
    final class Coordinator: NSObject, QLPreviewControllerDataSource {
        let url: URL
        init(url: URL) { self.url = url }
        func numberOfPreviewItems(in controller: QLPreviewController) -> Int { 1 }
        func previewController(_ controller: QLPreviewController, previewItemAt index: Int) -> QLPreviewItem { url as NSURL }
    }
}
