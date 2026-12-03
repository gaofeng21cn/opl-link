import { useState, type FormEvent } from "react";
import { SessionError, type BrowserSession } from "../protocol/index.ts";
import { IconBrandMark, IconEye, IconEyeOff, IconShieldLock } from "./Icons.tsx";

interface SignInViewProps {
  session: BrowserSession;
  onSignedIn: (info: { email: string; relayOrigin: string }) => void;
}

function errorCopy(err: unknown): string {
  if (err instanceof SessionError) {
    if (err.status === 401 || err.code === "invalid_credentials" || err.code === "AUTH_INVALID") {
      return "邮箱、密码或动态验证码不正确。";
    }
    if (err.code === "link_relay_not_entitled") {
      return "当前账号未开通 OPL Link 云端中转权限，网页端无法连接；直连 / P2P 请使用 OPL Link 客户端，或联系管理员开通中转权限。";
    }
    if (err.status === 403 || err.code === "service_not_entitled") {
      return "当前 OPL Gateway 账号未启用 Link 远程服务权限。";
    }
    if (err.status === 429) return "尝试过于频繁，请稍候再试。";
    return `登录失败（${err.code}）。`;
  }
  return err instanceof Error ? err.message : "网络或服务暂时不可用。";
}

export function SignInView({ session, onSignedIn }: SignInViewProps) {
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [tempToken, setTempToken] = useState<string | null>(null);
  const [totpCode, setTotpCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleCredentialsSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    setBusy(true);
    try {
      const result = await session.login(email.trim(), password);
      if (result.status === "verification_required") {
        setTempToken(result.tempToken);
        setPassword("");
      } else {
        setPassword("");
        onSignedIn({ email: result.email, relayOrigin: result.relayOrigin });
      }
    } catch (err) {
      setError(errorCopy(err));
    } finally {
      setBusy(false);
    }
  };

  const handle2faSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (!tempToken) return;
    setError(null);
    setBusy(true);
    try {
      const result = await session.verify2fa(tempToken, totpCode.trim());
      setTempToken(null);
      setTotpCode("");
      onSignedIn({ email: result.email, relayOrigin: result.relayOrigin });
    } catch (err) {
      setError(errorCopy(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <main className="auth-shell">
      <section className="auth-card" aria-labelledby="auth-heading">
        <div className="auth-brand">
          <IconBrandMark className="auth-logo-svg" />
          <div>
            <h1 id="auth-heading" className="auth-title">OPL Link 远程工作台</h1>
            <p className="auth-subtitle">登录 OPL Gateway，连接你的在线电脑</p>
          </div>
        </div>

        {!tempToken ? (
          <form className="auth-form" onSubmit={handleCredentialsSubmit}>
            <div className="field-group">
              <label htmlFor="email" className="field-label">Gateway 邮箱</label>
              <input
                id="email"
                name="email"
                type="email"
                className="field-input"
                autoComplete="username"
                spellCheck={false}
                enterKeyHint="next"
                value={email}
                onChange={e => setEmail(e.target.value)}
                required
                disabled={busy}
                placeholder="name@example.com"
              />
            </div>

            <div className="field-group">
              <label htmlFor="current-password" className="field-label">密码</label>
              <div className="field-row">
                <input
                  id="current-password"
                  name="password"
                  type={showPassword ? "text" : "password"}
                  className="field-input has-trailing"
                  autoComplete="current-password"
                  enterKeyHint="done"
                  value={password}
                  onChange={e => setPassword(e.target.value)}
                  required
                  disabled={busy}
                  placeholder="输入账号密码"
                />
                <button
                  type="button"
                  className="field-trailing-btn"
                  onClick={() => setShowPassword(v => !v)}
                  aria-label={showPassword ? "隐藏密码" : "显示密码"}
                >
                  {showPassword ? <IconEyeOff /> : <IconEye />}
                </button>
              </div>
            </div>

            {error && <p className="field-error" role="alert">{error}</p>}

            <button type="submit" className="btn btn-primary" disabled={busy}>
              {busy ? "正在验证并连接…" : "登录 OPL Link"}
            </button>
          </form>
        ) : (
          <form className="auth-form" onSubmit={handle2faSubmit}>
            <div className="field-group">
              <label htmlFor="totp-code" className="field-label">两步验证码（Authenticator）</label>
              <input
                id="totp-code"
                name="totp"
                type="text"
                inputMode="numeric"
                pattern="[0-9]{6,8}"
                autoComplete="one-time-code"
                enterKeyHint="done"
                className="field-input"
                value={totpCode}
                onChange={e => setTotpCode(e.target.value)}
                required
                autoFocus
                disabled={busy}
                placeholder="6 位数字验证码"
              />
            </div>

            {error && <p className="field-error" role="alert">{error}</p>}

            <div className="auth-actions">
              <button
                type="button"
                className="btn"
                onClick={() => {
                  setTempToken(null);
                  setTotpCode("");
                  setError(null);
                }}
                disabled={busy}
              >
                返回上一步
              </button>
              <button type="submit" className="btn btn-primary" disabled={busy}>
                {busy ? "正在验证…" : "验证并登录"}
              </button>
            </div>
          </form>
        )}

        <div className="privacy-note">
          <IconShieldLock className="privacy-note-icon" />
          <span>
            浏览器端直接运行 <strong>Noise IK 端到端加密</strong>。云端中继与 Web 网关仅透传加密分片，不会接触或保存任何对话内容与本地密钥；关闭标签页或退出时自动吊销本次临时设备授权。
          </span>
        </div>

        <div className="auth-footer">
          <a href="https://gateway.medopl.com" target="_blank" rel="noopener noreferrer">
            前往 OPL Gateway 账号中心
          </a>
          <span>会话关闭自动失效</span>
        </div>
      </section>
    </main>
  );
}
