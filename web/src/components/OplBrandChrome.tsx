import {
  useCallback, useEffect, useId, useRef, useState,
  type ComponentType, type KeyboardEvent as ReactKeyboardEvent,
} from "react";
import type { HostPlatformKind } from "../ui-helpers.ts";
import {
  IconCloud, IconGlobe, IconKey, IconLaptop, IconMail, IconMonitor, IconMoon, IconServer,
  IconSun, IconTablet,
} from "./Icons.tsx";

export type OplExplicitTheme = "light" | "dark";
export type OplThemePreference = "system" | OplExplicitTheme;

const OPL_THEME_STORAGE_KEY = "opl-theme";
const OPL_THEME_COOKIE_KEY = "opl_theme";
const LEGACY_THEME_KEYS = ["color-scheme", "opl-netfleet-cloud-theme"] as const;
const OPL_THEME_SYNC_EVENT = "opl-theme-change";

const SUITE_SUBDOMAINS = new Set([
  "www", "cloud", "workspace", "gateway", "link", "remote", "mailx", "desk", "netfleet", "status",
]);

interface OplSuiteProduct {
  id: "cloud" | "gateway" | "link" | "mailx" | "desk" | "netfleet";
  name: string;
  desc: string;
  subdomain: string;
  Icon: ComponentType<{ className?: string }>;
}

function IconLinkWorkbench({ className }: { className?: string }) {
  return (
    <svg
      className={className}
      width="16"
      height="16"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.85"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <rect width="14" height="8" x="5" y="2" rx="2" />
      <rect width="20" height="8" x="2" y="14" rx="2" />
      <path d="M6 18h2" />
      <path d="M12 18h6" />
    </svg>
  );
}

const OPL_SUITE_PRODUCTS: ReadonlyArray<OplSuiteProduct> = [
  { id: "cloud", name: "Cloud", desc: "云端空间", subdomain: "cloud", Icon: IconCloud },
  { id: "gateway", name: "Gateway", desc: "模型网关", subdomain: "gateway", Icon: IconKey },
  { id: "link", name: "Link", desc: "跨设备工作台", subdomain: "link", Icon: IconLinkWorkbench },
  { id: "mailx", name: "MailX", desc: "智能邮箱", subdomain: "mailx", Icon: IconMail },
  { id: "desk", name: "Desk", desc: "远程桌面", subdomain: "desk", Icon: IconMonitor },
  { id: "netfleet", name: "NetFleet", desc: "智能网络", subdomain: "netfleet", Icon: IconGlobe },
];

export function resolveOplRootDomain(): string {
  const fallback = ["medopl", "com"].join(".");
  if (typeof window === "undefined") return fallback;
  const host = window.location.hostname.trim().toLowerCase();
  if (!host || host === "localhost" || host === "127.0.0.1" || host.endsWith(".localhost")) {
    return fallback;
  }
  const parts = host.split(".");
  if (parts.length >= 3 && SUITE_SUBDOMAINS.has(parts[0]!)) {
    return parts.slice(1).join(".");
  }
  if (parts.length >= 2) {
    return parts.slice(-2).join(".");
  }
  return fallback;
}

function resolveOplCookieDomain(): string {
  if (typeof window === "undefined") return "";
  const host = (window.location.hostname || "").trim().toLowerCase();
  if (
    !host ||
    host === "localhost" ||
    host.endsWith(".localhost") ||
    host.endsWith(".github.io") ||
    host.endsWith(".run.app") ||
    host.endsWith(".workers.dev") ||
    /^[0-9.]+$/.test(host) ||
    host.includes(":")
  ) {
    return "";
  }
  const parts = host.split(".");
  if (parts.length >= 3 && SUITE_SUBDOMAINS.has(parts[0]!)) {
    return `.${parts.slice(1).join(".")}`;
  }
  if (parts.length === 2) {
    return `.${host}`;
  }
  return "";
}

function readOplThemeCookie(): OplThemePreference | null {
  if (typeof document === "undefined") return null;
  const raw = String(Reflect.get(document, "cookie") ?? "");
  const match = raw.match(/(?:^|;\s*)opl_theme=(light|dark|system)(?:;|$)/);
  return match ? (match[1] as OplThemePreference) : null;
}

