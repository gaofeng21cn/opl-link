import type { ReactNode } from "react";

interface IconProps {
  className?: string;
}

function Svg({ className, children }: { className?: string; children: ReactNode }) {
  return (
    <svg
      className={className ? `ui-icon ${className}` : "ui-icon"}
      width={16}
      height={16}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.5}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      {children}
    </svg>
  );
}

export function IconBrandMark({ className }: IconProps) {
  return (
    <svg
      className={className ? `brand-mark-svg ${className}` : "brand-mark-svg"}
      viewBox="0 0 64 64"
      fill="none"
      aria-hidden="true"
    >
      <g transform="rotate(-42 32 32)" strokeWidth="5.2" strokeLinecap="round">
        <rect x="11" y="21" width="25" height="22" rx="11" stroke="currentColor" />
        <rect x="28" y="21" width="25" height="22" rx="11" stroke="var(--accent)" />
      </g>
    </svg>
  );
}

export function IconFolder({ className }: IconProps) {
  return (
    <Svg className={className}>
      <path d="M3 7a2 2 0 0 1 2-2h4.2l2 2.2H19a2 2 0 0 1 2 2V18a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7Z" />
    </Svg>
  );
}

export function IconFolderOpen({ className }: IconProps) {
  return (
    <Svg className={className}>
      <path d="M3 7a2 2 0 0 1 2-2h4l2 2.2H18a2 2 0 0 1 2 2v1.3" />
      <path d="M3.2 19 5.6 11.6a1.5 1.5 0 0 1 1.4-1H20.5a1.2 1.2 0 0 1 1.1 1.6L19.4 19a1.5 1.5 0 0 1-1.4 1H4.4A1.2 1.2 0 0 1 3.2 19Z" />
    </Svg>
  );
}

export function IconInbox({ className }: IconProps) {
  return (
    <Svg className={className}>
      <path d="M4 13V6a2 2 0 0 1 2-2h12a2 2 0 0 1 2 2v7" />
      <path d="M4 13h4.5l1.5 2.5h4L15.5 13H20v5a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2v-5Z" />
    </Svg>
  );
}

export function IconFile({ className }: IconProps) {
  return (
    <Svg className={className}>
      <path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8l-5-5Z" />
      <path d="M14 3v5h5" />
    </Svg>
  );
}

export function IconChevronRight({ className }: IconProps) {
  return (
    <Svg className={className}>
      <path d="m9 6 6 6-6 6" />
    </Svg>
  );
}

export function IconChevronDown({ className }: IconProps) {
  return (
    <Svg className={className}>
      <path d="m6 9 6 6 6-6" />
    </Svg>
  );
}

export function IconSearch({ className }: IconProps) {
  return (
    <Svg className={className}>
      <circle cx="11" cy="11" r="7" />
      <path d="m20 20-3.5-3.5" />
    </Svg>
  );
}

export function IconX({ className }: IconProps) {
  return (
    <Svg className={className}>
      <path d="M18 6 6 18" />
      <path d="m6 6 12 12" />
    </Svg>
  );
}

export function IconSquarePen({ className }: IconProps) {
  return (
    <Svg className={className}>
      <path d="M12 4H6a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-6" />
      <path d="M18.4 3.6a2.1 2.1 0 0 1 3 3L12 16l-4 1 1-4 9.4-9.4Z" />
    </Svg>
  );
}

export function IconArchive({ className }: IconProps) {
  return (
    <Svg className={className}>
      <rect x="3" y="4" width="18" height="4" rx="1" />
      <path d="M5 8v10a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8" />
      <path d="M10 12h4" />
    </Svg>
  );
}

export function IconArrowUp({ className }: IconProps) {
  return (
    <Svg className={className}>
      <path d="M12 19V5" />
      <path d="m6 11 6-6 6 6" />
    </Svg>
  );
}

export function IconStop({ className }: IconProps) {
  return (
    <Svg className={className}>
      <rect x="6" y="6" width="12" height="12" rx="2" fill="currentColor" stroke="none" />
    </Svg>
  );
}

export function IconCpu({ className }: IconProps) {
  return (
    <Svg className={className}>
      <rect x="6" y="6" width="12" height="12" rx="2" />
      <rect x="9.5" y="9.5" width="5" height="5" rx="0.5" />
      <path d="M9 3v3M15 3v3M9 18v3M15 18v3M3 9h3M3 15h3M18 9h3M18 15h3" />
    </Svg>
  );
}

export function IconBrain({ className }: IconProps) {
  return (
    <Svg className={className}>
      <path d="M12 5a3.5 3.5 0 0 0-6.4 1.9A3.5 3.5 0 0 0 4 10a3.5 3.5 0 0 0 1.4 2.8A3.5 3.5 0 0 0 9 18.5c1.3 0 2.4-.7 3-1.8" />
      <path d="M12 5a3.5 3.5 0 0 1 6.4 1.9A3.5 3.5 0 0 1 20 10a3.5 3.5 0 0 1-1.4 2.8A3.5 3.5 0 0 1 15 18.5c-1.3 0-2.4-.7-3-1.8" />
      <path d="M12 5v14" />
    </Svg>
  );
}

