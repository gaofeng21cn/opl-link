import { useEffect, useState } from "react";
import type { BrowserSession } from "../protocol/index.ts";
import { IconBrandMark, IconShieldLock } from "./Icons.tsx";

interface SignInViewProps {
  session: BrowserSession;
  onSignedIn?: (info: { email: string; relayOrigin: string }) => void;
}

export function formatOidcAuthError(code: string | null | undefined): string | null {
  const normalized = (code ?? "").trim();
  if (!normalized) return null;
  if (normalized === "link_relay_not_entitled") {
    return "当前账号未开通 OPL Link 云端中转权限，网页端无法连接；直连 / P2P 请使用 OPL Link 客户端，或联系管理员开通中转权限。";
  }
  if (normalized === "link_service_not_entitled" || normalized === "service_not_entitled") {
    return "当前 OPL Cloud 账号未启用 OPL Link 远程服务权限。";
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

export function SignInView({ session }: SignInViewProps) {
  const [redirecting, setRedirecting] = useState(false);
  const [error, setError] = useState<string | null>(() => {
    if (typeof window === "undefined") return null;
    const params = new URLSearchParams(window.location.search);
    return formatOidcAuthError(params.get("auth_error"));
  });

  useEffect(() => {
    if (typeof window === "undefined") return;
    const url = new URL(window.location.href);
    if (url.searchParams.has("auth_error")) {
      url.searchParams.delete("auth_error");
      const cleanUrl = url.pathname + (url.search ? url.search : "") + url.hash;
      window.history.replaceState(null, "", cleanUrl);
    }
  }, []);

  const handleOidcSignIn = () => {
    setError(null);
    setRedirecting(true);
    const returnTo = typeof window !== "undefined"
      ? window.location.pathname + window.location.hash
      : "/";
    window.location.assign(session.oidcLoginUrl(returnTo));
  };

  return (
    <main className="auth-shell">
      <section className="auth-card" aria-labelledby="auth-heading">
        <div className="auth-brand">
          <IconBrandMark className="auth-logo-svg" />
          <div>
            <h1 id="auth-heading" className="auth-title">OPL Link 远程工作台</h1>
            <p className="auth-subtitle">使用 OPL Cloud 通行密钥（Passkey）免密登录，连接你的在线电脑</p>
          </div>
        </div>

        <div className="auth-form">
          {error && <p className="field-error" role="alert">{error}</p>}

          <button
            type="button"
            className="btn btn-primary"
            disabled={redirecting}
            onClick={handleOidcSignIn}
          >
            {redirecting ? "正在跳转 OPL Cloud…" : "使用 OPL Cloud 登录"}
          </button>
        </div>

        <div className="privacy-note">
          <IconShieldLock className="privacy-note-icon" />
          <span>
            浏览器端直接运行 <strong>Noise IK 端到端加密</strong>。统一认证复用 OPL Cloud 通行密钥与 30 天单点登录；云端中继与 Web 网关仅透传加密分片，关闭标签页或退出时自动吊销本次临时设备授权。
          </span>
        </div>

        <div className="auth-footer">
          <a href="https://cloud.medopl.com" target="_blank" rel="noopener noreferrer">
            前往 OPL Cloud 控制台
          </a>
          <span>会话关闭自动吊销临时设备</span>
        </div>
      </section>
    </main>
  );
}