function writeOplThemeCookie(value: OplThemePreference): void {
  if (typeof document === "undefined") return;
  try {
    const cookieDomain = resolveOplCookieDomain();
    const isHttps = typeof window !== "undefined" && window.location?.protocol === "https:";
    const domainPart = cookieDomain ? `; Domain=${cookieDomain}` : "";
    const securePart = cookieDomain || isHttps ? "; Secure" : "";
    Reflect.set(
      document,
      "cookie",
      `${OPL_THEME_COOKIE_KEY}=${value}${domainPart}; Path=/; Max-Age=31536000; SameSite=Lax${securePart}`,
    );
  } catch {
    // Ignore restricted cookie contexts.
  }
}

export function buildOplProductUrl(subdomain: string, path = ""): string {
  const cleanSub = subdomain.trim().replace(/[^a-z0-9-]/gi, "");
  const cleanPath = path ? (path.startsWith("/") ? path : `/${path}`) : "";
  return `https://${cleanSub}.${resolveOplRootDomain()}${cleanPath}`;
}

function readStoredOplTheme(): OplExplicitTheme | null {
  if (typeof window === "undefined") return null;
  const cookieTheme = readOplThemeCookie();
  if (cookieTheme === "light" || cookieTheme === "dark") {
    try {
      localStorage.setItem(OPL_THEME_STORAGE_KEY, cookieTheme);
    } catch {
      // Ignore storage access errors.
    }
    return cookieTheme;
  }
  if (cookieTheme === "system") {
    try {
      localStorage.removeItem(OPL_THEME_STORAGE_KEY);
      localStorage.removeItem("color-scheme");
    } catch {
      // Ignore storage access errors.
    }
    return null;
  }
  try {
    const direct = localStorage.getItem(OPL_THEME_STORAGE_KEY);
    if (direct === "light" || direct === "dark") {
      writeOplThemeCookie(direct);
      return direct;
    }
    for (const legacyKey of LEGACY_THEME_KEYS) {
      const legacy = localStorage.getItem(legacyKey);
      if (legacy === "light" || legacy === "dark") {
        localStorage.setItem(OPL_THEME_STORAGE_KEY, legacy);
        writeOplThemeCookie(legacy);
        return legacy;
      }
    }
  } catch {
    // Ignore storage access errors.
  }
  return null;
}

export function readOplThemePreference(): OplThemePreference {
  return readStoredOplTheme() ?? "system";
}

function resolveEffectiveTheme(stored: OplExplicitTheme | null): OplExplicitTheme {
  if (stored === "light" || stored === "dark") return stored;
  if (typeof window !== "undefined" && window.matchMedia?.("(prefers-color-scheme: dark)").matches) {
    return "dark";
  }
  return "light";
}

function applyDocumentTheme(stored: OplExplicitTheme | null): OplExplicitTheme {
  const effective = resolveEffectiveTheme(stored);
  if (typeof document !== "undefined") {
    document.documentElement.dataset.theme = effective;
    const meta = document.querySelector<HTMLMetaElement>('meta[name="color-scheme"]');
    if (meta) {
      meta.content = stored ?? "light dark";
    }
  }
  return effective;
}

export function setOplThemePreference(next: OplThemePreference): OplExplicitTheme {
  const stored: OplExplicitTheme | null = next === "system" ? null : next;
  try {
    if (stored) {
      localStorage.setItem(OPL_THEME_STORAGE_KEY, stored);
    } else {
      localStorage.removeItem(OPL_THEME_STORAGE_KEY);
    }
    localStorage.removeItem("color-scheme");
  } catch {
    // Ignore storage access errors.
  }
  writeOplThemeCookie(next);
  const effective = applyDocumentTheme(stored);
  if (typeof window !== "undefined") {
    window.dispatchEvent(new Event(OPL_THEME_SYNC_EVENT));
  }
  return effective;
}

export function initOplTheme(): void {
  applyDocumentTheme(readStoredOplTheme());
}

export function HostPlatformIcon({ kind, className }: { kind: HostPlatformKind; className?: string }) {
  switch (kind) {
    case "darwin":
      return <IconLaptop className={className} />;
    case "linux":
      return <IconServer className={className} />;
    case "android":
      return <IconTablet className={className} />;
    case "cloud":
      return <IconCloud className={className} />;
    default:
      return <IconMonitor className={className} />;
  }
}

