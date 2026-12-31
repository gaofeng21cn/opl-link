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
): { label: string; tone: "direct" | "relay" | "amber" | "neutral"; pathDetail: string; techDetail: string } {
  if (!hasActiveHost) {
    return { label: "等待设备", tone: "neutral", pathDetail: "尚未选中在线设备", techDetail: "未建立传输通道" };
  }
  if (state === "connected") {
    if (stats?.state === "connected") {
      switch (stats.mode) {
        case "lan":
          return { label: "局域网直连", tone: "direct", pathDetail: "同局域网直连，响应最快且不经云端中转", techDetail: "WebRTC DataChannel (LAN) · Noise_IK" };
        case "p2p":
          return { label: "点对点直连", tone: "direct", pathDetail: "直接建立安全直连通道", techDetail: "WebRTC DataChannel (P2P) · Noise_IK" };
        case "turn":
          return { label: "云端安全中转", tone: "relay", pathDetail: "通过 OPL Cloud 安全节点中转转发", techDetail: "WebRTC TURN 中继 · Noise_IK" };
        default:
          return { label: "云端安全中转", tone: "relay", pathDetail: "经 OPL Cloud 安全连接服务加密转发", techDetail: "WSS Relay (link.medopl.com) · Noise_IK" };
      }
    }
    return { label: "已连接", tone: "direct", pathDetail: "与目标设备的安全会话已就绪", techDetail: "Noise_IK 安全通道" };
  }
  if (state === "connecting") {
    return { label: "连接中…", tone: "neutral", pathDetail: "正在协商连接路径并验证设备身份", techDetail: "正在进行安全握手" };
  }
  if (state === "reconnecting") {
    return { label: "重连中", tone: "amber", pathDetail: "网络波动，正在自动恢复连接", techDetail: "重连安全通道中" };
  }
  if (state === "offline") {
    return { label: "设备离线", tone: "amber", pathDetail: "目标设备暂未响应，上线后自动恢复", techDetail: "目标设备不在线" };
  }
  return { label: "未连接", tone: "neutral", pathDetail: "尚未建立连接", techDetail: "空闲" };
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
            <dt>连接路径</dt>
            <dd>
              <strong>{info.label}</strong>
              <span className="conn-dl-note">{info.pathDetail}</span>
            </dd>
          </div>
          <div className="conn-dl-row">
            <dt>安全保护</dt>
            <dd className="conn-dl-inline">
              <IconShieldLock className="conn-lock-icon" />
              <span>安全加密传输已启用</span>
              <span className="badge conn-e2ee-pill">Noise_IK</span>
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

        <details className="conn-tech-details">
          <summary>技术连接详情</summary>
          <div className="conn-tech-body">{info.techDetail}</div>
        </details>

        <p className="conn-popover-hint">
          流量为浏览器本地估算的中转业务字节（跨设备累加并保存在本浏览器），不含底层通信开销，也不代表 OPL Cloud 账单。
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
