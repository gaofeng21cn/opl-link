import { useId, useRef } from "react";
import type { TransportStats } from "../protocol/index.ts";
import { formatByteSize } from "../ui-helpers.ts";
import { IconRefresh, IconShieldLock } from "./Icons.tsx";

export type ConnectionPhase = "idle" | "connecting" | "connected" | "reconnecting" | "offline";

interface ConnectionStatusPopoverProps {
  connectionState: ConnectionPhase;
  hasActiveHost: boolean;
  transportStats: TransportStats | null;
  cumulativeRelayBytes: number;
  activeHostLabel: string;
  onReconnect: () => void;
  onResetRelayUsage: () => void;
}

function hidePopoverSafe(el: HTMLDivElement | null) {
  if (!el) return;
  try {
    el.hidePopover?.();
  } catch { /* ignore when unsupported or closed */ }
}

function capsuleAppearance(
  state: ConnectionPhase,
  hasActiveHost: boolean,
  stats: TransportStats | null,
): { label: string; tone: "direct" | "relay" | "amber" | "neutral"; pathDetail: string } {
  if (!hasActiveHost) {
    return { label: "等待电脑", tone: "neutral", pathDetail: "尚未选中在线电脑" };
  }
  if (state === "connected") {
    if (stats?.state === "connected") {
      switch (stats.mode) {
        case "lan":
          return { label: "局域网直连", tone: "direct", pathDetail: "同局域网 WebRTC 直连，不经过云端中继" };
        case "p2p":
          return { label: "互联网直连", tone: "direct", pathDetail: "P2P WebRTC 直连，端到端数据通道" };
        case "turn":
          return { label: "TURN 中继", tone: "relay", pathDetail: "经加密 TURN 节点中继转发" };
        default:
          return { label: "加密中转", tone: "relay", pathDetail: "经 link.medopl.com 加密 WebSocket 中转" };
      }
    }
    return { label: "已连接", tone: "direct", pathDetail: "与电脑端加密会话已建立" };
  }
  if (state === "connecting") {
    return { label: "正在握手…", tone: "neutral", pathDetail: "正在协商传输路径与加密密钥" };
  }
  if (state === "reconnecting") {
    return { label: "重连中", tone: "amber", pathDetail: "连接暂时中断，正在恢复通道" };
  }
  if (state === "offline") {
    return { label: "电脑离线", tone: "amber", pathDetail: "电脑端未响应，等待恢复在线" };
  }
  return { label: "未连接", tone: "neutral", pathDetail: "尚未建立远程连接" };
}

export function ConnectionStatusPopover({
  connectionState,
  hasActiveHost,
  transportStats,
  cumulativeRelayBytes,
  activeHostLabel,
  onReconnect,
  onResetRelayUsage,
}: ConnectionStatusPopoverProps) {
  const popId = useId();
  const popRef = useRef<HTMLDivElement | null>(null);
  const info = capsuleAppearance(connectionState, hasActiveHost, transportStats);

  return (
    <>
      <button
        type="button"
        className={`conn-capsule is-${info.tone}`}
        popoverTarget={popId}
        aria-label={`连接状态：${info.label}，点击查看加密与中转流量详情`}
        title="查看连接路径、加密状态与中转流量"
      >
        <span className="conn-capsule-dot" aria-hidden="true" />
        <span className="conn-capsule-label">{info.label}</span>
      </button>

      <div
        id={popId}
        ref={popRef}
        popover="auto"
        className="popover-panel popover-down popover-end conn-popover"
      >
        <div className="conn-popover-head">
          <div className="conn-popover-title">连接与加密状态</div>
          {activeHostLabel && <span className="badge">{activeHostLabel}</span>}
        </div>

        <dl className="conn-dl">
          <div className="conn-dl-row">
            <dt>传输路径</dt>
            <dd>
              <strong>{info.label}</strong>
              <span className="conn-dl-note">{info.pathDetail}</span>
            </dd>
          </div>
          <div className="conn-dl-row">
            <dt>加密方式</dt>
            <dd className="conn-dl-inline">
              <IconShieldLock className="conn-lock-icon" />
              <span>Noise IK 端到端加密</span>
            </dd>
          </div>
          <div className="conn-dl-row">
            <dt>本次会话中转</dt>
            <dd className="tabular">{formatByteSize(transportStats?.sessionRelayBytes ?? 0)}</dd>
          </div>
          <div className="conn-dl-row">
            <dt>浏览器累计中转</dt>
            <dd className="tabular">{formatByteSize(cumulativeRelayBytes)}</dd>
          </div>
        </dl>

        <p className="conn-popover-hint">
          流量为浏览器本地估算的中转加密业务字节（跨电脑累加并保存在本浏览器），不含传输层协议开销，也不代表云端账单。
        </p>

        <div className="conn-popover-actions">
          <button
            type="button"
            className="btn btn-sm btn-subtle"
            disabled={!hasActiveHost}
            onClick={() => {
              hidePopoverSafe(popRef.current);
              onReconnect();
            }}
          >
            <IconRefresh />
            <span>重新连接</span>
          </button>
          <button
            type="button"
            className="btn btn-sm btn-ghost"
            onClick={() => {
              hidePopoverSafe(popRef.current);
              onResetRelayUsage();
            }}
          >
            清零累计
          </button>
        </div>
      </div>
    </>
  );
}
