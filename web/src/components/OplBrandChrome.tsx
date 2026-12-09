import {
  useCallback, useEffect, useId, useLayoutEffect, useRef, useState,
  type ComponentType, type CSSProperties, type KeyboardEvent as ReactKeyboardEvent,
} from "react";
import { createPortal } from "react-dom";
import type { HostPlatformKind } from "../ui-helpers.ts";
import {
  IconBrandMark, IconCloud, IconGlobe, IconKey, IconLaptop, IconMail, IconMonitor, IconMoon, IconServer,
  IconSun, IconTablet,
} from "./Icons.tsx";

export type OplExplicitTheme = "light" | "dark";
export type OplThemePreference = "system" | OplExplicitTheme;

const OPL_THEME_STORAGE_KEY = "opl-theme";
const OPL_THEME_SYNC_EVENT = "opl-theme-change";

interface OplSuiteProduct {
  id: "cloud" | "gateway" | "link" | "mailx" | "desk" | "netfleet";
  name: string;
  desc: string;
  subdomain: string;
  Icon: ComponentType<{ className?: string }>;
}

const OPL_SUITE_PRODUCTS: ReadonlyArray<OplSuiteProduct> = [
  { id: "cloud", name: "Cloud", desc: "云端空间", subdomain: "cloud", Icon: IconCloud },
  { id: "gateway", name: "Gateway", desc: "模型网关", subdomain: "gateway", Icon: IconKey },
  { id: "link", name: "Link", desc: "跨设备工作台", subdomain: "link", Icon: IconServer },
  { id: "mailx", name: "MailX", desc: "智能邮箱", subdomain: "mailx", Icon: IconMail },
  { id: "desk", name: "Desk", desc: "远程桌面", subdomain: "desk", Icon: IconMonitor },
  { id: "netfleet", name: "NetFleet", desc: "智能网络", subdomain: "netfleet", Icon: IconGlobe },
];

export function resolveOplRootDomain(): string {
  if (typeof window === "undefined") return "medopl.com";
  const host = window.location.hostname.trim().toLowerCase();
  if (!host || host === "localhost" || host === "127.0.0.1" || host.endsWith(".localhost")) {
    return "medopl.com";
  }
  const parts = host.split(".");
  if (parts.length >= 2) {
    return parts.slice(-2).join(".");
  }
  return "medopl.com";
}

export function buildOplProductUrl(subdomain: string, path = ""): string {
  const cleanSub = subdomain.trim().replace(/[^a-z0-9-]/gi, "");
  const cleanPath = path ? (path.startsWith("/") ? path : `/${path}`) : "";
  return `https://${cleanSub}.${resolveOplRootDomain()}${cleanPath}`;
}

function readStoredOplTheme(): OplExplicitTheme | null {
  if (typeof window === "undefined") return null;
  try {
    const direct = localStorage.getItem(OPL_THEME_STORAGE_KEY);
    if (direct === "light" || direct === "dark") return direct;
    const legacy = localStorage.getItem("color-scheme");
    if (legacy === "light" || legacy === "dark") {
      localStorage.setItem(OPL_THEME_STORAGE_KEY, legacy);
      return legacy;
    }
  } catch {
    // Ignore storage access errors.
  }
  return null;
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
    if (stored) {
      document.documentElement.dataset.theme = stored;
    } else {
      delete document.documentElement.dataset.theme;
    }
    const meta = document.querySelector<HTMLMetaElement>('meta[name="color-scheme"]');
    if (meta) {
      meta.content = stored ?? "light dark";
    }
  }
  return effective;
}

export function initOplTheme(): void {
  applyDocumentTheme(readStoredOplTheme());
}

export function readOplThemePreference(): OplThemePreference {
  return readStoredOplTheme() ?? "system";
}