export function IconTerminal({ className }: IconProps) {
  return (
    <Svg className={className}>
      <rect x="3" y="4" width="18" height="16" rx="2.5" />
      <path d="m7.5 10 3 2.5-3 2.5" />
      <path d="M12.5 15h4" />
    </Svg>
  );
}

export function IconSliders({ className }: IconProps) {
  return (
    <Svg className={className}>
      <path d="M4 7h16M4 17h16" />
      <circle cx="9" cy="7" r="2.2" fill="var(--surface)" />
      <circle cx="15" cy="17" r="2.2" fill="var(--surface)" />
    </Svg>
  );
}

export function IconMonitor({ className }: IconProps) {
  return (
    <Svg className={className}>
      <rect x="3" y="4" width="18" height="12" rx="2" />
      <path d="M8 20h8M12 16v4" />
    </Svg>
  );
}

export function IconShieldLock({ className }: IconProps) {
  return (
    <Svg className={className}>
      <path d="M12 3 5 6v5.5c0 4.6 3 8.5 7 9.5 4-1 7-4.9 7-9.5V6l-7-3Z" />
      <path d="m9.5 12 1.8 1.8 3.5-3.6" />
    </Svg>
  );
}

export function IconPanelRight({ className }: IconProps) {
  return (
    <Svg className={className}>
      <rect x="3" y="4" width="18" height="16" rx="2.5" />
      <path d="M15 4v16" />
    </Svg>
  );
}

export function IconRefresh({ className }: IconProps) {
  return (
    <Svg className={className}>
      <path d="M20 5v5h-5" />
      <path d="M19.3 14.5A7.5 7.5 0 1 1 18.6 7L20 10" />
    </Svg>
  );
}

export function IconLogOut({ className }: IconProps) {
  return (
    <Svg className={className}>
      <path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4" />
      <path d="m16 17 5-5-5-5" />
      <path d="M21 12H9" />
    </Svg>
  );
}

export function IconMenu({ className }: IconProps) {
  return (
    <Svg className={className}>
      <path d="M4 7h16M4 12h16M4 17h16" />
    </Svg>
  );
}

export function IconEye({ className }: IconProps) {
  return (
    <Svg className={className}>
      <path d="M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12Z" />
      <circle cx="12" cy="12" r="2.8" />
    </Svg>
  );
}

export function IconEyeOff({ className }: IconProps) {
  return (
    <Svg className={className}>
      <path d="M3 3l18 18" />
      <path d="M10.6 5.7A9.4 9.4 0 0 1 12 5.5c6 0 9.5 6.5 9.5 6.5a16.4 16.4 0 0 1-3.3 4.2" />
      <path d="M6.4 7.7A16.5 16.5 0 0 0 2.5 12S6 18.5 12 18.5c1.5 0 2.9-.4 4.1-1" />
    </Svg>
  );
}

export function IconSparkles({ className }: IconProps) {
  return (
    <Svg className={className}>
      <path d="m12 3 1.7 4.8L18.5 9.5l-4.8 1.7L12 16l-1.7-4.8L5.5 9.5l4.8-1.7L12 3Z" />
      <path d="m19 16 .8 2.2 2.2.8-2.2.8-.8 2.2-.8-2.2-2.2-.8 2.2-.8.8-2.2Z" />
    </Svg>
  );
}

export function IconCheck({ className }: IconProps) {
  return (
    <Svg className={className}>
      <path d="m5 12.5 4.2 4.2L19 7" />
    </Svg>
  );
}

export function IconCopy({ className }: IconProps) {
  return (
    <Svg className={className}>
      <rect x="9" y="9" width="11" height="11" rx="2" />
      <path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1" />
    </Svg>
  );
}

export function IconAlertTriangle({ className }: IconProps) {
  return (
    <Svg className={className}>
      <path d="M10.3 4.4 2.8 17.5A2 2 0 0 0 4.5 20.5h15a2 2 0 0 0 1.7-3L13.7 4.4a2 2 0 0 0-3.4 0Z" />
      <path d="M12 9.5v4" />
      <circle cx="12" cy="16.5" r="0.7" fill="currentColor" stroke="none" />
    </Svg>
  );
}

export function IconArrowLeft({ className }: IconProps) {
  return (
    <Svg className={className}>
      <path d="M19 12H5" />
      <path d="m11 6-6 6 6 6" />
    </Svg>
  );
}

export function IconPlus({ className }: IconProps) {
  return (
    <Svg className={className}>
      <path d="M12 5v14M5 12h14" />
    </Svg>
  );
}

export function IconPencil({ className }: IconProps) {
  return (
    <Svg className={className}>
      <path d="M12 20h9" />
      <path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4Z" />
    </Svg>
  );
}

