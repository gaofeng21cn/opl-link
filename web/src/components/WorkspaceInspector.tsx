import { useEffect, useState, type RefObject } from "react";
import type { ArtifactSummary, GitSummary, LinkAPI, WorkspaceEntry, WorkspaceFile } from "../protocol/index.ts";
import { formatByteSize } from "../ui-helpers.ts";
import { DiffView } from "./DiffView.tsx";
import { IconArrowLeft, IconChevronRight, IconDownload, IconFile, IconFolder, IconX } from "./Icons.tsx";
import { MarkdownView } from "./MarkdownView.tsx";

export type InspectorTabKey = "files" | "git" | "artifacts";

interface WorkspaceInspectorProps {
  open: boolean;
  api: LinkAPI | null;
  threadId: string | null;
  harnessId?: string;
  artifacts: ArtifactSummary[];
  activeTab?: InspectorTabKey;
  onTabChange?: (tab: InspectorTabKey) => void;
  asideRef?: RefObject<HTMLElement | null>;
  onClose: () => void;
}

export function WorkspaceInspector({
  open,
  api,
  threadId,
  harnessId,
  artifacts,
  activeTab,
  onTabChange,
  asideRef,
  onClose,
}: WorkspaceInspectorProps) {
  const [internalTab, setInternalTab] = useState<InspectorTabKey>("files");
  const tab = activeTab ?? internalTab;
  const selectTab = (next: InspectorTabKey) => {
    setInternalTab(next);
    onTabChange?.(next);
  };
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
    <aside ref={asideRef} className={`inspector${open ? " open" : ""}`} aria-label="工作区侧栏">
      <div className="inspector-head">
        <div className="segmented-control" role="tablist" aria-label="工作区视图">
          <button
            type="button"
            role="tab"
            aria-selected={tab === "files"}
            className={`seg-item${tab === "files" ? " active" : ""}`}
            onClick={() => selectTab("files")}
          >
            文件
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={tab === "git"}
            className={`seg-item${tab === "git" ? " active" : ""}`}
            onClick={() => selectTab("git")}
          >
            Git
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={tab === "artifacts"}
            className={`seg-item${tab === "artifacts" ? " active" : ""}`}
            onClick={() => selectTab("artifacts")}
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
          <p className="inspector-empty">先打开一条对话以查看关联工作区。</p>
        ) : (
          <>
            {error && <div className="error-banner" role="alert">{error}</div>}
            {busy && <p className="inspector-empty">正在同步工作区…</p>}

            {tab === "files" && (
              selectedFile ? (
                <>
                  <div className="inspector-bar">
                    <button type="button" className="btn btn-sm" onClick={() => setSelectedFile(null)}>
                      <IconArrowLeft />
                      <span>返回列表</span>
                    </button>
                    <div className="inspector-bar-actions">
                      <span className="badge tabular">{formatByteSize(selectedFile.sizeBytes)}</span>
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
                      <p className="inspector-empty">二进制文件暂不提供文本预览，可直接下载到本地查看。</p>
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
                  {selectedFile.truncated && <p className="inspector-empty">内容已按传输上限截断展示。</p>}
                </>
              ) : (
                <>
                  {currentPath && (
                    <button type="button" className="btn btn-sm" onClick={goParent}>
                      <IconArrowLeft />
                      <span>返回上级（{currentPath}）</span>
                    </button>
                  )}
                  {entries.length === 0 && !busy && <p className="inspector-empty">目录为空</p>}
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
                      <span className="thread-item-trailing">
                        {entry.kind === "file" && entry.sizeBytes !== undefined ? (
                          <span className="thread-item-time tabular">{formatByteSize(entry.sizeBytes)}</span>
                        ) : (
                          <IconChevronRight className="muted-icon" />
                        )}
                      </span>
                    </button>
                  ))}
                </>
              )
            )}

            {tab === "git" && git && (
              git.status === "unavailable" ? (
                <p className="inspector-empty">{git.reason || "当前目录不是 Git 仓库"}</p>
              ) : (
                <>
                  <div className="inspector-bar">
                    <span className="badge badge-accent">分支：{git.branch}</span>
                    <span className="inspector-empty tabular">{git.files.length} 处改动</span>
                  </div>
                  {git.files.map(f => {
                    const isDeleted = f.index === "D" || f.workingTree === "D";
                    return (
                      <button
                        key={f.path}
                        type="button"
                        className="file-row"
                        disabled={isDeleted}
                        title={isDeleted ? "该文件已在工作区删除，请在下方查看差异" : `打开 ${f.path}`}
                        onClick={() => {
                          selectTab("files");
                          void openFile(f.path);
                        }}
                      >
                        <span className="file-row-main">
                          <IconFile className="file-icon muted-icon" />
                          <span className="file-row-name">{f.path}</span>
                        </span>
                        <span className="badge">{f.index}{f.workingTree}</span>
                      </button>
                    );
                  })}
                  {git.unstagedDiff && (
                    <>
                      <span className="field-label">未暂存差异</span>
                      <DiffView diff={git.unstagedDiff} label="未暂存差异" />
                    </>
                  )}
                  {git.stagedDiff && (
                    <>
                      <span className="field-label">已暂存差异</span>
                      <DiffView diff={git.stagedDiff} label="已暂存差异" />
                    </>
                  )}
                </>
              )
            )}

            {tab === "artifacts" && (
              artifacts.length === 0 ? (
                <p className="inspector-empty">当前对话暂未记录修改或引用文件。</p>
              ) : (
                artifacts.map(art => (
                  <button
                    key={art.relativePath}
                    type="button"
                    className="file-row"
                    onClick={() => {
                      selectTab("files");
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
