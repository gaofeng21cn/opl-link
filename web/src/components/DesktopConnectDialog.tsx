import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import { encode } from "uqr";
import type { DesktopInfo } from "../protocol/index.ts";
import { buildQrSvgPath, buildRustDeskQrPayload, resolveRustDeskServerFields } from "../protocol/rustdesk-config.ts";
import { IconCheck, IconCopy, IconDownload, IconEye, IconEyeOff, IconMonitor, IconRefresh, IconSparkles, IconX } from "./Icons.tsx";

const DEFAULT_DESK_URL = "https://desk.medopl.com";

interface DesktopConnectDialogProps {
  open: boolean;
  hostLabel: string;
  loading: boolean;
  configuring?: boolean;
  error: string | null;
  configureNotice?: string | null;
  desktopSupported: boolean;
  autoConfigureSupported?: boolean;
  hostConnected: boolean;
  info: DesktopInfo | null;
  onClose: () => void;
  onRetry: () => void;
  onAutoConfigure?: (options?: { installIfMissing?: boolean; rotatePassword?: boolean }) => void;
}

function safeDeskUrl(raw: string | undefined): string {
  if (!raw) return DEFAULT_DESK_URL;
  try {
    const url = new URL(raw);
    return url.protocol === "https:" || url.protocol === "http:" ? url.href : DEFAULT_DESK_URL;
  } catch {
    return DEFAULT_DESK_URL;
  }
}

