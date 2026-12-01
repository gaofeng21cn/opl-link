import { useEffect, useState } from "react";
import type { ArtifactSummary, GitSummary, LinkAPI, WorkspaceEntry, WorkspaceFile } from "../protocol/index.ts";
import { IconArrowLeft, IconChevronRight, IconDownload, IconFile, IconFolder, IconX } from "./Icons.tsx";
import { MarkdownView } from "./MarkdownView.tsx";

interface WorkspaceInspectorProps {
  open: boolean;
  api: LinkAPI | null;
  threadId: string | null;
  harnessId?: string;
  artifacts: ArtifactSummary[];
  onClose: () => void;
}

type TabKey = "files" | "git" | "artifacts";

export function WorkspaceInspector({ open, api, threadId, harnessId, artifacts, onClose }: WorkspaceInspectorProps) {
  const [tab, setTab] = useState<TabKey>("files");
  const [currentPath, setCurrentPath] = useState("");
  const [entries, setEntries] = useState<WorkspaceEntry[]>([]);
  const [selectedFile, setSelectedFile] = useState<WorkspaceFile | null>(null);
  const [git, setGit] = useState<GitSummary | null>(null);
  const [busy, setBusy] = useState(false);
  const [downloading, setDownloading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setCurrentPath("");
    setEntries([]);
    setSelectedFile(null);
    setGit(null);
    setError(null);
  }, [threadId]);

  useEffect(() => {
    if (!open || !api || !threadId) return;
    let cancelled = false;
    setBusy(true);
    setError(null);

    if (tab === "files") {
      void api.listWorkspace(threadId, currentPath, harnessId)
        .then(res => { if (!cancelled) setEntries(res.entries); })
        .catch(err => { if (!cancelled) setError(err instanceof Error ? err.message : "无法读取目录"); })
        .finally(() => { if (!cancelled) setBusy(false); });
    } else if (tab === "git") {
      void api.readWorkspaceGit(threadId, harnessId)
        .then(res => { if (!cancelled) setGit(res); })
        .catch(err => { if (!cancelled) setError(err instanceof Error ? err.message : "无法读取 Git 状态"); })
        .finally(() => { if (!cancelled) setBusy(false); });
    } else {
      setBusy(false);
    }
    return () => { cancelled = true; };
  }, [open, api, threadId, harnessId, tab, currentPath]);

  const openFile = async (relativePath: string) => {
    if (!api || !threadId) return;
    setBusy(true);
    setError(null);
    try {
      const file = await api.readWorkspaceFile(threadId, relativePath, harnessId);
      setSelectedFile(file);
    } catch (err) {
      setError(err instanceof Error ? err.message : "无法读取文件");
    } finally {
      setBusy(false);
    }
  };

  const downloadFile = async (file: WorkspaceFile) => {
    if (!api || !threadId || downloading) return;
    setDownloading(true);
    setError(null);
    let url = "";
    try {
      const downloaded = await api.downloadWorkspaceFile(threadId, file.relativePath, harnessId);
      const buffer = new Uint8Array(downloaded.bytes).buffer;
      const blob = new Blob([buffer], { type: "application/octet-stream" });
      url = URL.createObjectURL(blob);
      const anchor = document.createElement("a");
      anchor.href = url;
      anchor.download = file.name || "download";
      document.body.appendChild(anchor);
      anchor.click();
      anchor.remove();
    } catch (err) {
      setError(err instanceof Error ? err.message : "下载文件失败");
    } finally {
      if (url) URL.revokeObjectURL(url);
      setDownloading(false);
    }
  };

  const goParent = () => {
    if (selectedFile) {
      setSelectedFile(null);
      return;
    }
    if (!currentPath) return;
    const parts = currentPath.split("/").filter(Boolean);
    parts.pop();
    setCurrentPath(parts.join("/"));
  };

  return (
    <aside className={`inspector${open ? " open" : ""}`} aria-label="工作区侧栏">
      <div className="inspector-head">
        <div className="segmented-control" role="tablist" aria-label="工作区视图">
          <button
            type="button"
            role="tab"
            aria-selected={tab === "files"}
            className={`seg-item${tab === "files" ? " active" : ""}`}
            onClick={() => setTab("files")}
          >
            文件
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={tab === "git"}
            className={`seg-item${tab === "git" ? " active" : ""}`}
            onClick={() => setTab("git")}
          >
            Git
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={tab === "artifacts"}
            className={`seg-item${tab === "artifacts" ? " active" : ""}`}
            onClick={() => setTab("artifacts")}
          >
            产出物（{artifacts.length}）
          </button>
        </div>
        <button
          type="button"
          className="icon-btn"
          aria-label="收起工作区"
          title="收起工作区"
          onClick={onClose}
        >
          <IconX />
        </button>
      </div>

      <div className="inspector-body scroller">
        {!threadId ? (
          <p className="conv-subtitle">先打开一条对话以查看关联工作区。</p>
        ) : (
          <>
            {error && <div className="error-banner">{error}</div>}
            {busy && <p className="conv-subtitle">正在同步工作区…</p>}

            {tab === "files" && (
              selectedFile ? (
                <>
                  <div className="inspector-bar">
                    <button type="button" className="btn btn-sm" onClick={() => setSelectedFile(null)}>
                      <IconArrowLeft />
                      <span>返回列表</span>
                    </button>
                    <div className="inspector-bar-actions">
                      <span className="badge tabular">{selectedFile.sizeBytes} B</span>
                      <button
                        type="button"
                        className="btn btn-sm btn-subtle"
                        disabled={downloading}
                        onClick={() => void downloadFile(selectedFile)}
                      >
                        <IconDownload />
                        <span>{downloading ? "下载中…" : "下载"}</span>
                      </button>
                    </div>
                  </div>
                  <strong className="inspector-filepath">{selectedFile.relativePath}</strong>
                  {selectedFile.binary ? (
                    <div className="binary-file-notice">
                      <p className="conv-subtitle">二进制文件暂不提供文本预览，可直接下载到本地查看。</p>
                      <button
                        type="button"
                        className="btn btn-sm btn-primary"
                        disabled={downloading}
                        onClick={() => void downloadFile(selectedFile)}
                      >
                        <IconDownload />
                        <span>{downloading ? "正在下载…" : "下载文件"}</span>
                      </button>
                    </div>
                  ) : selectedFile.name.toLowerCase().endsWith(".md") ? (
                    <div className="msg-assistant">
                      <MarkdownView text={selectedFile.content} />
                    </div>
                  ) : (
                    <pre className="code-pre scroller">{selectedFile.content}</pre>
                  )}
                  {selectedFile.truncated && <p className="conv-subtitle">内容已按传输上限截断展示。</p>}
                </>
              ) : (
                <>
                  {currentPath && (
                    <button type="button" className="btn btn-sm" onClick={goParent}>
                      <IconArrowLeft />
                      <span>返回上级（{currentPath}）</span>
                    </button>
                  )}
                  {entries.length === 0 && !busy && <p className="conv-subtitle">目录为空</p>}
                  {entries.map(entry => (
                    <button
                      key={entry.relativePath}
                      type="button"
                      className="file-row"
                      onClick={() => {
                        if (entry.kind === "directory") setCurrentPath(entry.relativePath);
                        else void openFile(entry.relativePath);
                      }}
                    >
                      <span className="file-row-main">
                        {entry.kind === "directory" ? <IconFolder className="file-icon" /> : <IconFile className="file-icon muted-icon" />}
                        <span className="file-row-name">{entry.name}</span>
                      </span>
                      <span className="conv-subtitle tabular">
                        {entry.kind === "file" && entry.sizeBytes !== undefined ? `${entry.sizeBytes} B` : <IconChevronRight />}
                      </span>
                    </button>
                  ))}
                </>
              )
            )}

            {tab === "git" && git && (
              git.status === "unavailable" ? (
                <p className="conv-subtitle">{git.reason || "当前目录不是 Git 仓库"}</p>
              ) : (
                <>
                  <div className="inspector-bar">
                    <span className="badge badge-accent">分支：{git.branch}</span>
                    <span className="conv-subtitle tabular">{git.files.length} 处改动</span>
                  </div>
                  {git.files.map(f => (
                    <div key={f.path} className="file-row">
                      <span className="file-row-name">{f.path}</span>
                      <span className="badge">{f.index}{f.workingTree}</span>
                    </div>
                  ))}
                  {git.unstagedDiff && (
                    <>
                      <span className="field-label">未暂存差异</span>
                      <pre className="code-pre scroller">{git.unstagedDiff}</pre>
                    </>
                  )}
                  {git.stagedDiff && (
                    <>
                      <span className="field-label">已暂存差异</span>
                      <pre className="code-pre scroller">{git.stagedDiff}</pre>
                    </>
                  )}
                </>
              )
            )}

            {tab === "artifacts" && (
              artifacts.length === 0 ? (
                <p className="conv-subtitle">当前对话暂未记录修改或引用文件。</p>
              ) : (
                artifacts.map(art => (
                  <button
                    key={art.relativePath}
                    type="button"
                    className="file-row"
                    onClick={() => {
                      setTab("files");
                      void openFile(art.relativePath);
                    }}
                  >
                    <span className="file-row-main">
                      <IconFile className="file-icon muted-icon" />
                      <span className="file-row-name">{art.relativePath}</span>
                    </span>
                    <span className="badge">{art.kind === "changed" ? "变更" : "引用"}</span>
                  </button>
                ))
              )
            )}
          </>
        )}
      </div>
    </aside>
  );
}
