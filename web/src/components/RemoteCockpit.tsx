import { useState, type ReactNode } from "react";
import type { HarnessDescriptor, ThreadSummary } from "../protocol/index.ts";
import {
  describePendingRequest, formatHarnessExecutionName, formatRelativeTime, threadDisplayInfo, threadSourceBadge,
  type CockpitPendingItem, type CockpitSummary, type HostPlatformKind,
} from "../ui-helpers.ts";
import type { ConnectionPhase } from "./ConnectionStatusPopover.tsx";
import { IconActivity, IconChevronDown, IconChevronRight, IconRefresh, IconShieldLock } from "./Icons.tsx";
import { HostPlatformIcon } from "./OplBrandChrome.tsx";

const DEFAULT_VISIBLE_RUNNING = 6;

interface RemoteCockpitProps {
  activeHostId: string | null;
  activeHostLabel: string;
  activeHostPlatform?: HostPlatformKind;
  connectedHostsCount?: number;
  onlineHostsCount?: number;
  effectiveWorkspaceName: string;
  activeHarness: HarnessDescriptor | null;
  connectionState: ConnectionPhase;
  summary: CockpitSummary;
  hostError: string | null;
  onReconnect: () => void;
  onSelectPending: (item: CockpitPendingItem) => void;
  onOpenThread: (hostId: string, thread: ThreadSummary) => void;
  composerNode: ReactNode;
}

function pathBasename(raw: string | undefined): string {
  if (!raw) return "";
  return raw.replace(/\/+$/, "").split(/[\\/]/).filter(Boolean).pop() || raw;
}