export function OplLiquidGlassIcon({
  size = 26,
  className = "opl-brand-icon",
}: {
  size?: number;
  className?: string;
}) {
  return (
    <>
      <img
        className={`${className} opl-brand-icon--light`}
        src="/opl-app-icon.webp"
        width={size}
        height={size}
        alt=""
        decoding="async"
      />
      <img
        className={`${className} opl-brand-icon--dark`}
        src="/opl-app-icon-dark.webp"
        width={size}
        height={size}
        alt=""
        decoding="async"
      />
    </>
  );
}

export function OplBrandLockup({
  product = "Link",
  compact = false,
  onClick,
}: {
  product?: string;
  compact?: boolean;
  onClick?: () => void;
}) {
  const content = (
    <>
      <OplLiquidGlassIcon size={compact ? 24 : 26} className="opl-brand-icon" />
      <span className="opl-brand-wordmark">
        <span className="opl-brand-parent">One Person Lab</span>
        <span className="opl-brand-sep" aria-hidden="true">/</span>
        <span className="opl-brand-product">{product}</span>
      </span>
    </>
  );
  if (onClick) {
    return (
      <button type="button" className="opl-brand-lockup" onClick={onClick} title="返回工作台总览">
        {content}
      </button>
    );
  }
  return <span className="opl-brand-lockup is-static">{content}</span>;
}

export function OplAppSwitcher({
  current = "link",
}: {
  current?: OplSuiteProduct["id"] | "remote";
}) {
  const normalizedCurrent = current === "remote" ? "link" : current;
  const [open, setOpen] = useState(false);
  const panelId = useId();
  const containerRef = useRef<HTMLDivElement>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const rootDomain = resolveOplRootDomain();

  const closePanel = useCallback((restoreFocus = false) => {
    setOpen(false);
    if (restoreFocus) buttonRef.current?.focus();
  }, []);

  const openPanel = useCallback((focusFirst = false) => {
    setOpen(true);
    if (focusFirst) {
      requestAnimationFrame(() => {
        panelRef.current?.querySelector<HTMLAnchorElement>("a[href]")?.focus();
      });
    }
  }, []);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: PointerEvent) => {
      if (
        event.target instanceof Node &&
        !containerRef.current?.contains(event.target)
      ) {
        setOpen(false);
      }
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        closePanel(true);
      }
    };
    document.addEventListener("pointerdown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [open, closePanel]);

  const onButtonKeyDown = (event: ReactKeyboardEvent<HTMLButtonElement>) => {
    if (event.key === "ArrowDown" || event.key === "Enter" || event.key === " ") {
      if (!open) {
        event.preventDefault();
        openPanel(true);
      }
    } else if (event.key === "Escape" && open) {
      event.preventDefault();
      closePanel(true);
    }
  };

  const onPanelKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      closePanel(true);
      return;
    }
    const links = Array.from(panelRef.current?.querySelectorAll<HTMLAnchorElement>("a[href]") || []);
    const idx = links.indexOf(document.activeElement as HTMLAnchorElement);
    if (idx === -1) return;
    let nextIdx = -1;
    if (event.key === "ArrowRight") nextIdx = (idx + 1) % links.length;
    else if (event.key === "ArrowLeft") nextIdx = (idx - 1 + links.length) % links.length;
    else if (event.key === "ArrowDown") nextIdx = Math.min(links.length - 1, idx + 2);
    else if (event.key === "ArrowUp") nextIdx = Math.max(0, idx - 2);
    if (nextIdx >= 0 && nextIdx !== idx) {
      event.preventDefault();
      links[nextIdx]?.focus();
    }
  };

  return (
    <div className="opl-switcher" ref={containerRef}>
      <button
        ref={buttonRef}
        type="button"
        className="opl-switcher__btn"
        aria-expanded={open}
        aria-controls={open ? panelId : undefined}
        aria-haspopup="dialog"
        aria-label="切换 One Person Lab 产品"
        title="切换 One Person Lab 产品"
        onClick={() => (open ? closePanel(false) : openPanel(false))}
        onKeyDown={onButtonKeyDown}
      >
        <svg aria-hidden="true" fill="currentColor" width="16" height="16" viewBox="0 0 16 16">
          <circle cx="3.25" cy="3.25" r="1.35" />
          <circle cx="8" cy="3.25" r="1.35" />
          <circle cx="12.75" cy="3.25" r="1.35" />
          <circle cx="3.25" cy="8" r="1.35" />
          <circle cx="8" cy="8" r="1.35" />
          <circle cx="12.75" cy="8" r="1.35" />
          <circle cx="3.25" cy="12.75" r="1.35" />
          <circle cx="8" cy="12.75" r="1.35" />
          <circle cx="12.75" cy="12.75" r="1.35" />
        </svg>
      </button>
      {open ? (
        <div
          id={panelId}
          ref={panelRef}
          role="dialog"
          aria-label="One Person Lab 产品矩阵"
          className="opl-switcher__panel"
          onKeyDown={onPanelKeyDown}
        >
          <div className="opl-switcher__caption">One Person Lab 产品矩阵</div>
          <div className="opl-switcher__grid">
            {OPL_SUITE_PRODUCTS.map(item => {
              const isCurrent = item.id === normalizedCurrent;
              const href = `https://${item.subdomain}.${rootDomain}`;
              const Glyph = item.Icon;
              return (
                <a
                  key={item.id}
                  href={href}
                  aria-current={isCurrent ? "page" : undefined}
                  className={`opl-switcher__item${isCurrent ? " is-current" : ""}`}
                  onClick={() => setOpen(false)}
                >
                  <span aria-hidden="true" className="opl-switcher__glyph">
                    <Glyph />
                  </span>
                  <span className="opl-switcher__copy">
                    <span className="opl-switcher__name">{item.name}</span>
                    <span className="opl-switcher__desc">{item.desc}</span>
                  </span>
                </a>
              );
            })}
          </div>
          <div className="opl-switcher__foot">
            <a className="opl-switcher__foot-link" href={`https://${rootDomain}`} onClick={() => setOpen(false)}>
              ← 总站首页
            </a>
            <a className="opl-switcher__foot-link" href={`https://status.${rootDomain}`} onClick={() => setOpen(false)}>
              <span aria-hidden="true" className="opl-switcher__status-dot" />
              <span>服务状态</span>
            </a>
          </div>
        </div>
      ) : null}
    </div>
  );
}

