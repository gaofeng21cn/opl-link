import { useEffect, useId, useRef, useState } from "react";
import { checkAppUpdate, getNativeCapabilities, getNativeInfo } from "../native/bridge.ts";
import type { AccountSummary } from "../protocol/index.ts";
import { formatByteSize } from "../ui-helpers.ts";
import { getWebBuildId, OPL_LINK_VERSION } from "../version.ts";
import { IconCheck, IconCopy, IconGlobe, IconKey, IconLogOut, IconRefresh, IconShieldLock, IconSliders, IconX } from "./Icons.tsx";
import {
  buildOplProductUrl, readOplThemePreference, setOplThemePreference, type OplThemePreference,
} from "./OplBrandChrome.tsx";

interface AccountSummaryDialogProps {
  open: boolean;
  email: string;
  accountSummary: AccountSummary | null;
  activeHostLabel: string;
  connectionSummary: string;
  onClose: () => void;
  onOpenSettings: () => void;
  onLogout: () => void;
}

export function AccountSummaryDialog({
  open,
  email,
  accountSummary,
  activeHostLabel,
  connectionSummary,
  onClose,
  onOpenSettings,
  onLogout,
}: AccountSummaryDialogProps) {
  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const titleId = useId();

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    dialog.setAttribute("closedby", "any");
    if (open && !dialog.open) dialog.showModal();
    else if (!open && dialog.open) dialog.close();
  }, [open]);

  const cloudUrl = accountSummary?.origins.cloud || buildOplProductUrl("cloud");
  const gatewayUrl = accountSummary?.origins.gateway || buildOplProductUrl("gateway");
  const statusUrl = accountSummary?.origins.status || buildOplProductUrl("status");
  const relayInfo = accountSummary?.entitlements.linkRelay;
  const remoteInfo = accountSummary?.entitlements.linkRemote;
  const relayStatusText = !relayInfo?.available
    ? "已通过 OPL Cloud 认证"
    : relayInfo.enabled
      ? relayInfo.turnEnabled
        ? "已开通安全中转与 TURN 加速"
        : "已开通安全中转"
      : "未开通安全中转（仅支持直连）";
  const remoteDisabled = remoteInfo?.available === true && remoteInfo.enabled === false;
  const relayDisabled = relayInfo?.available === true && relayInfo.enabled === false;

  return (
    <dialog
      ref={dialogRef}
      className="account-dialog"
      aria-labelledby={titleId}
      onClose={onClose}
      onClick={event => {
        if (event.target === dialogRef.current) dialogRef.current.close();
      }}
    >
      <div className="dialog-head">
        <div>
          <h1 id={titleId} className="dialog-title">OPL Cloud 账号与服务</h1>
          <div className="dialog-subtitle">OPL Cloud 与 OPL Gateway 共用同一账号</div>
        </div>
        <form method="dialog">
          <button type="submit" className="icon-btn" aria-label="关闭">
            <IconX />
          </button>
        </form>
      </div>

      <div className="dialog-body scroller">
        <div className="privacy-note">
          <IconShieldLock className="privacy-note-icon" />
          <span>
            当前通过 OPL Cloud 单点登录授权，账号额度与模型权限在 OPL Cloud 与 OPL Gateway 间统一生效。
          </span>
        </div>

        <div className="account-kv-list">
          <div className="account-kv-row">
            <span className="account-kv-label">当前账号</span>
            <span className="account-kv-value">{accountSummary?.account.email || email}</span>
          </div>
          {accountSummary?.account.name && (
            <div className="account-kv-row">
              <span className="account-kv-label">账号名称</span>
              <span className="account-kv-value">{accountSummary.account.name}</span>
            </div>
          )}
          <div className="account-kv-row">
            <span className="account-kv-label">OPL Link 服务</span>
            <span className="account-kv-value">{remoteDisabled ? "未启用" : relayStatusText}</span>
          </div>
          <div className="account-kv-row">
            <span className="account-kv-label">当前设备连接</span>
            <span className="account-kv-value">
              {activeHostLabel ? `${activeHostLabel} · ${connectionSummary}` : connectionSummary}
            </span>
          </div>
        </div>

        {(remoteDisabled || relayDisabled) && (
          <a className="btn btn-primary" href={cloudUrl} target="_blank" rel="noopener noreferrer">
            前往 OPL Cloud 开通服务
          </a>
        )}

        <div className="account-links-row" aria-label="OPL 生态入口">
          <a className="btn btn-sm btn-subtle" href={cloudUrl} target="_blank" rel="noopener noreferrer">
            <IconGlobe />
            <span>OPL Cloud 控制台</span>
          </a>
          <a className="btn btn-sm btn-subtle" href={gatewayUrl} target="_blank" rel="noopener noreferrer">
            <IconKey />
            <span>OPL Gateway 模型与计费</span>
          </a>
          <a className="btn btn-sm btn-subtle" href={statusUrl} target="_blank" rel="noopener noreferrer">
            <span>服务状态</span>
          </a>
        </div>
      </div>

      <div className="dialog-foot">
        <button
          type="button"
          className="btn btn-subtle"
          onClick={() => {
            onClose();
            onOpenSettings();
          }}
        >
          <IconSliders />
          <span>设置与诊断</span>
        </button>
        <button
          type="button"
          className="btn btn-danger"
          onClick={() => {
            onClose();
            onLogout();
          }}
        >
          <IconLogOut />
          <span>退出登录</span>
        </button>
      </div>
    </dialog>
  );
}