export function DesktopConnectDialog({
  open,
  hostLabel,
  loading,
  configuring = false,
  error,
  configureNotice = null,
  desktopSupported,
  autoConfigureSupported = false,
  hostConnected,
  info,
  onClose,
  onRetry,
  onAutoConfigure,
}: DesktopConnectDialogProps) {
  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const titleId = useId();
  const [showPassword, setShowPassword] = useState(false);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [liveStatus, setLiveStatus] = useState("");

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    dialog.setAttribute("closedby", "any");
    if (open && !dialog.open) dialog.showModal();
    else if (!open && dialog.open) dialog.close();
  }, [open]);

  useEffect(() => {
    if (!open) {
      setShowPassword(false);
      setCopiedKey(null);
      setLiveStatus("");
    }
  }, [open, info]);

  useEffect(() => () => {
    if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
  }, []);

  const copyField = useCallback(async (key: string, value: string, label: string) => {
    if (!value) return;
    try {
      await navigator.clipboard.writeText(value);
      setCopiedKey(key);
      setLiveStatus(`${label}已复制到剪贴板`);
      if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
      copyTimerRef.current = setTimeout(() => {
        setCopiedKey(current => (current === key ? null : current));
      }, 2000);
    } catch {
      setLiveStatus(`未能自动复制${label}，请手动选中复制`);
    }
  }, []);

  const serverFields = useMemo(() => resolveRustDeskServerFields(info), [info]);
  const qrPayload = useMemo(() => buildRustDeskQrPayload(serverFields), [serverFields]);
  const qrSvg = useMemo(() => {
    if (!qrPayload) return null;
    const matrix = encode(qrPayload, { ecc: "M", border: 2 });
    return {
      size: matrix.size,
      data: matrix.data,
      path: buildQrSvgPath(matrix.data),
    };
  }, [qrPayload]);

  const handleDownloadQr = useCallback(() => {
    if (!qrSvg) return;
    try {
      const scale = Math.max(6, Math.floor(360 / qrSvg.size));
      const canvasSize = qrSvg.size * scale;
      const canvas = document.createElement("canvas");
      canvas.width = canvasSize;
      canvas.height = canvasSize;
      const ctx = canvas.getContext("2d");
      if (!ctx) throw new Error("Canvas unavailable");
      ctx.fillStyle = "#ffffff";
      ctx.fillRect(0, 0, canvasSize, canvasSize);
      ctx.fillStyle = "#0f172a";
      for (let y = 0; y < qrSvg.data.length; y++) {
        const row = qrSvg.data[y];
        for (let x = 0; x < row.length; x++) {
          if (row[x]) ctx.fillRect(x * scale, y * scale, scale, scale);
        }
      }
      canvas.toBlob(blob => {
        if (!blob) {
          setLiveStatus("二维码导出失败，请稍后重试");
          return;
        }
        const url = URL.createObjectURL(blob);
        const anchor = document.createElement("a");
        anchor.href = url;
        anchor.download = "opl-rustdesk-ferry-qr.png";
        document.body.appendChild(anchor);
        anchor.click();
        anchor.remove();
        setTimeout(() => URL.revokeObjectURL(url), 1000);
        setLiveStatus("配网二维码已保存为 PNG");
      }, "image/png");
    } catch {
      setLiveStatus("二维码导出失败，请稍后重试");
    }
  }, [qrSvg]);

  const handleLaunchRustDesk = useCallback(async () => {
    if (!info?.deviceId) return;
    if (info.password) {
      try {
        await navigator.clipboard.writeText(info.password);
        setCopiedKey("password");
        setLiveStatus("连接码已复制到剪贴板，正在打开 RustDesk");
        if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
        copyTimerRef.current = setTimeout(() => {
          setCopiedKey(current => (current === "password" ? null : current));
        }, 2000);
      } catch {
        setLiveStatus("未能自动复制连接码，正在打开 RustDesk");
      }
    }
    window.location.assign(`rustdesk://connection/new/${encodeURIComponent(info.deviceId)}`);
  }, [info]);

  const deskUrl = safeDeskUrl(info?.deskUrl);
  const canLaunchRustDesk = Boolean(desktopSupported && info?.available && info.deviceId);
  const hasFerrySetup = Boolean(qrSvg || serverFields.host || serverFields.key || info?.configString);
  const needsAutoConfigure = Boolean(
    desktopSupported
    && hostConnected
    && autoConfigureSupported
    && onAutoConfigure
    && (!info?.available || !info?.deviceId || info?.configApplied === false),
  );
  const canResync = Boolean(canLaunchRustDesk && hostConnected && autoConfigureSupported && onAutoConfigure);
  const subtitle = hostLabel ? `${hostLabel} · 远程桌面入口` : "远程桌面入口";

  const renderCopyableRow = (key: string, label: string, value: string, clamp = false) => (
    <div className="desktop-kv-row" key={key}>
      <span className="desktop-kv-label">{label}</span>
      <div className="desktop-kv-main">
        <code className={clamp ? "desktop-mono desktop-mono-clamp" : "desktop-mono"} title={value}>
          {value}
        </code>
        <div className="desktop-kv-actions">
          <button
            type="button"
            className="btn btn-sm btn-subtle"
            aria-label={`复制${label}`}
            onClick={() => void copyField(key, value, label)}
          >
            {copiedKey === key ? <IconCheck /> : <IconCopy />}
            <span>{copiedKey === key ? "已复制" : "复制"}</span>
          </button>
        </div>
      </div>
    </div>
  );

  const ferrySetupSection = hasFerrySetup ? (
    <details className="desktop-ferry-panel">
      <summary className="desktop-ferry-summary">
        <span>Ferry / 移动端首次配网（仅需 1 次）</span>
        <span className="badge">扫码 / 三项配置</span>
      </summary>
      <div className="desktop-ferry-body">
        {qrSvg && (
          <div className="desktop-qr-card">
            <div className="desktop-qr-frame">
              <svg
                viewBox={`0 0 ${qrSvg.size} ${qrSvg.size}`}
                width={120}
                height={120}
                role="img"
                aria-label="Ferry / RustDesk 服务器配网二维码"
                shapeRendering="crispEdges"
              >
                <rect width={qrSvg.size} height={qrSvg.size} fill="#ffffff" />
                <path d={qrSvg.path} fill="#0f172a" />
              </svg>
            </div>
            <div className="desktop-qr-meta">
              <p className="desktop-note">
                打开 iOS Ferry 或 RustDesk，选择「扫描二维码」即可一次填入 ID、中继与 Key。
              </p>
              <button type="button" className="btn btn-sm btn-subtle" onClick={handleDownloadQr}>
                <IconDownload />
                <span>保存二维码</span>
              </button>
            </div>
          </div>
        )}
        <div className="desktop-kv-list">
          {serverFields.host && renderCopyableRow("ferry-host", "ID 服务器", serverFields.host)}
          {serverFields.relay && renderCopyableRow("ferry-relay", "中继服务器", serverFields.relay)}
          {serverFields.key && renderCopyableRow("ferry-key", "公钥 Key", serverFields.key)}
          {info?.configString && renderCopyableRow("config", "RustDesk 配置串", info.configString, true)}
        </div>
      </div>
    </details>
  ) : null;

  return (
    <dialog
      ref={dialogRef}
      className="desktop-dialog"
      aria-labelledby={titleId}
      onClose={onClose}
      onClick={event => {
        if (event.target === dialogRef.current) dialogRef.current.close();
      }}
    >
      <div className="dialog-head">
        <div>
          <h1 id={titleId} className="dialog-title">远程桌面连接</h1>
          <div className="dialog-subtitle">{subtitle}</div>
        </div>
        <form method="dialog">
          <button type="submit" className="icon-btn" aria-label="关闭">
            <IconX />
          </button>
        </form>
      </div>

      <div className="dialog-body scroller">
        {configuring ? (
          <p className="dialog-summary">
            正在自动拉取服务器配置并配置远端电脑的 RustDesk（如需安装可能需要 10–30 秒）…
          </p>
        ) : loading ? (
          <p className="dialog-summary">正在安全读取远程桌面连接信息…</p>
        ) : error ? (
          <>
            <div className="error-banner" role="alert">{error}</div>
            <p className="desktop-note">你仍可直接前往 OPL Desk 网页端连接，或确认宿主机联网后重试。</p>
            <div className="desktop-cta-row">
              {desktopSupported && hostConnected && (
                <button type="button" className="btn btn-subtle" onClick={onRetry}>
                  <IconRefresh />
                  <span>重试读取</span>
                </button>
              )}
              {desktopSupported && hostConnected && autoConfigureSupported && onAutoConfigure && (
                <button
                  type="button"
                  className="btn btn-subtle"
                  onClick={() => onAutoConfigure({ installIfMissing: true })}
                >
                  <IconSparkles />
                  <span>重试全自动配置</span>
                </button>
              )}
              <a className="btn btn-primary" href={deskUrl} target="_blank" rel="noopener noreferrer">
                <IconMonitor />
                <span>前往 OPL Desk 远程桌面</span>
              </a>
            </div>
          </>
        ) : canLaunchRustDesk && info?.deviceId ? (
          <>
            {configureNotice && (
              <p className="desktop-note" role="status">{configureNotice}</p>
            )}
            <div className="desktop-kv-list">
              <div className="desktop-kv-row">
                <span className="desktop-kv-label">RustDesk ID</span>
                <div className="desktop-kv-main">
                  <code className="desktop-mono">{info.deviceId}</code>
                  <div className="desktop-kv-actions">
                    <button
                      type="button"
                      className="btn btn-sm btn-subtle"
                      aria-label="复制 RustDesk ID"
                      onClick={() => void copyField("id", info.deviceId!, "RustDesk ID")}
                    >
                      {copiedKey === "id" ? <IconCheck /> : <IconCopy />}
                      <span>{copiedKey === "id" ? "已复制" : "复制"}</span>
                    </button>
                  </div>
                </div>
              </div>

              {info.password && (
                <div className="desktop-kv-row">
                  <span className="desktop-kv-label">远程桌面连接码</span>
                  <div className="desktop-kv-main">
                    <code className="desktop-mono">
                      {showPassword ? info.password : "•".repeat(Math.min(14, Math.max(8, info.password.length)))}
                    </code>
                    <div className="desktop-kv-actions">
                      <button
                        type="button"
                        className="icon-btn"
                        aria-label={showPassword ? "隐藏连接码" : "显示连接码"}
                        title={showPassword ? "隐藏连接码" : "显示连接码"}
                        onClick={() => setShowPassword(v => !v)}
                      >
                        {showPassword ? <IconEyeOff /> : <IconEye />}
                      </button>
                      <button
                        type="button"
                        className="btn btn-sm btn-subtle"
                        aria-label="复制远程桌面连接码"
                        onClick={() => void copyField("password", info.password!, "远程桌面连接码")}
                      >
                        {copiedKey === "password" ? <IconCheck /> : <IconCopy />}
                        <span>{copiedKey === "password" ? "已复制" : "复制"}</span>
                      </button>
                    </div>
                  </div>
                </div>
              )}

              {(info.serverHost || serverFields.host) && (
                <div className="desktop-kv-row">
                  <span className="desktop-kv-label">自建中继节点</span>
                  <div className="desktop-kv-main">
                    <code className="desktop-mono">{info.serverHost || serverFields.host}</code>
                    {info.configApplied !== false && (
                      <span className="badge">{info.serverHost || serverFields.host} 已配置</span>
                    )}
                  </div>
                </div>
              )}
            </div>

            {ferrySetupSection}

            {info.hasManagedPassword && info.passwordApplied === false && (
              <p className="desktop-note">
                服务器配置已通过 RustDesk2.toml 自动写入本机；macOS 固定访问密码可在宿主机菜单栏点「写入密码」一次性授权同步，或在设备端 RustDesk 安全设置确认。
              </p>
            )}

            <div className="desktop-cta-row">
              {needsAutoConfigure && onAutoConfigure ? (
                <button
                  type="button"
                  className="btn btn-primary"
                  disabled={configuring}
                  onClick={() => onAutoConfigure({ installIfMissing: true })}
                >
                  <IconSparkles />
                  <span>一键安装并全自动配置 RustDesk</span>
                </button>
              ) : info.password ? (
                <button
                  type="button"
                  className="btn btn-primary"
                  onClick={() => void handleLaunchRustDesk()}
                >
                  <IconMonitor />
                  <span>复制连接码并打开 RustDesk</span>
                </button>
              ) : (
                <a
                  className="btn btn-primary"
                  href={`rustdesk://connection/new/${encodeURIComponent(info.deviceId)}`}
                >
                  <IconMonitor />
                  <span>打开 RustDesk</span>
                </a>
              )}
              <a className="btn btn-subtle" href={deskUrl} target="_blank" rel="noopener noreferrer">
                <span>打开 OPL Desk 网页端</span>
              </a>
              {canResync && !needsAutoConfigure && onAutoConfigure && (
                <button
                  type="button"
                  className="btn btn-subtle"
                  disabled={configuring}
                  onClick={() => onAutoConfigure({ installIfMissing: false })}
                >
                  <IconRefresh />
                  <span>重新同步配置</span>
                </button>
              )}
            </div>
            <p className="desktop-note">
              支持在其他设备上导入该配置，并使用 OPL Cloud 登录实现快速直连。
            </p>
          </>
        ) : (
          <>
            {configureNotice && (
              <p className="desktop-note" role="status">{configureNotice}</p>
            )}
            <p className="dialog-summary">
              {!hostConnected
                ? `${hostLabel || "当前设备"} 尚未建立实时连接，暂无法读取远程桌面访问凭证。`
                : !desktopSupported
                  ? "当前设备未启用桌面画面桥接能力，暂时无法读取远程桌面 ID。"
                  : needsAutoConfigure
                    ? "当前设备尚未完成 RustDesk 安装或自建服务器配置，点击下方按钮即可全自动完成部署。"
                    : info?.reason || "当前设备尚未配置 RustDesk，可先通过 OPL Desk 网页端连接。"}
            </p>
            <div className="desktop-cta-row">
              {needsAutoConfigure && onAutoConfigure && (
                <button
                  type="button"
                  className="btn btn-primary"
                  disabled={configuring}
                  onClick={() => onAutoConfigure({ installIfMissing: true })}
                >
                  <IconSparkles />
                  <span>一键安装并全自动配置 RustDesk</span>
                </button>
              )}
              {desktopSupported && hostConnected && (
                <button type="button" className="btn btn-subtle" onClick={onRetry}>
                  <IconRefresh />
                  <span>重新检测</span>
                </button>
              )}
              <a
                className={needsAutoConfigure ? "btn btn-subtle" : "btn btn-primary"}
                href={deskUrl}
                target="_blank"
                rel="noopener noreferrer"
              >
                <IconMonitor />
                <span>前往 OPL Desk 远程桌面</span>
              </a>
            </div>
          </>
        )}

        <div className="visually-hidden" aria-live="polite" role="status">
          {liveStatus}
        </div>
      </div>

      <form method="dialog" className="dialog-foot">
        <button type="submit" className="btn btn-subtle">关闭</button>
      </form>
    </dialog>
  );
}