export function setOplThemePreference(preference: OplThemePreference): void {
  const stored: OplExplicitTheme | null = preference === "system" ? null : preference;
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
  applyDocumentTheme(stored);
  if (typeof window !== "undefined") {
    window.dispatchEvent(new Event(OPL_THEME_SYNC_EVENT));
  }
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
      <IconBrandMark className="opl-brand-mark" />
      <span className="opl-brand-wordmark">
        <span className="opl-brand-parent">{compact ? "OPL" : "One Person Lab"}</span>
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
  placement = "bottom-start",
}: {
  current?: OplSuiteProduct["id"] | "remote";
  placement?: "bottom-start" | "bottom-end";
}) {
  const normalizedCurrent = current === "remote" ? "link" : current;
  const [open, setOpen] = useState(false);
  const [panelStyle, setPanelStyle] = useState<CSSProperties>({});
  const panelId = useId();
  const containerRef = useRef<HTMLDivElement>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const rootDomain = resolveOplRootDomain();

  const updatePosition = useCallback(() => {
    const btn = buttonRef.current;
    if (!btn || typeof window === "undefined") return;
    const rect = btn.getBoundingClientRect();
    const vw = window.innerWidth;
    const panelWidth = Math.min(316, vw - 24);
    const desiredLeft = placement === "bottom-end" ? rect.right - panelWidth : rect.left;
    const clampedLeft = Math.max(12, Math.min(desiredLeft, vw - panelWidth - 12));
    setPanelStyle({
      position: "fixed",
      top: `${Math.round(rect.bottom + 8)}px`,
      left: `${Math.round(clampedLeft)}px`,
      width: `${Math.round(panelWidth)}px`,
    });
  }, [placement]);

  const closePanel = useCallback((restoreFocus = false) => {
    setOpen(false);
    if (restoreFocus) buttonRef.current?.focus();
  }, []);

  const openPanel = useCallback((focusFirst = false) => {
    updatePosition();
    setOpen(true);
    if (focusFirst) {
      requestAnimationFrame(() => {
        panelRef.current?.querySelector<HTMLAnchorElement>("a[href]")?.focus();
      });
    }
  }, [updatePosition]);

  useLayoutEffect(() => {
    if (!open) return;
    updatePosition();
    const onViewportChange = () => updatePosition();
    window.addEventListener("resize", onViewportChange);
    window.addEventListener("scroll", onViewportChange, true);
    return () => {
      window.removeEventListener("resize", onViewportChange);
      window.removeEventListener("scroll", onViewportChange, true);
    };
  }, [open, updatePosition]);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: PointerEvent) => {
      if (
        event.target instanceof Node &&
        !containerRef.current?.contains(event.target) &&
        !panelRef.current?.contains(event.target)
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

  const panelNode = open ? (
    <div
      id={panelId}
      ref={panelRef}
      role="dialog"
      aria-label="One Person Lab 产品矩阵"
      className="opl-switcher__panel"
      style={panelStyle}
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
  ) : null;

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
        <svg aria-hidden="true" fill="currentColor" width="15" height="15" viewBox="0 0 16 16">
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
      {panelNode && typeof document !== "undefined" ? createPortal(panelNode, document.body) : null}
    </div>
  );
}

export function OplThemeToggle() {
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

  const toggle = () => {
    const next: OplExplicitTheme = theme === "dark" ? "light" : "dark";
    const system: OplExplicitTheme = window.matchMedia?.("(prefers-color-scheme: dark)").matches ? "dark" : "light";
    try {
      if (next === system) {
        localStorage.removeItem(OPL_THEME_STORAGE_KEY);
        localStorage.removeItem("color-scheme");
        setTheme(applyDocumentTheme(null));
      } else {
        localStorage.setItem(OPL_THEME_STORAGE_KEY, next);
        localStorage.removeItem("color-scheme");
        setTheme(applyDocumentTheme(next));
      }
    } catch {
      setTheme(applyDocumentTheme(next));
    }
    window.dispatchEvent(new Event(OPL_THEME_SYNC_EVENT));
  };

  const label = theme === "dark" ? "当前深色外观，点击切换浅色" : "当前浅色外观，点击切换深色";
  return (
    <button
      type="button"
      className="icon-btn opl-theme-btn"
      aria-label={label}
      title={label}
      onClick={toggle}
    >
      {theme === "dark" ? <IconSun /> : <IconMoon />}
    </button>
  );
}