interface LinkSettingsDialogProps {
  open: boolean;
  email: string;
  relayOrigin: string;
  activeHostLabel: string;
  connectionSummary: string;
  cumulativeRelayBytes: number;
  onResetRelayUsage: () => void;
  onClose: () => void;
}

export function LinkSettingsDialog({
  open,
  email,
  relayOrigin,
  activeHostLabel,
  connectionSummary,
  cumulativeRelayBytes,
  onResetRelayUsage,
  onClose,
}: LinkSettingsDialogProps) {
  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const titleId = useId();
  const [themePref, setThemePref] = useState<OplThemePreference>(() => readOplThemePreference());
  const [copied, setCopied] = useState(false);
  const [updateChecking, setUpdateChecking] = useState(false);
  const [updateMessage, setUpdateMessage] = useState<string | null>(null);
  const nativeInfo = getNativeInfo();
  const nativeCaps = getNativeCapabilities();

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    dialog.setAttribute("closedby", "any");
    if (open && !dialog.open) {
      setThemePref(readOplThemePreference());
      setCopied(false);
      setUpdateMessage(null);
      dialog.showModal();
    } else if (!open && dialog.open) {
      dialog.close();
    }
  }, [open]);

  const selectTheme = (next: OplThemePreference) => {
    setOplThemePreference(next);
    setThemePref(next);
  };

  const handleCheckUpdate = async () => {
    setUpdateChecking(true);
    setUpdateMessage(null);
    try {
      const res = await checkAppUpdate();
      setUpdateMessage(res.message || "当前已是最新版本。");
    } catch (err) {
      setUpdateMessage(err instanceof Error && err.message ? err.message : "检查更新失败，请稍后重试。");
    } finally {
      setUpdateChecking(false);
    }
  };

  const copyDiagnostics = async () => {
    const payload = JSON.stringify({
      client: nativeInfo ? `OPL Link (${nativeInfo.platform.toUpperCase()})` : "OPL Link Web",
      version: nativeInfo?.version || OPL_LINK_VERSION,
      buildId: nativeInfo ? undefined : getWebBuildId(),
      account: email,
      relayOrigin: relayOrigin || buildOplProductUrl("link"),
      activeHost: activeHostLabel || null,
      connection: connectionSummary,
      cumulativeRelayBytes,
    }, null, 2);
    try {
      await navigator.clipboard.writeText(payload);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      setCopied(false);
    }
  };

  return (
    <dialog
      ref={dialogRef}
      className="account-dialog"
      aria-labelledby={titleId}
      onClose={onClose}
      onClick={event => {
        if (event.target === dialogRef.current) dialogRef.current.close();
      }}
    >
      <div className="dialog-head">
        <div>
          <h1 id={titleId} className="dialog-title">设置与诊断</h1>
          <div className="dialog-subtitle">
            {nativeInfo ? `OPL Link (${nativeInfo.platform.toUpperCase()}) ${nativeInfo.version} 偏好与连接信息` : `OPL Link Web ${OPL_LINK_VERSION} 偏好与连接信息`}
          </div>
        </div>
        <form method="dialog">
          <button type="submit" className="icon-btn" aria-label="关闭">
            <IconX />
          </button>
        </form>
      </div>

      <div className="dialog-body scroller">
        <div className="field-group">
          <span className="field-label">外观主题</span>
          <div className="theme-segmented" role="group" aria-label="外观主题">
            {(
              [
                { key: "system", label: "跟随系统" },
                { key: "light", label: "浅色" },
                { key: "dark", label: "深色" },
              ] as const
            ).map(opt => (
              <button
                key={opt.key}
                type="button"
                className={`theme-seg-btn${themePref === opt.key ? " active" : ""}`}
                aria-pressed={themePref === opt.key}
                onClick={() => selectTheme(opt.key)}
              >
                {opt.label}
              </button>
            ))}
          </div>
        </div>

        <div className="account-kv-list">
          <div className="account-kv-row">
            <span className="account-kv-label">服务端域名</span>
            <span className="account-kv-value">{relayOrigin || buildOplProductUrl("link")}</span>
          </div>
          <div className="account-kv-row">
            <span className="account-kv-label">连接状态</span>
            <span className="account-kv-value">{connectionSummary}</span>
          </div>
          <div className="account-kv-row">
            <span className="account-kv-label">本浏览器累计中转流量</span>
            <span className="account-kv-value tabular">{formatByteSize(cumulativeRelayBytes)}</span>
          </div>
        </div>

        <div className="account-links-row">
          <button type="button" className="btn btn-sm btn-subtle" onClick={() => void copyDiagnostics()}>
            {copied ? <IconCheck /> : <IconCopy />}
            <span>{copied ? "已复制诊断信息" : "复制诊断信息"}</span>
          </button>
          <button type="button" className="btn btn-sm btn-ghost" onClick={onResetRelayUsage}>
            清零中转流量统计
          </button>
          {nativeCaps.appUpdate && (
            <button
              type="button"
              className="btn btn-sm btn-subtle"
              disabled={updateChecking}
              onClick={() => void handleCheckUpdate()}
            >
              <IconRefresh />
              <span>{updateChecking ? "正在检查更新…" : "检查应用更新"}</span>
            </button>
          )}
        </div>
        {updateMessage && <p className="desktop-note" role="status">{updateMessage}</p>}
      </div>

      <form method="dialog" className="dialog-foot">
        <button type="submit" className="btn btn-subtle">关闭</button>
      </form>
    </dialog>
  );
}