export function useOplTheme(): { theme: OplExplicitTheme; toggle: () => void } {
  const [theme, setTheme] = useState<OplExplicitTheme>(() => resolveEffectiveTheme(readStoredOplTheme()));

  useEffect(() => {
    const sync = () => setTheme(applyDocumentTheme(readStoredOplTheme()));
    sync();
    const media = window.matchMedia?.("(prefers-color-scheme: dark)");
    const onMedia = () => {
      if (!readStoredOplTheme()) sync();
    };
    const onStorage = (event: StorageEvent) => {
      if (event.key === OPL_THEME_STORAGE_KEY || event.key === "color-scheme") sync();
    };
    media?.addEventListener?.("change", onMedia);
    window.addEventListener("storage", onStorage);
    window.addEventListener(OPL_THEME_SYNC_EVENT, sync);
    return () => {
      media?.removeEventListener?.("change", onMedia);
      window.removeEventListener("storage", onStorage);
      window.removeEventListener(OPL_THEME_SYNC_EVENT, sync);
    };
  }, []);

  const toggle = useCallback(() => {
    const next: OplExplicitTheme = theme === "dark" ? "light" : "dark";
    const system: OplExplicitTheme = window.matchMedia?.("(prefers-color-scheme: dark)").matches ? "dark" : "light";
    setTheme(setOplThemePreference(next === system ? "system" : next));
  }, [theme]);

  return { theme, toggle };
}

export function OplThemeToggle({ className }: { className?: string } = {}) {
  const { theme, toggle } = useOplTheme();

  const label = theme === "dark" ? "当前深色外观，点击切换为浅色" : "当前浅色外观，点击切换为深色";
  return (
    <button
      type="button"
      className={className ? `icon-btn opl-theme-btn ${className}` : "icon-btn opl-theme-btn"}
      aria-label={label}
      title={label}
      onClick={toggle}
    >
      {theme === "dark" ? <IconSun /> : <IconMoon />}
    </button>
  );
}