export function IconPaperclip({ className }: IconProps) {
  return (
    <Svg className={className}>
      <path d="m21.4 11.1-9.2 9.2a5.5 5.5 0 0 1-7.8-7.8l9.2-9.2a3.7 3.7 0 0 1 5.2 5.2l-9.2 9.2a1.8 1.8 0 0 1-2.6-2.6l8.5-8.5" />
    </Svg>
  );
}

export function IconDownload({ className }: IconProps) {
  return (
    <Svg className={className}>
      <path d="M12 4v11" />
      <path d="m7 11 5 5 5-5" />
      <path d="M4 19.5h16" />
    </Svg>
  );
}

export function IconArrowDown({ className }: IconProps) {
  return (
    <Svg className={className}>
      <path d="M12 5v14" />
      <path d="m6 13 6 6 6-6" />
    </Svg>
  );
}

export function IconActivity({ className }: IconProps) {
  return (
    <Svg className={className}>
      <path d="M3 12h4l2.5-6 4 12 2.5-6h5" />
    </Svg>
  );
}

export function IconLayoutGrid({ className }: IconProps) {
  return (
    <Svg className={className}>
      <rect x="3.5" y="3.5" width="7" height="7" rx="1.6" />
      <rect x="13.5" y="3.5" width="7" height="7" rx="1.6" />
      <rect x="3.5" y="13.5" width="7" height="7" rx="1.6" />
      <rect x="13.5" y="13.5" width="7" height="7" rx="1.6" />
    </Svg>
  );
}

export function IconLaptop({ className }: IconProps) {
  return (
    <Svg className={className}>
      <rect x="4" y="5" width="16" height="11" rx="1.8" />
      <path d="M2 19h20" />
    </Svg>
  );
}

export function IconServer({ className }: IconProps) {
  return (
    <Svg className={className}>
      <rect x="3.5" y="4" width="17" height="6.5" rx="1.5" />
      <rect x="3.5" y="13.5" width="17" height="6.5" rx="1.5" />
      <circle cx="7.2" cy="7.25" r="0.7" fill="currentColor" stroke="none" />
      <circle cx="7.2" cy="16.75" r="0.7" fill="currentColor" stroke="none" />
    </Svg>
  );
}

export function IconTablet({ className }: IconProps) {
  return (
    <Svg className={className}>
      <rect x="5" y="3" width="14" height="18" rx="2.2" />
      <path d="M11 17.5h2" />
    </Svg>
  );
}

export function IconCloud({ className }: IconProps) {
  return (
    <Svg className={className}>
      <path d="M7.5 18.5h9.2a4.3 4.3 0 0 0 .7-8.54A5.5 5.5 0 0 0 6.8 8.7 3.8 3.8 0 0 0 7.5 18.5Z" />
    </Svg>
  );
}

export function IconGlobe({ className }: IconProps) {
  return (
    <Svg className={className}>
      <circle cx="12" cy="12" r="9" />
      <path d="M3.6 9h16.8M3.6 15h16.8" />
      <ellipse cx="12" cy="12" rx="4" ry="9" />
    </Svg>
  );
}

export function IconSun({ className }: IconProps) {
  return (
    <Svg className={className}>
      <circle cx="12" cy="12" r="4" />
      <path d="M12 2.5v2.2M12 19.3v2.2M4.9 4.9l1.6 1.6M17.5 17.5l1.6 1.6M2.5 12h2.2M19.3 12h2.2M4.9 19.1l1.6-1.6M17.5 6.5l1.6-1.6" />
    </Svg>
  );
}

export function IconMoon({ className }: IconProps) {
  return (
    <Svg className={className}>
      <path d="M20.2 14.5A8.2 8.2 0 0 1 9.5 3.8a8.5 8.5 0 1 0 10.7 10.7Z" />
    </Svg>
  );
}

export function IconMoreHorizontal({ className }: IconProps) {
  return (
    <Svg className={className}>
      <circle cx="5.5" cy="12" r="1.2" fill="currentColor" stroke="none" />
      <circle cx="12" cy="12" r="1.2" fill="currentColor" stroke="none" />
      <circle cx="18.5" cy="12" r="1.2" fill="currentColor" stroke="none" />
    </Svg>
  );
}

export function IconKey({ className }: IconProps) {
  return (
    <Svg className={className}>
      <circle cx="7.5" cy="15.5" r="4" />
      <path d="m10.5 12.5 9-9" />
      <path d="m16.5 6.5 2.5 2.5M14 9l2 2" />
    </Svg>
  );
}

export function IconMail({ className }: IconProps) {
  return (
    <Svg className={className}>
      <rect x="3" y="5" width="18" height="14" rx="2" />
      <path d="m4 7 8 6 8-6" />
    </Svg>
  );
}

export function IconPower({ className }: IconProps) {
  return (
    <Svg className={className}>
      <path d="M12 2.5v9.5" />
      <path d="M18.36 6.64a9 9 0 1 1-12.73 0" />
    </Svg>
  );
}
