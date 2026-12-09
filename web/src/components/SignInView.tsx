import { useEffect, useState, type ReactNode } from "react";
import { isNativeShell, startNativeOidcLogin } from "../native/bridge.ts";
import type { BrowserSession } from "../protocol/index.ts";
import { IconShieldLock } from "./Icons.tsx";
import {
  buildOplProductUrl, OplAppSwitcher, OplBrandLockup, OplLiquidGlassIcon, OplThemeToggle,
} from "./OplBrandChrome.tsx";

interface SignInViewProps {
  session: BrowserSession;
  updateNoticeSlot?: ReactNode;
  onSignedIn?: (email: string) => void;
  onEnterDemo?: () => void;
}

export function formatOidcAuthError(code: string | null | undefined): string | null {
  const normalized = (code ?? "").trim();
  if (!normalized) return null;
  if (normalized === "link_relay_not_entitled") {
    return "当前 OPL Cloud 账号未开通网页端安全中转权限；请改用直连客户端，或在 OPL Cloud 开通中转服务。";
  }
  if (normalized === "link_service_not_entitled" || normalized === "service_not_entitled") {
    return "当前 OPL Cloud 账号未启用 OPL Link 跨设备连接服务。";
  }
  if (normalized === "oidc_denied") {
    return "已取消 OPL Cloud 登录授权。";
  }
  if (normalized === "oidc_state_invalid") {
    return "登录请求已过期或状态校验未通过，请重新发起登录。";
  }
  if (normalized === "link_account_required" || normalized === "link_auth_invalid") {
    return "OPL Cloud 身份校验未通过，请确认账号已激活后重试。";
  }
  if (normalized === "upstream_unavailable") {
    return "OPL Cloud 认证服务暂时不可用，请稍后重试。";
  }
  return `登录失败（${normalized}）。`;
}

export function SignInView({ session, updateNoticeSlot, onSignedIn, onEnterDemo }: SignInViewProps) {
  const [redirecting, setRedirecting] = useState(false);
  const [errorCode, setErrorCode] = useState<string | null>(() => {
    if (typeof window === "undefined") return null;
    return new URLSearchParams(window.location.search).get("auth_error")?.trim() || null;
  });
  const [error, setError] = useState<string | null>(() => formatOidcAuthError(errorCode));
  const cloudUrl = buildOplProductUrl("cloud");
  const showCloudEnableAction = errorCode === "link_relay_not_entitled"
    || errorCode === "link_service_not_entitled"
    || errorCode === "service_not_entitled";

  useEffect(() => {
    if (typeof window === "undefined") return;
    const url = new URL(window.location.href);
    if (url.searchParams.has("auth_error")) {
      url.searchParams.delete("auth_error");
      const cleanUrl = url.pathname + (url.search ? url.search : "") + url.hash;
      window.history.replaceState(null, "", cleanUrl);
    }
  }, []);

  const handleOidcSignIn = async () => {
    setErrorCode(null);
    setError(null);
    setRedirecting(true);
    if (isNativeShell()) {
      try {
        const result = await startNativeOidcLogin();
        if (result.status === "signed_in") {
          onSignedIn?.(result.email);
          return;
        }
        setErrorCode(result.code);
        setError(formatOidcAuthError(result.code));
      } catch (err) {
        const message = err instanceof Error && err.message ? err.message : "OPL Cloud 登录失败，请重试。";
        setError(message);
      } finally {
        setRedirecting(false);
      }
      return;
    }
    const returnTo = typeof window !== "undefined"
      ? window.location.pathname + window.location.hash
      : "/";
    window.location.assign(session.oidcLoginUrl(returnTo));
  };

  return (
    <div className="auth-page">
      <header className="public-nav-wrap">
        <nav aria-label="One Person Lab 导航" className="public-nav">
          <div className="opl-brand-anchor">
            <OplAppSwitcher current="link" />
            <OplBrandLockup product="Link" />
          </div>
          <div className="public-nav-actions">
            <OplThemeToggle />
          </div>
        </nav>
      </header>
      {updateNoticeSlot}
      <main className="auth-shell">
        <section className="auth-card" aria-labelledby="auth-heading">
          <div className="auth-brand">
            <OplLiquidGlassIcon size={36} className="auth-logo-img" />
            <div>
              <h1 id="auth-heading" className="auth-title">One Person Lab / Link</h1>
              <p className="auth-subtitle">使用你的 OPL Cloud 账号登录（支持邮箱密码与通行密钥），跨设备继续你在 Mac、Linux、Windows、云端与 Android 平板上的工作</p>
            </div>
          </div>

          <div className="auth-form">
            {error && <p className="field-error" role="alert">{error}</p>}
            {showCloudEnableAction && (
              <a className="btn btn-subtle" href={cloudUrl} target="_blank" rel="noopener noreferrer">
                前往 OPL Cloud 开通服务
              </a>
            )}

            <button
              type="button"
              className="btn btn-primary"
              disabled={redirecting}
              onClick={() => void handleOidcSignIn()}
            >
              {redirecting ? "正在跳转 OPL Cloud…" : "使用 OPL Cloud 登录"}
            </button>
            {onEnterDemo && (
              <button
                type="button"
                className="btn btn-subtle"
                data-testid="enter-demo-btn"
                disabled={redirecting}
                onClick={onEnterDemo}
              >
                先看看演示（免登录体验）
              </button>
            )}
          </div>

          <div className="privacy-note">
            <IconShieldLock className="privacy-note-icon" />
            <span>
              {isNativeShell()
                ? "会话内容与工程文件始终保留在你的设备上，通信全程安全加密传输。凭据由系统安全密钥库保护，退出登录时自动撤销本机授权。"
                : "会话内容与工程文件始终保留在你的设备上，通信全程安全加密传输。云端仅中转加密数据，关闭标签页或退出登录时自动撤销本次浏览器授权。"}
            </span>
          </div>

          <div className="auth-footer">
            <a href={cloudUrl} target="_blank" rel="noopener noreferrer">
              前往 OPL Cloud 控制台
            </a>
            <span>支持 Mac / Linux / Windows / 平板</span>
          </div>
        </section>
      </main>
    </div>
  );
}
