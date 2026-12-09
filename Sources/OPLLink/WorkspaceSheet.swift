import SwiftUI
import QuickLook
import UIKit
import LinkCore

struct PreviewFile: Identifiable { let url: URL; var id: String { url.absoluteString } }
struct WorkspaceSheet: View {
    private enum WorkspaceTab: String, CaseIterable, Identifiable {
        case files = "文件"
        case git = "Git 变更"
        var id: String { rawValue }
    }
    let model: HostSession
    let threadID: String
    @Environment(\.dismiss) private var dismiss
    @State private var tab: WorkspaceTab = .files
    @State private var path = ""
    @State private var entries: [WorkspaceEntry] = []
    @State private var gitSummary: WorkspaceGitSummary?
    @State private var loading = false
    @State private var gitLoading = false
    @State private var error: String?
    @State private var gitError: String?
    @State private var copiedDiff = false
    @State private var preview: PreviewFile?
    var body: some View {
        NavigationStack {
            VStack(spacing: 0) {
                Picker("工作区视图", selection: $tab) {
                    ForEach(WorkspaceTab.allCases) { item in
                        Text(item.rawValue).tag(item)
                    }
                }
                .pickerStyle(.segmented)
                .padding(.horizontal, 16)
                .padding(.vertical, 10)
                .background(LinkTheme.canvas)

                if tab == .files {
                    filesList
                } else {
                    gitView
                }
            }
            .background(LinkTheme.canvas)
            .navigationTitle(tab == .git ? "Git 变更" : (path.isEmpty ? "工作区" : URL(fileURLWithPath: path).lastPathComponent))
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .confirmationAction) { Button("完成") { dismiss() } } }
            .task(id: path) { await loadFiles() }
            .task(id: tab) { if tab == .git { await loadGit() } }
            .sheet(item: $preview) { file in FilePreview(file: file) }
        }
    }

    private var filesList: some View {
        List {
            if !path.isEmpty {
                Button { path = path.split(separator: "/").dropLast().joined(separator: "/") } label: {
                    Label("上一级", systemImage: "arrow.up")
                }
            }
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
            if !loading, entries.isEmpty, error == nil {
                ContentUnavailableView(model.demo ? "演示模式" : "文件夹为空", systemImage: "folder", description: Text(model.demo ? "连接设备后可浏览项目文件。" : "当前目录中没有可显示的文件。"))
            }
        }
        .refreshable { await loadFiles() }
    }

    private var gitView: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 14) {
                if let gitError {
                    Label(gitError, systemImage: "exclamationmark.circle").font(.subheadline).foregroundStyle(LinkTheme.danger)
                }
                if gitLoading {
                    ProgressView("正在读取 Git 变更…").frame(maxWidth: .infinity, alignment: .center).padding(.vertical, 24)
                } else if let git = gitSummary {
                    if let branch = git.branch, !branch.isEmpty {
                        HStack(spacing: 8) {
                            Label("分支：\(branch)", systemImage: "arrow.triangle.branch")
                                .font(.caption.weight(.semibold))
                                .padding(.horizontal, 10)
                                .padding(.vertical, 5)
                                .background(LinkTheme.inset, in: Capsule())
                            Spacer()
                            if !git.diff.isEmpty {
                                Button {
                                    UIPasteboard.general.string = git.diff
                                    copiedDiff = true
                                } label: {
                                    Label(copiedDiff ? "已复制 Diff" : "复制 Diff", systemImage: copiedDiff ? "checkmark" : "doc.on.doc")
                                        .font(.caption.weight(.medium))
                                }
                                .buttonStyle(.bordered)
                            }
                        }
                    }
                    if !git.summary.isEmpty {
                        Text(git.summary)
                            .font(.subheadline)
                            .foregroundStyle(LinkTheme.muted)
                    }
                    if !git.files.isEmpty {
                        VStack(alignment: .leading, spacing: 6) {
                            Text("变更文件（\(git.files.count)）").font(.headline)
                            ForEach(git.files) { file in
                                HStack(spacing: 8) {
                                    Text(file.status)
                                        .font(.caption2.monospaced().weight(.semibold))
                                        .padding(.horizontal, 6)
                                        .padding(.vertical, 2)
                                        .background(LinkTheme.inset, in: RoundedRectangle(cornerRadius: 4))
                                    Text(file.path)
                                        .font(.caption.monospaced())
                                        .foregroundStyle(LinkTheme.ink)
                                        .textSelection(.enabled)
                                }
                            }
                        }
                        .padding(14)
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .background(LinkTheme.surface, in: RoundedRectangle(cornerRadius: 12))
                    }
                    if !git.diff.isEmpty {
                        let diffLines = git.diff.split(separator: "\n", omittingEmptySubsequences: false).map(String.init)
                        ScrollView(.horizontal) {
                            VStack(alignment: .leading, spacing: 2) {
                                ForEach(Array(diffLines.prefix(600).enumerated()), id: \.offset) { _, line in
                                    Text(line.isEmpty ? " " : line)
                                        .font(.system(.caption2, design: .monospaced))
                                        .foregroundStyle(diffLineForeground(line))
                                        .frame(maxWidth: .infinity, alignment: .leading)
                                        .padding(.horizontal, 8)
                                        .padding(.vertical, 1)
                                        .background(diffLineBackground(line))
                                }
                            }
                            .padding(.vertical, 8)
                        }
                        .background(LinkTheme.surface, in: RoundedRectangle(cornerRadius: 12))
                    } else if git.files.isEmpty {
                        ContentUnavailableView(
                            git.available ? "工作区干净" : "暂无 Git 信息",
                            systemImage: "arrow.triangle.branch",
                            description: Text(git.reason ?? (git.available ? "当前工作区暂无未提交改动。" : "该目录不是 Git 仓库或设备暂未上报变更。"))
                        )
                    }
                }
            }
            .padding(16)
        }
        .refreshable { await loadGit() }
    }

    private func diffLineForeground(_ line: String) -> Color {
        if line.hasPrefix("+") && !line.hasPrefix("+++") { return LinkTheme.verified }
        if line.hasPrefix("-") && !line.hasPrefix("---") { return LinkTheme.danger }
        if line.hasPrefix("@@") { return LinkTheme.accent }
        return LinkTheme.ink
    }

    private func diffLineBackground(_ line: String) -> Color {
        if line.hasPrefix("+") && !line.hasPrefix("+++") { return LinkTheme.verified.opacity(0.1) }
        if line.hasPrefix("-") && !line.hasPrefix("---") { return LinkTheme.danger.opacity(0.1) }
        if line.hasPrefix("@@") { return LinkTheme.accent.opacity(0.08) }
        return Color.clear
    }

    private func loadFiles() async {
        loading = true; error = nil
        do { let result = try await model.files(threadID: threadID, path: path); guard !Task.isCancelled else { return }; entries = result }
        catch { if !Task.isCancelled { self.error = error.localizedDescription } }
        loading = false
    }

    private func loadGit() async {
        gitLoading = true; gitError = nil; copiedDiff = false
        do { let result = try await model.workspaceGit(threadID: threadID); guard !Task.isCancelled else { return }; gitSummary = result }
        catch { if !Task.isCancelled { gitError = error.localizedDescription } }
        gitLoading = false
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