export function RemoteCockpit({
  activeHostId,
  activeHostLabel,
  activeHostPlatform = "device",
  connectedHostsCount = 1,
  onlineHostsCount = 1,
  effectiveWorkspaceName,
  activeHarness,
  connectionState,
  summary,
  hostError,
  onReconnect,
  onSelectPending,
  onOpenThread,
  composerNode,
}: RemoteCockpitProps) {
  const [showAllRunning, setShowAllRunning] = useState(false);
  const pendingCount = summary.pendingRequests.length;
  const runningCount = summary.runningThreads.length;
  const visibleRunning = showAllRunning
    ? summary.runningThreads
    : summary.runningThreads.slice(0, DEFAULT_VISIBLE_RUNNING);
  const hiddenRunningCount = Math.max(0, runningCount - DEFAULT_VISIBLE_RUNNING);

  const scopeHint = onlineHostsCount > 1 && connectedHostsCount < onlineHostsCount
    ? `已汇总 ${connectedHostsCount}/${onlineHostsCount} 台已打开设备（切至其他在线设备即加入总览）`
    : "";
  const statusBits = [
    pendingCount > 0 ? `${pendingCount} 项待审批` : "",
    runningCount > 0 ? `${runningCount} 项运行中` : "",
    pendingCount === 0 && runningCount === 0 && effectiveWorkspaceName ? `默认目录 ${effectiveWorkspaceName}` : "",
    pendingCount === 0 && runningCount === 0 && activeHarness ? `默认工具 · ${formatHarnessExecutionName(activeHarness)}` : "",
    scopeHint,
  ].filter(Boolean);

  return (
    <div className="cockpit-stage">
      <div className="cockpit-hero">
        <span className="cockpit-device-badge" aria-hidden="true">
          <HostPlatformIcon kind={activeHostPlatform} className="cockpit-mark-svg" />
        </span>
        <div className="cockpit-hero-copy">
          <h2 className="cockpit-title">{activeHostLabel || "接下来，做点什么？"}</h2>
          <p className="cockpit-subtitle">
            {statusBits.length > 0 ? statusBits.join(" · ") : "查看待审批与进行中任务，或直接向当前设备发起新任务"}
          </p>
        </div>
      </div>

      {hostError && (
        <div className="error-banner error-banner-with-action" role="alert">
          <span>{hostError}</span>
          {connectionState !== "connected" && (
            <button type="button" className="btn btn-sm btn-subtle" onClick={onReconnect}>
              <IconRefresh />
              <span>重新连接</span>
            </button>
          )}
        </div>
      )}

      {pendingCount > 0 && (
        <section className="cockpit-section" aria-labelledby="cockpit-pending-heading">
          <div className="cockpit-section-head">
            <h3 id="cockpit-pending-heading" className="cockpit-section-title">
              <IconShieldLock className="cockpit-section-icon is-amber" />
              <span>需要你的审批与回复</span>
            </h3>
            <span className="badge badge-amber tabular">{pendingCount}</span>
          </div>
          <div className="cockpit-grid">
            {summary.pendingRequests.map(item => {
              const info = describePendingRequest(item.request);
              const crossHost = item.hostId !== activeHostId;
              return (
                <button
                  key={`${item.hostId}:${String(item.request.id)}`}
                  type="button"
                  className="cockpit-card is-pending"
                  onClick={() => onSelectPending(item)}
                >
                  <div className="cockpit-card-top">
                    <span className="badge badge-amber">{info.kindLabel}</span>
                    {crossHost && <span className="badge">{item.hostLabel}</span>}
                    <span className="cockpit-card-cta">去处理 →</span>
                  </div>
                  <div className="cockpit-card-title">{item.threadTitle}</div>
                  <div className="cockpit-card-desc">{info.summary}</div>
                </button>
              );
            })}
          </div>
        </section>
      )}

      {runningCount > 0 && (
        <section className="cockpit-section" aria-labelledby="cockpit-running-heading">
          <div className="cockpit-section-head">
            <h3 id="cockpit-running-heading" className="cockpit-section-title">
              <IconActivity className="cockpit-section-icon is-accent" />
              <span>正在运行的任务</span>
            </h3>
            <span className="badge tabular">{runningCount}</span>
          </div>
          <div className="cockpit-grid">
            {visibleRunning.map(item => {
              const display = threadDisplayInfo(item.thread);
              const project = pathBasename(item.thread.workspace || item.thread.cwd);
              const agentBadge = threadSourceBadge(item.thread, "all");
              const crossHost = item.hostId !== activeHostId;
              return (
                <button
                  key={`${item.hostId}:${item.thread.id}`}
                  type="button"
                  className="cockpit-card"
                  onClick={() => onOpenThread(item.hostId, item.thread)}
                >
                  <div className="cockpit-card-top">
                    <span className="cockpit-running-pill">
                      <span className="status-dot running" aria-hidden="true" />
                      <span>进行中</span>
                    </span>
                    {crossHost && <span className="badge">{item.hostLabel}</span>}
                    {agentBadge && <span className="badge">{agentBadge}</span>}
                  </div>
                  <div className="cockpit-card-title">{display.title}</div>
                  <div className="cockpit-card-meta">
                    {project && <span>{project}</span>}
                    {project && item.thread.updatedAt ? <span aria-hidden="true">·</span> : null}
                    {item.thread.updatedAt ? <span className="tabular">{formatRelativeTime(item.thread.updatedAt)}</span> : null}
                  </div>
                </button>
              );
            })}
          </div>
          {runningCount > DEFAULT_VISIBLE_RUNNING && (
            <button
              type="button"
              className="btn btn-sm btn-ghost cockpit-expand-btn"
              aria-expanded={showAllRunning}
              onClick={() => setShowAllRunning(v => !v)}
            >
              <span>
                {showAllRunning
                  ? "收起部分运行中任务"
                  : `展开其余 ${hiddenRunningCount} 项运行中任务（共 ${runningCount} 项）`}
              </span>
              <IconChevronDown className={`cockpit-expand-caret${showAllRunning ? " open" : ""}`} />
            </button>
          )}
        </section>
      )}

      <section className="cockpit-section" aria-label="快速新建对话">
        {composerNode}
      </section>

      {summary.recentThreads.length > 0 && (
        <section className="cockpit-section" aria-labelledby="cockpit-recent-heading">
          <div className="cockpit-section-head">
            <h3 id="cockpit-recent-heading" className="cockpit-section-title">最近对话</h3>
            <span className="cockpit-section-hint">点击继续查看或接续工作</span>
          </div>
          <div className="cockpit-recent-list">
            {summary.recentThreads.map(item => {
              const display = threadDisplayInfo(item.thread);
              const project = pathBasename(item.thread.workspace || item.thread.cwd);
              const agentBadge = threadSourceBadge(item.thread, "all");
              return (
                <button
                  key={`${item.hostId}:${item.thread.id}`}
                  type="button"
                  className="cockpit-recent-row"
                  onClick={() => onOpenThread(item.hostId, item.thread)}
                >
                  <span className="cockpit-recent-main">
                    <span className="cockpit-recent-title">{display.title}</span>
                    {project && <span className="cockpit-recent-project">· {project}</span>}
                  </span>
                  <span className="cockpit-recent-trailing">
                    {agentBadge && <span className="badge">{agentBadge}</span>}
                    {item.thread.updatedAt ? (
                      <span className="cockpit-recent-time tabular">{formatRelativeTime(item.thread.updatedAt)}</span>
                    ) : null}
                    <IconChevronRight className="muted-icon" />
                  </span>
                </button>
              );
            })}
          </div>
        </section>
      )}
    </div>
  );
}
