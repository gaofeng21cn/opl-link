import { useCallback, useEffect, useRef, useState } from "react";
import {
  checkAppUpdate,
  getNativeCapabilities,
  isNativeShell,
  subscribeNativeEvent,
  type AppUpdateCheckResult,
} from "./native/bridge.ts";
import { getWebBuildId, OPL_LINK_VERSION } from "./version.ts";

export interface WebVersionPayload {
  version?: unknown;
  buildId?: unknown;
}

export interface AvailableUpdateNotice {
  kind: "android" | "web";
  key: string;
  version: string;
  title: string;
  detail: string;
  actionLabel: string;
}

export function evaluateWebVersionUpdate(
  current: { version: string; buildId: string },
  remote: WebVersionPayload | null | undefined,
): AvailableUpdateNotice | null {
  if (!remote || typeof remote !== "object") return null;
  const remoteVersion = typeof remote.version === "string" ? remote.version.trim() : "";
  const remoteBuildId = typeof remote.buildId === "string" ? remote.buildId.trim() : "";
  if (!remoteVersion && !remoteBuildId) return null;

  const effectiveVersion = remoteVersion || current.version;
  const effectiveBuildId = remoteBuildId || effectiveVersion;
  if (effectiveBuildId === current.buildId && effectiveVersion === current.version) {
    return null;
  }

  return {
    kind: "web",
    key: `web:${effectiveBuildId}`,
    version: effectiveVersion,
    title: `网页端新版本 v${effectiveVersion} 已发布`,
    detail: "已完成后台热更新，点击刷新即可切换至最新版本",
    actionLabel: "立即刷新",
  };
}

export function evaluateNativeUpdateProbe(
  result: AppUpdateCheckResult | null | undefined,
): AvailableUpdateNotice | null {
  if (!result || !result.supported || result.status !== "update_available") {
    return null;
  }
  const latestVersion = typeof result.latestVersion === "string" ? result.latestVersion.trim() : "";
  if (!latestVersion) return null;

  return {
    kind: "android",
    key: `android:${latestVersion}`,
    version: latestVersion,
    title: `新版本 v${latestVersion} 已就绪`,
    detail: "升级后自动保留当前登录态并清理旧版缓存",
    actionLabel: "立即更新",
  };
}

const WEB_INITIAL_DELAY_MS = 2500;
const WEB_VISIBILITY_THROTTLE_MS = 60_000;
const WEB_POLL_INTERVAL_MS = 10 * 60_000;
const ANDROID_INITIAL_DELAY_MS = 1500;
const ANDROID_FOREGROUND_THROTTLE_MS = 30 * 60_000;

const dismissedKeysInSession = new Set<string>();

export function useAutoUpdateNotice(options?: { disabled?: boolean }) {
  const disabled = options?.disabled === true;
  const [notice, setNotice] = useState<AvailableUpdateNotice | null>(null);
  const [applying, setApplying] = useState(false);
  const [feedback, setFeedback] = useState<string | null>(null);
  const lastProbeAtRef = useRef(0);
  const inFlightRef = useRef(false);

  const probe = useCallback(async () => {
    if (disabled || inFlightRef.current) return;
    inFlightRef.current = true;
    lastProbeAtRef.current = Date.now();
    try {
      if (isNativeShell()) {
        if (!getNativeCapabilities().appUpdate) return;
        const res = await checkAppUpdate({ install: false });
        const evaluated = evaluateNativeUpdateProbe(res);
        if (evaluated && !dismissedKeysInSession.has(evaluated.key)) {
          setNotice(evaluated);
        }
        return;
      }

      if (typeof fetch !== "function") return;
      const response = await fetch("/api/version", {
        method: "GET",
        cache: "no-store",
        credentials: "same-origin",
        headers: { accept: "application/json" },
      });
      if (!response.ok) return;
      const payload = (await response.json()) as WebVersionPayload;
      const evaluated = evaluateWebVersionUpdate(
        { version: OPL_LINK_VERSION, buildId: getWebBuildId() },
        payload,
      );
      if (evaluated && !dismissedKeysInSession.has(evaluated.key)) {
        setNotice(evaluated);
      }
    } catch {
      /* Silent background probe always fails open without disturbing user work. */
    } finally {
      inFlightRef.current = false;
    }
  }, [disabled]);

  useEffect(() => {
    if (disabled) {
      setNotice(null);
      setFeedback(null);
      return;
    }

    if (isNativeShell()) {
      if (!getNativeCapabilities().appUpdate) return;
      const initTimer = setTimeout(() => {
        void probe();
      }, ANDROID_INITIAL_DELAY_MS);
      const unsubForeground = subscribeNativeEvent("app:foreground", () => {
        if (Date.now() - lastProbeAtRef.current >= ANDROID_FOREGROUND_THROTTLE_MS) {
          void probe();
        }
      });
      return () => {
        clearTimeout(initTimer);
        unsubForeground();
      };
    }

    const initTimer = setTimeout(() => {
      void probe();
    }, WEB_INITIAL_DELAY_MS);

    const pollTimer = setInterval(() => {
      if (typeof document === "undefined" || !document.hidden) {
        void probe();
      }
    }, WEB_POLL_INTERVAL_MS);

    const onVisibility = () => {
      if (
        typeof document !== "undefined"
        && !document.hidden
        && Date.now() - lastProbeAtRef.current >= WEB_VISIBILITY_THROTTLE_MS
      ) {
        void probe();
      }
    };
    if (typeof document !== "undefined") {
      document.addEventListener("visibilitychange", onVisibility);
    }

    return () => {
      clearTimeout(initTimer);
      clearInterval(pollTimer);
      if (typeof document !== "undefined") {
        document.removeEventListener("visibilitychange", onVisibility);
      }
    };
  }, [disabled, probe]);

  const dismiss = useCallback(() => {
    setNotice(curr => {
      if (curr) dismissedKeysInSession.add(curr.key);
      return null;
    });
    setFeedback(null);
  }, []);

  const apply = useCallback(async () => {
    if (!notice || applying) return;
    if (notice.kind === "web") {
      setApplying(true);
      if (typeof window !== "undefined") {
        window.location.reload();
      }
      return;
    }

    setApplying(true);
    setFeedback("正在下载并校验安装包…");
    try {
      const res = await checkAppUpdate({ install: true });
      if (res.status === "installing" || res.status === "up_to_date") {
        setFeedback(res.message || "正在调起系统安装器…");
        setTimeout(() => {
          setNotice(null);
          setFeedback(null);
        }, 2500);
      } else {
        setFeedback(res.message || "请在系统设置允许安装后再次点击更新。");
      }
    } catch (err) {
      setFeedback(err instanceof Error && err.message ? err.message : "下载更新失败，请稍后重试。");
    } finally {
      setApplying(false);
    }
  }, [notice, applying]);

  return { notice, applying, feedback, apply, dismiss };
}
