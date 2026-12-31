import { Suspense, lazy, useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import {
  BrowserSession, buildDeskLaunchUrl, isTrustedOriginWithFallback, LinkAPI, resolveSafeDeskOrigin, SessionError,
  type AccountHostSummary, type AccountSummary, type BootstrapResponse, type DeskHostMeta, type DesktopInfo, type Fields,
  type HarnessDescriptor, type OwnerEvent, type PendingServerRequest, type ThreadItem, type ThreadSnapshot,
  type ThreadSummary, type ThreadTurn, type TransportStats,
} from "./protocol/index.ts";
import { ConfirmActionDialog } from "./components/ConfirmActionDialog.tsx";
import { Composer, type ProjectDirectoryOption } from "./components/Composer.tsx";
import { ConnectionStatusPopover } from "./components/ConnectionStatusPopover.tsx";
import {
  IconArchive, IconArrowDown, IconCheck, IconChevronDown, IconChevronRight, IconCopy, IconEye, IconFile, IconFolder,
  IconFolderOpen, IconInbox, IconLayoutGrid, IconLogOut, IconMenu, IconMonitor, IconMoon, IconMoreHorizontal, IconPanelRight, IconPaperclip,
  IconPencil, IconPlus, IconPower, IconRefresh, IconSearch, IconShieldLock, IconSliders, IconSparkles, IconSquarePen, IconSun, IconTerminal, IconX,
} from "./components/Icons.tsx";
import {
  buildOplProductUrl, HostPlatformIcon, OplAppSwitcher, OplBrandLockup, OplLiquidGlassIcon, OplThemeToggle, useOplTheme,
} from "./components/OplBrandChrome.tsx";
import { MarkdownView } from "./components/MarkdownView.tsx";
import { createNativeSessionOptions, initNativeShell, isNativeShell, registerPush, subscribeNativeEvent, triggerHaptic } from "./native/bridge.ts";
import { composePromptWithPhoneContexts, extractPhoneCapabilityBlocks, parseComposerInsertPayload, type PhoneContextItem } from "./phone-context.ts";
import { RenameThreadDialog } from "./components/RenameThreadDialog.tsx";
import { SignInView } from "./components/SignInView.tsx";
import { UpdateNoticeStrip } from "./components/UpdateNoticeStrip.tsx";
import type { InspectorTabKey } from "./components/WorkspaceInspector.tsx";
import { useAutoUpdateNotice } from "./update-monitor.ts";

const WorkspaceInspector = lazy(() => import("./components/WorkspaceInspector.tsx").then(m => ({ default: m.WorkspaceInspector })));
const AccountSummaryDialog = lazy(() => import("./components/AccountDialogs.tsx").then(m => ({ default: m.AccountSummaryDialog })));
const LinkSettingsDialog = lazy(() => import("./components/AccountDialogs.tsx").then(m => ({ default: m.LinkSettingsDialog })));
const DesktopConnectDialog = lazy(() => import("./components/DesktopConnectDialog.tsx").then(m => ({ default: m.DesktopConnectDialog })));
const RemoteCockpit = lazy(() => import("./components/RemoteCockpit.tsx").then(m => ({ default: m.RemoteCockpit })));
const ApprovalDialog = lazy(() => import("./components/ApprovalDialog.tsx").then(m => ({ default: m.ApprovalDialog })));

let demoModePromise: Promise<typeof import("./demo/demo-mode.ts")> | null = null;
const loadDemoMode = () => (demoModePromise ??= import("./demo/demo-mode.ts"));
import {
  applyStreamingDraftToSnapshot, buildCockpitSummary, canArchiveThread, canForkLockedThread, canRenameThread,
  captureGroupLayoutSnapshot, createThreadOrderState, dedupeThreads, describePendingRequest, describeProcessItem,
  deskHostsEquivalent, disambiguateHostLabel, draftStorageKey, extractText, formatHarnessDisplayName, formatHostDirectoryError, formatLinkError,
  formatRelativeTime, formatSiteLabel, getCachedSnapshot, groupThreads, groupTurnItems, harnessFilterOptions, hostsEquivalent, isThreadUnreadCompleted,
  isWriterLockConflictError, markThreadOrderRead, matchesHarnessFilter, normalizeDisplayHosts, normalizeModels,
  pickPreferredHost, prependOlderTurns, readCumulativeRelayBytes, reconcileThreadOrderState, requestsEquivalent,
  resolveContextualNewHarness, resolveEffortChoices, resolveHostPlatform, sanitizeDisplayText, setCachedSnapshot,
  stabilizeGroupsWhileHovered, supportsHarnessModels, threadDisplayInfo, threadOrderKey, threadSourceBadge, threadsEquivalent,
  writeCumulativeRelayBytes,
  type CockpitPendingItem, type HarnessFilterOption, type ModelChoice, type ThreadGroup, type ThreadOrderState,
} from "./ui-helpers.ts";

function ProcessStepCard({
  item,
  busy,
  onExpand,
}: {
  item: ThreadItem;
  busy: boolean;
  onExpand: () => void;
}) {
  const info = describeProcessItem(item);
  const truncated = item.truncated === true;

  return (
    <details className="process-step">
      <summary className="process-step-summary">
        <span className="process-title">
          <span className="badge">{info.badge}</span>
          <span className="process-step-title">{info.title}</span>
        </span>
        <span className="process-step-state">
          {truncated ? "摘要" : item.status === "inProgress" ? "进行中" : "详情"}
        </span>
      </summary>
      <div className="process-body">
        {info.detail ? (
          <pre className="code-pre scroller">{info.detail}</pre>
        ) : (
          <span className="conv-subtitle">暂无输出正文</span>
        )}
        {truncated && (
          <div>
            <button type="button" className="btn btn-sm" disabled={busy} onClick={onExpand}>
              {busy ? "正在加载完整内容…" : "查看完整内容"}
            </button>
          </div>
        )}
      </div>
    </details>
  );
}

function ProcessGroup({
  items,
  expandingId,
  onExpandItem,
}: {
  items: ThreadItem[];
  expandingId: string | null;
  onExpandItem: (itemId: string) => void;
}) {
  const activeItem = items.find(it => it.status === "inProgress");
  const hasActive = Boolean(activeItem);
  const summaryLabel = hasActive
    ? `正在执行 · ${describeProcessItem(activeItem!).badge}`
    : `思考与执行 · ${items.length} 步`;

  return (
    <details className="process-group" open={hasActive}>
      <summary className="process-group-summary">
        <span className="process-group-main">
          <IconSparkles className="process-group-icon" />
          <span>{summaryLabel}</span>
          {hasActive && <span className="status-dot running" />}
        </span>
        <IconChevronRight className="process-group-chevron" />
      </summary>
      <div className="process-group-list">
        {items.map(item => (
          <ProcessStepCard
            key={item.id}
            item={item}
            busy={expandingId === item.id}
            onExpand={() => onExpandItem(item.id)}
          />
        ))}
      </div>
    </details>
  );
}

function AssistantCopyButton({ text }: { text: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <button
      type="button"
      className="msg-copy-btn"
      aria-label="复制回复全文"
      title="复制回复全文"
      onClick={() => {
        void navigator.clipboard?.writeText(text).then(() => {
          setCopied(true);
          setTimeout(() => setCopied(false), 1600);
        }).catch(() => {});
      }}
    >
      {copied ? <IconCheck /> : <IconCopy />}
      <span>{copied ? "已复制" : "复制"}</span>
    </button>
  );
}

function TurnRow({
  turn,
  expandingId,
  onExpandItem,
}: {
  turn: ThreadTurn;
  expandingId: string | null;
  onExpandItem: (turnId: string, itemId: string) => void;
}) {
  const segments = useMemo(() => groupTurnItems(turn.items), [turn.items]);
  const hasVisibleOutput = segments.some(seg => (
    (seg.kind === "assistant" && Boolean(extractText(seg.item)))
    || (seg.kind === "processGroup" && seg.items.length > 0)
  ));

  return (
    <div className="turn-block">
      {segments.map(seg => {
        if (seg.kind === "user") {
          const text = extractText(seg.item);
          const itemAttachments = Array.isArray(seg.item.attachments) ? seg.item.attachments as Fields[] : [];
          const { contexts: phoneBlocks, bodyText } = extractPhoneCapabilityBlocks(text);
          return (
            <div key={seg.id} className="msg-user">
              {itemAttachments.length > 0 && (
                <div className="msg-user-attachments">
                  {itemAttachments.map((att, idx) => (
                    <span key={idx} className="badge">
                      <IconPaperclip />
                      <span>{typeof att?.name === "string" && att.name ? att.name : `附件 ${idx + 1}`}</span>
                    </span>
                  ))}
                </div>
              )}
              {phoneBlocks.length > 0 && (
                <div className="msg-user-phone-contexts">
                  {phoneBlocks.map((ctx, idx) => (
                    <article key={`${ctx.module}-${ctx.title}-${idx}`} className="phone-context-card">
                      {ctx.lines.length > 0 ? (
                        <details className="phone-context-details">
                          <summary className="phone-context-summary">
                            <span className="phone-context-main">
                              <IconSparkles className="phone-context-icon" />
                              <span className="phone-context-copy">
                                <span className="phone-context-title">{ctx.title}</span>
                                <span className="phone-context-desc">{ctx.summary}</span>
                              </span>
                            </span>
                            <IconChevronRight className="phone-context-chevron" />
                          </summary>
                          <ul className="phone-context-list">
                            {ctx.lines.map((line, lineIdx) => (
                              <li key={lineIdx}>{line}</li>
                            ))}
                          </ul>
                        </details>
                      ) : (
                        <div className="phone-context-summary is-static">
                          <span className="phone-context-main">
                            <IconSparkles className="phone-context-icon" />
                            <span className="phone-context-copy">
                              <span className="phone-context-title">{ctx.title}</span>
                              <span className="phone-context-desc">{ctx.summary}</span>
                            </span>
                          </span>
                        </div>
                      )}
                    </article>
                  ))}
                </div>
              )}
              {bodyText && <div className="msg-user-body">{bodyText}</div>}
            </div>
          );
        }
        if (seg.kind === "assistant") {
          const text = extractText(seg.item);
          return text ? (
            <div key={seg.id} className="msg-assistant">
              <MarkdownView text={text} streaming={turn.status === "inProgress"} />
              {turn.status !== "inProgress" && (
                <div className="msg-assistant-actions">
                  <AssistantCopyButton text={text} />
                </div>
              )}
            </div>
          ) : null;
        }
        return (
          <ProcessGroup
            key={seg.id}
            items={seg.items}
            expandingId={expandingId}
            onExpandItem={itemId => onExpandItem(turn.id, itemId)}
          />
        );
      })}
      {turn.status === "inProgress" && !hasVisibleOutput && (
        <div className="turn-thinking-row" role="status">
          <span className="status-dot running" aria-hidden="true" />
          <span>正在思考与生成回复…</span>
        </div>
      )}
      {turn.status === "failed" && (
        <div className="error-banner" role="alert">
          {turn.failure?.hint?.trim() || "这次执行未完成，可展开上方过程详情或继续提问。"}
        </div>
      )}
    </div>
  );
}

function defaultWritableHarness(harnesses: HarnessDescriptor[]): string {
  return harnesses.find(h => h.online && h.mode === "readwrite")?.id ?? harnesses[0]?.id ?? "codex";
}

function describeFilterOptionStatus(entry: HarnessFilterOption): string {
  if (!entry.online) return entry.threadCount > 0 ? "当前离线 · 历史会话" : "当前离线";
  if (entry.id === "antigravity") {
    return entry.mode === "readwrite" ? "在线 · CLI 与桌面会话" : "在线 · 桌面只读会话";
  }
  return entry.mode === "readonly" ? "在线 · 只读会话" : "在线";
}

type ConnectionState = "idle" | "connecting" | "connected" | "reconnecting" | "offline";

interface HostCacheEntry {
  bootstrap: BootstrapResponse | null;
  recentThreads: ThreadSummary[];
  archivedThreads: ThreadSummary[];
  recentOrder: ThreadOrderState;
  archivedOrder: ThreadOrderState;
  modelsByHarness: Record<string, ModelChoice[]>;
  requests: PendingServerRequest[];
  selectedThreadId: string | null;
  threadSnapshot: ThreadSnapshot | null;
  snapshots: Map<string, ThreadSnapshot>;
}

function emptyHostCache(): HostCacheEntry {
  return {
    bootstrap: null,
    recentThreads: [],
    archivedThreads: [],
    recentOrder: createThreadOrderState(),
    archivedOrder: createThreadOrderState(),
    modelsByHarness: {},
    requests: [],
    selectedThreadId: null,
    threadSnapshot: null,
    snapshots: new Map(),
  };
}

const MAX_ATTACHMENT_COUNT = 5;
const MAX_ATTACHMENT_BYTES = 10 * 1024 * 1024;

function hidePopoverSafe(el: HTMLDivElement | null) {
  if (!el) return;
  try {
    el.hidePopover?.();
  } catch { /* ignore when closed or unsupported */ }
}

function pathBasename(raw: string | undefined): string {
  if (!raw) return "";
  return raw.replace(/\/+$/, "").split(/[\\/]/).filter(Boolean).pop() || raw;
}

export default function App() {
  const sessionRef = useRef<BrowserSession | null>(null);
  if (!sessionRef.current) {
    sessionRef.current = new BrowserSession(isNativeShell() ? createNativeSessionOptions() : {});
  }
  const session = sessionRef.current;

  const hostPopId = useId();
  const agentFilterPopId = useId();
  const mobileMorePopId = useId();
  const { theme: activeTheme, toggle: toggleTheme } = useOplTheme();
  const hostPopRef = useRef<HTMLDivElement | null>(null);
  const agentFilterPopRef = useRef<HTMLDivElement | null>(null);
  const mobileMorePopRef = useRef<HTMLDivElement | null>(null);

  const [checkingAuth, setCheckingAuth] = useState(true);
  const [demoMode, setDemoMode] = useState(false);
  const updateMonitor = useAutoUpdateNotice({ disabled: demoMode });
  const [accountEmail, setAccountEmail] = useState<string | null>(null);
  const [accountSummary, setAccountSummary] = useState<AccountSummary | null>(null);
  const [accountDialogOpen, setAccountDialogOpen] = useState(false);
  const [settingsDialogOpen, setSettingsDialogOpen] = useState(false);
  const [hosts, setHosts] = useState<AccountHostSummary[]>([]);
  const [deskHosts, setDeskHosts] = useState<DeskHostMeta[]>([]);
  const [directoryDeskOrigin, setDirectoryDeskOrigin] = useState<string | null>(null);
  const [selectedHostId, setSelectedHostId] = useState<string | null>(null);
  const [wakingHostKeys, setWakingHostKeys] = useState<Record<string, boolean>>({});
  const [wakeFeedback, setWakeFeedback] = useState<{ hostKey: string; message: string; isError?: boolean } | null>(null);

  const [api, setApi] = useState<LinkAPI | null>(null);
  const [transportStats, setTransportStats] = useState<TransportStats | null>(null);
  const [cumulativeRelayBytes, setCumulativeRelayBytes] = useState<number>(() => readCumulativeRelayBytes());
  const [archivingThreadId, setArchivingThreadId] = useState<string | null>(null);
  const [connectionState, setConnectionState] = useState<ConnectionState>("idle");
  const [bootstrap, setBootstrap] = useState<BootstrapResponse | null>(null);
  const [threads, setThreads] = useState<ThreadSummary[]>([]);
  const [orderState, setOrderState] = useState<ThreadOrderState>(() => createThreadOrderState());
  const [modelsByHarness, setModelsByHarness] = useState<Record<string, ModelChoice[]>>({});
  const [modelsLoadingByHarness, setModelsLoadingByHarness] = useState<Record<string, boolean>>({});
  const [requests, setRequests] = useState<PendingServerRequest[]>([]);

  const [showArchived, setShowArchived] = useState(false);
  const [collapsedGroups, setCollapsedGroups] = useState<Record<string, boolean>>({});
  const [harnessFilter, setHarnessFilter] = useState<string>("all");
  const [onlyRunning, setOnlyRunning] = useState(false);
  const [searchTerm, setSearchTerm] = useState("");
  const [sidebarHovered, setSidebarHovered] = useState(false);
  const [selectedThreadId, setSelectedThreadId] = useState<string | null>(null);
  const [threadSnapshot, setThreadSnapshot] = useState<ThreadSnapshot | null>(null);
  const [loadingThread, setLoadingThread] = useState(false);
  const [loadingOlder, setLoadingOlder] = useState(false);
  const [expandingItemId, setExpandingItemId] = useState<string | null>(null);

  const [draftsByKey, setDraftsByKey] = useState<Record<string, string>>({});
  const [attachmentsByKey, setAttachmentsByKey] = useState<Record<string, File[]>>({});
  const [phoneContextsByKey, setPhoneContextsByKey] = useState<Record<string, PhoneContextItem[]>>({});
  const [preferredHarnessId, setPreferredHarnessId] = useState("codex");
  const [newHarnessId, setNewHarnessId] = useState("codex");
  const [newThreadCwd, setNewThreadCwd] = useState("");
  const [modelSelectionByHarness, setModelSelectionByHarness] = useState<Record<string, { model: string; effort: string }>>({});
  const [submitting, setSubmitting] = useState(false);
  const [showSendingHint, setShowSendingHint] = useState(false);

  useEffect(() => {
    if (!submitting) {
      setShowSendingHint(false);
      return;
    }
    const timer = setTimeout(() => setShowSendingHint(true), 400);
    return () => clearTimeout(timer);
  }, [submitting]);

  const [activeRequest, setActiveRequest] = useState<PendingServerRequest | null>(null);
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [inspectorOpen, setInspectorOpen] = useState(false);
  const [inspectorTab, setInspectorTab] = useState<InspectorTabKey>("files");
  const [isCompactViewport, setIsCompactViewport] = useState(() => (
    typeof window !== "undefined" && typeof window.matchMedia === "function"
      ? window.matchMedia("(max-width: 840px)").matches
      : false
  ));
  const [isOverlayInspectorViewport, setIsOverlayInspectorViewport] = useState(() => (
    typeof window !== "undefined" && typeof window.matchMedia === "function"
      ? window.matchMedia("(max-width: 1120px)").matches
      : false
  ));
  const [reconnectNonce, setReconnectNonce] = useState(0);
  const [cacheVersion, setCacheVersion] = useState(0);
  const [isAtBottom, setIsAtBottom] = useState(true);
  const [unseenUpdates, setUnseenUpdates] = useState(false);
  const [hostError, setHostError] = useState<string | null>(null);
  const [renamingThread, setRenamingThread] = useState<ThreadSummary | null>(null);
  const [renamingBusy, setRenamingBusy] = useState(false);
  const [renameError, setRenameError] = useState<string | null>(null);
  const [lockedConflict, setLockedConflict] = useState<{
    hostId: string;
    threadId: string;
    message: string;
  } | null>(null);
  const [pendingConfirmation, setPendingConfirmation] = useState<
    | { kind: "archive"; api: LinkAPI; hostId: string; item: ThreadSummary }
    | { kind: "reset-relay-usage" }
    | null
  >(null);
  const [desktopDialogOpen, setDesktopDialogOpen] = useState(false);
  const [desktopLoading, setDesktopLoading] = useState(false);
  const [desktopConfiguring, setDesktopConfiguring] = useState(false);
  const [desktopError, setDesktopError] = useState<string | null>(null);
  const [desktopNotice, setDesktopNotice] = useState<string | null>(null);
  const [desktopInfo, setDesktopInfo] = useState<DesktopInfo | null>(null);
  const desktopRequestIdRef = useRef(0);
  const desktopInfoRef = useRef<DesktopInfo | null>(null);
  const activeHostRef = useRef<AccountHostSummary | null>(null);
  const activeHostLabelRef = useRef("");
  const deskOriginRef = useRef(resolveSafeDeskOrigin(buildOplProductUrl("desk")));
  const requestedHostRef = useRef<string | null>(
    typeof window !== "undefined" ? new URLSearchParams(window.location.search).get("host")?.trim() || null : null,
  );
  const wakePollTimersRef = useRef<Set<ReturnType<typeof setTimeout>>>(new Set());

  const selectedThreadRef = useRef<string | null>(null);
  const snapshotRef = useRef<ThreadSnapshot | null>(null);
  const apiRef = useRef<LinkAPI | null>(null);
  const bootstrapRef = useRef<BootstrapResponse | null>(null);
  const showArchivedRef = useRef(false);
  const selectedHostIdRef = useRef<string | null>(null);
  const preferredHarnessRef = useRef("codex");
  const connectionStateRef = useRef<ConnectionState>("idle");
  const hostDirectoryFailuresRef = useRef(0);
  const hostRefreshInFlightRef = useRef(false);
  const lastHostRefreshAtRef = useRef(0);
  const hostDirectoryErrorRef = useRef<string | null>(null);
  const hostCacheRef = useRef(new Map<string, HostCacheEntry>());
  const modelFetchInFlightRef = useRef<Set<string>>(new Set());
  const modelFetchAttemptedRef = useRef<Set<string>>(new Set());
  const lastSessionRelayBytesRef = useRef(0);
  const messagesScrollRef = useRef<HTMLDivElement | null>(null);
  const jumpBottomBtnRef = useRef<HTMLButtonElement | null>(null);
  const jumpBtnFocusedRef = useRef(false);
  const stickToBottomRef = useRef(true);
  const prevThreadKeyRef = useRef<string | null>(null);
  const pendingScrollAnchorRef = useRef<{ scrollTop: number; scrollHeight: number } | null>(null);
  const threadListRef = useRef<HTMLDivElement | null>(null);
  const frozenHoverLayoutRef = useRef<Map<string, string[]> | null>(null);
  const lastRenderedGroupsRef = useRef<ThreadGroup[]>([]);
  const pendingSidebarAnchorRef = useRef<{
    hostId: string;
    archived: boolean;
    scrollTop: number;
    candidates: { key: string; prevIndex: number; offsetTop: number }[];
  } | null>(null);
  const pendingJumpRequestRef = useRef<CockpitPendingItem | null>(null);
  const sidebarRef = useRef<HTMLElement | null>(null);
  const inspectorRef = useRef<HTMLElement | null>(null);
  const mainPaneRef = useRef<HTMLElement | null>(null);
  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const composerTextareaRef = useRef<HTMLTextAreaElement | null>(null);
  const menuTriggerRef = useRef<HTMLButtonElement | null>(null);
  selectedThreadRef.current = selectedThreadId;
  snapshotRef.current = threadSnapshot;
  apiRef.current = api;
  bootstrapRef.current = bootstrap;
  showArchivedRef.current = showArchived;
  selectedHostIdRef.current = selectedHostId;
  preferredHarnessRef.current = preferredHarnessId;
  connectionStateRef.current = connectionState;

  const releaseIdleCodexThread = useCallback((threadId?: string | null, harnessId?: string | null) => {
    const client = apiRef.current;
    const caps = bootstrapRef.current?.capabilities;
    if (!client || !Array.isArray(caps) || !caps.includes("releaseThread")) return;
    if (harnessId && harnessId !== "codex") return;
    void client.releaseThread(threadId || undefined, "codex").catch(() => {});
  }, []);

  useEffect(() => {
    if (typeof document === "undefined") return;
    const onVisibility = () => {
      if (document.visibilityState === "hidden") {
        const prev = snapshotRef.current;
        releaseIdleCodexThread(prev?.id ?? selectedThreadRef.current, prev?.harnessId);
      }
    };
    document.addEventListener("visibilitychange", onVisibility);
    return () => document.removeEventListener("visibilitychange", onVisibility);
  }, [releaseIdleCodexThread]);

  const activeDraftKey = draftStorageKey(selectedHostId, selectedThreadId);
  const draft = draftsByKey[activeDraftKey] ?? "";
  const attachments = attachmentsByKey[activeDraftKey] ?? [];
  const phoneContexts = phoneContextsByKey[activeDraftKey] ?? [];
  const bumpCacheVersion = useCallback(() => setCacheVersion(v => v + 1), []);

  useEffect(() => {
    lastSessionRelayBytesRef.current = 0;
  }, [accountEmail]);

  const ensureHostCache = useCallback((hostId: string): HostCacheEntry => {
    let entry = hostCacheRef.current.get(hostId);
    if (!entry) {
      entry = emptyHostCache();
      hostCacheRef.current.set(hostId, entry);
    }
    return entry;
  }, []);

  useEffect(() => session.installPagehideRevocation(), [session]);
  useEffect(() => initNativeShell(), []);
  useEffect(() => {
    if (typeof window === "undefined" || !window.visualViewport) return;
    const vv = window.visualViewport;
    const syncKeyboardInset = () => {
      const inset = Math.max(0, Math.round(window.innerHeight - vv.height - vv.offsetTop));
      document.documentElement.style.setProperty("--keyboard-inset-bottom", `${inset}px`);
    };
    syncKeyboardInset();
    vv.addEventListener("resize", syncKeyboardInset);
    vv.addEventListener("scroll", syncKeyboardInset);
    return () => {
      vv.removeEventListener("resize", syncKeyboardInset);
      vv.removeEventListener("scroll", syncKeyboardInset);
      document.documentElement.style.removeProperty("--keyboard-inset-bottom");
    };
  }, []);
  useEffect(() => subscribeNativeEvent("composer:insert", payload => {
    const parsed = parseComposerInsertPayload(payload);
    if (parsed.phoneContexts.length === 0 && !parsed.plainText) return;
    if (parsed.phoneContexts.length > 0) {
      setPhoneContextsByKey(prev => {
        const currentList = prev[activeDraftKey] ?? [];
        return { ...prev, [activeDraftKey]: [...currentList, ...parsed.phoneContexts] };
      });
    }
    if (parsed.plainText) {
      setDraftsByKey(prev => {
        const current = prev[activeDraftKey] ?? "";
        const separator = current && !current.endsWith("\n") ? "\n\n" : "";
        return { ...prev, [activeDraftKey]: `${current}${separator}${parsed.plainText}` };
      });
    }
    requestAnimationFrame(() => composerTextareaRef.current?.focus());
  }), [activeDraftKey]);

  useEffect(() => {
    let active = true;
    if (typeof window !== "undefined" && new URLSearchParams(window.location.search).get("demo") === "1") {
      void loadDemoMode().then(m => {
        if (!active) return;
        setDemoMode(true);
        setAccountEmail(m.DEMO_ACCOUNT_EMAIL);
        setCheckingAuth(false);
      });
      return () => { active = false; };
    }
    void session.checkSession()
      .then(res => {
        if (!active) return;
        if (res.signedIn) setAccountEmail(res.email);
      })
      .catch(() => {})
      .finally(() => { if (active) setCheckingAuth(false); });
    return () => { active = false; };
  }, [session]);

  const refreshHosts = useCallback(async (options?: { manual?: boolean }) => {
    if (demoMode) {
      const m = await loadDemoMode();
      const displayHosts = normalizeDisplayHosts(m.DEMO_ACCOUNT_HOSTS.items);
      setHosts(displayHosts);
      setSelectedHostId(prev => pickPreferredHost(displayHosts, prev));
      setHostError(null);
      return;
    }
    if (hostRefreshInFlightRef.current) return;
    hostRefreshInFlightRef.current = true;
    try {
      const directory = await session.fetchHosts();
      lastHostRefreshAtRef.current = Date.now();
      const displayHosts = normalizeDisplayHosts(directory.items);
      const nextDeskHosts = Array.isArray(directory.deskHosts) ? directory.deskHosts : [];
      setDirectoryDeskOrigin(directory.deskOrigin ? resolveSafeDeskOrigin(directory.deskOrigin) : null);
      setHosts(prev => (hostsEquivalent(prev, displayHosts) ? prev : displayHosts));
      setDeskHosts(prev => (deskHostsEquivalent(prev, nextDeskHosts) ? prev : nextDeskHosts));
      const requested = requestedHostRef.current?.trim().toLowerCase();
      let matchedRequestedId: string | null = null;
      if (requested) {
        const hit = displayHosts.find(item => (
          item.deviceId.toLowerCase() === requested
          || item.name.trim().toLowerCase() === requested
          || (item.desk?.fleetNodeId ?? "").trim().toLowerCase() === requested
          || (item.desk?.deviceId ?? "").trim().toLowerCase() === requested
          || (item.desk?.hostname ?? "").trim().toLowerCase() === requested
          || (item.desk?.alias ?? "").trim().toLowerCase() === requested
        ));
        if (hit) {
          matchedRequestedId = hit.deviceId;
          requestedHostRef.current = null;
        }
      }
      setSelectedHostId(prev => matchedRequestedId ?? pickPreferredHost(displayHosts, prev));
      hostDirectoryFailuresRef.current = 0;
      const prevDirError = hostDirectoryErrorRef.current;
      if (prevDirError) {
        hostDirectoryErrorRef.current = null;
        setHostError(curr => (curr === prevDirError ? null : curr));
      }
    } catch (err) {
      hostDirectoryFailuresRef.current += 1;
      const transientWhileConnected = !options?.manual
        && connectionStateRef.current === "connected"
        && hostDirectoryFailuresRef.current < 3;
      if (transientWhileConnected) return;
      const message = formatHostDirectoryError(err);
      hostDirectoryErrorRef.current = message;
      setHostError(message);
    } finally {
      hostRefreshInFlightRef.current = false;
    }
  }, [session]);

  useEffect(() => {
    const timers = wakePollTimersRef.current;
    return () => {
      for (const timer of timers) clearTimeout(timer);
      timers.clear();
    };
  }, []);

  useEffect(() => {
    if (!accountEmail) {
      for (const timer of wakePollTimersRef.current) clearTimeout(timer);
      wakePollTimersRef.current.clear();
      setAccountSummary(null);
      setAccountDialogOpen(false);
      setSettingsDialogOpen(false);
      hostCacheRef.current.clear();
      setHosts([]);
      setDeskHosts([]);
      setDirectoryDeskOrigin(null);
      setWakeFeedback(null);
      setWakingHostKeys({});
      setSelectedHostId(null);
      setApi(null);
      setConnectionState("idle");
      return;
    }
    if (demoMode) {
      let active = true;
      void loadDemoMode().then(m => {
        if (!active) return;
        setAccountSummary(m.DEMO_ACCOUNT_SUMMARY);
        const displayHosts = normalizeDisplayHosts(m.DEMO_HOSTS);
        setHosts(displayHosts);
        setSelectedHostId(prev => pickPreferredHost(displayHosts, prev));
        setHostError(null);
      });
      return () => { active = false; };
    }
    let active = true;
    void session.fetchAccountSummary().then(sum => {
      if (active && sum) setAccountSummary(sum);
    });
    void registerPush();
    void refreshHosts();
    const timer = setInterval(() => {
      if (typeof document === "undefined" || !document.hidden) {
        void refreshHosts();
      }
    }, 15_000);
    const onForegroundRefresh = () => {
      if (Date.now() - lastHostRefreshAtRef.current >= 5_000) {
        void refreshHosts();
      }
    };
    const onVisibilityChange = () => {
      if (typeof document !== "undefined" && !document.hidden) {
        onForegroundRefresh();
      }
    };
    if (typeof document !== "undefined") {
      document.addEventListener("visibilitychange", onVisibilityChange);
    }
    const unsubForeground = subscribeNativeEvent("app:foreground", onForegroundRefresh);
    return () => {
      active = false;
      clearInterval(timer);
      unsubForeground();
      if (typeof document !== "undefined") {
        document.removeEventListener("visibilitychange", onVisibilityChange);
      }
    };
  }, [accountEmail, demoMode, refreshHosts, session]);

  const captureSidebarAnchor = useCallback((hostId: string, archived: boolean) => {
    const el = threadListRef.current;
    if (!el || el.scrollTop <= 0) return null;
    const containerRect = el.getBoundingClientRect();
    const sections = el.querySelectorAll<HTMLElement>(":scope > section[data-group-key]");
    const candidates: { key: string; prevIndex: number; offsetTop: number }[] = [];
    for (let idx = 0; idx < sections.length; idx++) {
      const section = sections[idx];
      const key = section.dataset.groupKey;
      if (!key) continue;
      const rect = section.getBoundingClientRect();
      if (rect.bottom > containerRect.top && rect.top < containerRect.bottom) {
        candidates.push({ key, prevIndex: idx, offsetTop: rect.top - containerRect.top });
        if (candidates.length >= 8) break;
      }
    }
    return { hostId, archived, scrollTop: el.scrollTop, candidates };
  }, []);

  const refreshDirectoryAndRequests = useCallback(async (
    client: LinkAPI,
    hostId: string,
    archived = showArchivedRef.current,
    bumpedThreadKeys?: Iterable<string>,
  ) => {
    const [listRes, reqRes] = await Promise.all([
      client.listThreads({ limit: 150, archived }),
      client.listPendingRequests().catch(() => []),
    ]);
    const list = dedupeThreads(Array.isArray(listRes?.data) ? listRes.data : []);
    const reqs = Array.isArray(reqRes) ? reqRes : [];
    const cached = ensureHostCache(hostId);
    const prevList = archived ? cached.archivedThreads : cached.recentThreads;
    const hasExplicitBump = Boolean(bumpedThreadKeys && [...bumpedThreadKeys].length > 0);
    const threadsChanged = !threadsEquivalent(prevList, list);
    const requestsChanged = !requestsEquivalent(cached.requests, reqs);
    if (!threadsChanged && !requestsChanged && !hasExplicitBump) return;

    const prevOrder = archived ? cached.archivedOrder : cached.recentOrder;
    const activeSelectedId = selectedHostIdRef.current === hostId ? selectedThreadRef.current : cached.selectedThreadId;
    const nextOrder = (threadsChanged || hasExplicitBump)
      ? reconcileThreadOrderState(prevOrder, list, {
          selectedThreadId: activeSelectedId,
          bumpedThreadKeys,
        })
      : prevOrder;

    if (threadsChanged || hasExplicitBump) {
      if (archived) {
        cached.archivedThreads = list;
        cached.archivedOrder = nextOrder;
      } else {
        cached.recentThreads = list;
        cached.recentOrder = nextOrder;
      }
    }
    if (requestsChanged) {
      cached.requests = reqs;
    }
    bumpCacheVersion();
    if (selectedHostIdRef.current !== hostId) return;
    if ((threadsChanged || hasExplicitBump) && showArchivedRef.current === archived) {
      pendingSidebarAnchorRef.current = captureSidebarAnchor(hostId, archived);
      setThreads(list);
      setOrderState(nextOrder);
    }
    if (requestsChanged) setRequests(reqs);
  }, [ensureHostCache, bumpCacheVersion, captureSidebarAnchor]);

  const refreshActiveTail = useCallback(async (client: LinkAPI, hostId: string, threadId: string) => {
    const current = snapshotRef.current;
    const afterTurnId = current?.id === threadId ? current.turns.at(-1)?.id : undefined;
    const ifRevision = current?.id === threadId ? current.revision : undefined;
    const harnessId = current?.id === threadId ? current.harnessId : undefined;
    const res = await client.readThread(threadId, {
      slim: true,
      tailTurns: 15,
      harnessId,
      ...(afterTurnId ? { afterTurnId, ifRevision } : {}),
    });
    if (res.unchanged) return;
    const cached = ensureHostCache(hostId);
    const computeMerged = (prev: ThreadSnapshot | null): ThreadSnapshot => {
      if (!prev || prev.id !== threadId || !afterTurnId) return res;
      const incomingIds = new Set(res.turns.map(t => t.id));
      const preserved = prev.turns.filter(t => !incomingIds.has(t.id));
      return {
        ...res,
        turns: [...preserved, ...res.turns],
        hasOlderTurns: prev.hasOlderTurns || res.hasOlderTurns,
        oldestTurnId: preserved[0]?.id ?? res.oldestTurnId,
      };
    };
    const merged = computeMerged(getCachedSnapshot(cached.snapshots, threadId) ?? (current?.id === threadId ? current : null));
    setCachedSnapshot(cached.snapshots, threadId, merged, undefined, cached.selectedThreadId);
    if (cached.selectedThreadId === threadId) cached.threadSnapshot = merged;
    bumpCacheVersion();
    if (selectedHostIdRef.current === hostId && selectedThreadRef.current === threadId) {
      setThreadSnapshot(merged);
    }
  }, [ensureHostCache, bumpCacheVersion]);

  const fetchModelsForHarness = useCallback(async (client: LinkAPI, hostId: string, harnessId: string, force = false) => {
    const key = `${hostId}\0${harnessId}`;
    if (modelFetchInFlightRef.current.has(key)) return;
    if (!force && modelFetchAttemptedRef.current.has(key)) return;
    modelFetchAttemptedRef.current.add(key);
    modelFetchInFlightRef.current.add(key);
    if (selectedHostIdRef.current === hostId) {
      setModelsLoadingByHarness(prev => ({ ...prev, [harnessId]: true }));
    }
    try {
      const raw = await client.listModels(harnessId);
      const normalized = normalizeModels(raw);
      const cached = ensureHostCache(hostId);
      cached.modelsByHarness = { ...cached.modelsByHarness, [harnessId]: normalized };
      if (selectedHostIdRef.current === hostId) {
        setModelsByHarness(prev => ({ ...prev, [harnessId]: normalized }));
      }
    } catch {
      // Fail-open when a Harness does not report models yet.
    } finally {
      modelFetchInFlightRef.current.delete(key);
      if (selectedHostIdRef.current === hostId) {
        setModelsLoadingByHarness(prev => ({ ...prev, [harnessId]: false }));
      }
    }
  }, [ensureHostCache]);

  // Hydrate displayed state from per-host memory cache ONLY when switching host
  useEffect(() => {
    frozenHoverLayoutRef.current = null;
    setSidebarHovered(false);
    desktopRequestIdRef.current++;
    setDesktopDialogOpen(false);
    setDesktopLoading(false);
    setDesktopConfiguring(false);
    setDesktopError(null);
    setDesktopNotice(null);
    setDesktopInfo(null);
    if (!accountEmail || !selectedHostId) {
      setBootstrap(null);
      setThreads([]);
      setOrderState(createThreadOrderState());
      setModelsByHarness({});
      setModelsLoadingByHarness({});
      setRequests([]);
      setSelectedThreadId(null);
      setThreadSnapshot(null);
      setHostError(null);
      return;
    }
    const cached = ensureHostCache(selectedHostId);
    setBootstrap(cached.bootstrap);
    setThreads(showArchivedRef.current ? cached.archivedThreads : cached.recentThreads);
    setOrderState(showArchivedRef.current ? cached.archivedOrder : cached.recentOrder);
    setModelsByHarness(cached.modelsByHarness);
    setModelsLoadingByHarness({});
    setRequests(cached.requests);
    setSelectedThreadId(cached.selectedThreadId);
    setThreadSnapshot(cached.threadSnapshot);
    setNewThreadCwd("");
    setHostError(null);
  }, [accountEmail, selectedHostId, ensureHostCache]);

  const activeHost = hosts.find(h => h.deviceId === selectedHostId) ?? null;
  const activeHostOnline = activeHost?.online ?? false;
  const activeHostName = activeHost?.name ?? "";
  const desktopBridgeSupported = Boolean(bootstrap?.capabilities?.includes("desktopBridge"));
  const desktopAutoConfigureSupported = Boolean(bootstrap?.capabilities?.includes("desktopAutoConfigure"));

  const loadDesktopInfo = useCallback(async () => {
    const client = apiRef.current;
    const hostId = selectedHostIdRef.current;
    const supported = Boolean(bootstrapRef.current?.capabilities?.includes("desktopBridge"));
    if (!client || !hostId || connectionStateRef.current !== "connected" || !supported) {
      setDesktopLoading(false);
      setDesktopError(null);
      setDesktopInfo(null);
      return;
    }
    const reqId = ++desktopRequestIdRef.current;
    setDesktopLoading(true);
    setDesktopError(null);
    try {
      const result = await client.readDesktopInfo({ includeSecret: true });
      if (desktopRequestIdRef.current !== reqId || selectedHostIdRef.current !== hostId) return;
      setDesktopInfo(result);
    } catch (error) {
      if (desktopRequestIdRef.current !== reqId || selectedHostIdRef.current !== hostId) return;
      setDesktopError(formatLinkError(error, "读取远程桌面信息失败"));
    } finally {
      if (desktopRequestIdRef.current === reqId) setDesktopLoading(false);
    }
  }, []);

  const handleAutoConfigureDesktop = useCallback(async (options: { installIfMissing?: boolean; rotatePassword?: boolean } = {}) => {
    const client = apiRef.current;
    const hostId = selectedHostIdRef.current;
    const supported = Boolean(bootstrapRef.current?.capabilities?.includes("desktopAutoConfigure"));
    if (!client || !hostId || connectionStateRef.current !== "connected" || !supported) {
      return;
    }
    const reqId = ++desktopRequestIdRef.current;
    setDesktopConfiguring(true);
    setDesktopError(null);
    setDesktopNotice(null);
    try {
      const result = await client.configureDesktop({
        installIfMissing: options.installIfMissing !== false,
        ...(options.rotatePassword !== undefined ? { rotatePassword: options.rotatePassword } : {}),
      });
      if (desktopRequestIdRef.current !== reqId || selectedHostIdRef.current !== hostId) return;
      if (result.info) {
        setDesktopInfo(result.info);
      } else {
        const refreshed = await client.readDesktopInfo({ includeSecret: true });
        if (desktopRequestIdRef.current !== reqId || selectedHostIdRef.current !== hostId) return;
        setDesktopInfo(refreshed);
      }
      setDesktopNotice(
        result.alreadyConfigured
          ? "当前设备的 RustDesk 已是最新自建配置，无需重复写入。"
          : result.installed
            ? "已完成 RustDesk 自动安装与自建服务器同步。"
            : result.configApplied
              ? "已完成 RustDesk 自建服务器配置同步。"
              : (result.warnings?.[0] || "已保存配置，请检查设备端 RustDesk 安装状态。"),
      );
    } catch (error) {
      if (desktopRequestIdRef.current !== reqId || selectedHostIdRef.current !== hostId) return;
      setDesktopError(formatLinkError(error, "全自动配置 RustDesk 失败"));
    } finally {
      if (desktopRequestIdRef.current === reqId) setDesktopConfiguring(false);
    }
  }, []);

  const handleOpenDesktopDialog = useCallback(() => {
    setDesktopNotice(null);
    setDesktopDialogOpen(true);
    void loadDesktopInfo();
  }, [loadDesktopInfo]);

  const handleCloseDesktopDialog = useCallback(() => {
    desktopRequestIdRef.current++;
    setDesktopDialogOpen(false);
    setDesktopLoading(false);
    setDesktopConfiguring(false);
    setDesktopError(null);
    setDesktopNotice(null);
  }, []);

  const handleWakeHost = useCallback(async (hostKey: string, displayLabel: string) => {
    const cleanKey = hostKey.trim();
    if (!cleanKey || wakingHostKeys[cleanKey]) return;
    setWakingHostKeys(prev => ({ ...prev, [cleanKey]: true }));
    setWakeFeedback({ hostKey: cleanKey, message: `正在向 ${displayLabel} 发送开机唤醒指令…` });
    try {
      await session.wakeHost(cleanKey);
      setWakeFeedback({ hostKey: cleanKey, message: `已向 ${displayLabel} 发送 WoL 魔术包，等待设备上线…` });
      for (const delayMs of [2500, 6000, 11000, 18000, 26000]) {
        const timer = setTimeout(() => {
          wakePollTimersRef.current.delete(timer);
          void refreshHosts({ manual: true });
        }, delayMs);
        wakePollTimersRef.current.add(timer);
      }
    } catch (err) {
      let msg = `唤醒 ${displayLabel} 失败`;
      if (err instanceof SessionError) {
        if (err.code === "desk_wol_not_configured") msg = `${displayLabel} 未配置网络唤醒目标`;
        else if (err.code === "desk_host_not_found") msg = `未在云端目录找到 ${displayLabel}`;
        else if (err.code === "desk_wake_forbidden" || err.code === "desk_service_not_entitled") msg = "当前账号无权唤醒该主机";
        else msg = `${displayLabel} 唤醒中继暂不可达（${err.code}）`;
      }
      setWakeFeedback({ hostKey: cleanKey, message: msg, isError: true });
    } finally {
      setWakingHostKeys(prev => {
        const next = { ...prev };
        delete next[cleanKey];
        return next;
      });
    }
  }, [refreshHosts, session, wakingHostKeys]);

  const handleOpenDeskLaunch = useCallback((syncOnly = false) => {
    const info = desktopInfoRef.current;
    const host = activeHostRef.current;
    const label = activeHostLabelRef.current;
    const url = buildDeskLaunchUrl({
      deskUrl: deskOriginRef.current,
      linkHostId: info?.linkHostId || host?.deviceId || selectedHostIdRef.current || undefined,
      alias: label || info?.hostname || host?.desk?.alias || host?.name || undefined,
      hostname: info?.hostname || host?.desk?.hostname || host?.name || undefined,
      platform: info?.platform || host?.platform || undefined,
      crossdeskDeviceId: info?.crossdesk?.deviceId || (host?.desk?.protocol === "crossdesk" ? host.desk.deviceId : undefined),
      rustdeskDeviceId: info?.deviceId || host?.desk?.rustdeskId || (host?.desk?.protocol === "rustdesk" ? host.desk.deviceId : undefined),
      syncOnly,
    });
    const popup = window.open(url, "_blank");
    if (!popup) {
      window.location.assign(url);
    }
  }, []);

  useEffect(() => {
    if (connectionState !== "connected" || !desktopBridgeSupported || demoMode || !api || !selectedHostId) {
      return;
    }
    const hostId = selectedHostId;
    let cancelled = false;
    void api.readDesktopInfo({ includeSecret: true }).then(info => {
      if (!cancelled && selectedHostIdRef.current === hostId) {
        setDesktopInfo(info);
      }
    }).catch(() => {
      /* Silent desktop prefetch always fails open without disturbing active workspace work. */
    });
    return () => {
      cancelled = true;
    };
  }, [connectionState, desktopBridgeSupported, demoMode, api, selectedHostId]);

  useEffect(() => {
    if (typeof window === "undefined") return;
    const onMessage = (event: MessageEvent) => {
      const expectedOrigin = deskOriginRef.current;
      if (!isTrustedOriginWithFallback(event, expectedOrigin)) return;
      const data = event.data as { type?: unknown } | null;
      if (!data || typeof data !== "object" || data.type !== "opl-desk:ready") return;
      const targetWindow = event.source as WindowProxy | null;
      if (!targetWindow || typeof targetWindow.postMessage !== "function") return;
      const info = desktopInfoRef.current;
      const host = activeHostRef.current;
      const label = activeHostLabelRef.current;
      targetWindow.postMessage(
        {
          type: "opl-link:desktop-sync",
          hostId: info?.linkHostId || host?.deviceId || "",
          alias: label || info?.hostname || host?.name || "",
          hostname: info?.hostname || host?.name || "",
          platform: info?.platform || host?.platform || "",
          crossdeskDeviceId: info?.crossdesk?.deviceId || "",
          crossdeskPassword: info?.crossdesk?.password || "",
          rustdeskDeviceId: info?.deviceId || "",
          rustdeskPassword: info?.password || "",
        },
        expectedOrigin,
      );
    };
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, []);

  // Connect selected online host over direct browser WSS + Noise IK without wiping cached UI
  useEffect(() => {
    setApi(null);
    if (!accountEmail || !selectedHostId) {
      setConnectionState("idle");
      return;
    }
    if (!activeHostOnline) {
      setConnectionState("offline");
      setHostError(`${activeHostName || "目标设备"}当前离线`);
      return;
    }

    const hostId = selectedHostId;
    let cancelled = false;
    const abort = new AbortController();
    let tailTimer: ReturnType<typeof setTimeout> | undefined;
    let dirTimer: ReturnType<typeof setTimeout> | undefined;

    const scheduleTailRefresh = (client: LinkAPI, threadId: string) => {
      if (tailTimer) return;
      tailTimer = setTimeout(() => {
        tailTimer = undefined;
        if (!cancelled && selectedThreadRef.current === threadId) {
          void refreshActiveTail(client, hostId, threadId).catch(() => {});
        }
      }, 320);
    };

    const scheduleDirRefresh = (client: LinkAPI) => {
      if (dirTimer) return;
      dirTimer = setTimeout(() => {
        dirTimer = undefined;
        if (!cancelled) void refreshDirectoryAndRequests(client, hostId, showArchivedRef.current).catch(() => {});
      }, 1200);
    };

    setConnectionState("connecting");
    setHostError(null);
    void (async () => {
      try {
        const demoMod = demoMode ? await loadDemoMode() : null;
        const hostEntry = hosts.find(h => h.deviceId === hostId) ?? demoMod?.DEMO_HOSTS[0];
        const client = demoMod && hostEntry ? demoMod.createDemoLinkAPI(hostEntry) : await session.connectHost(hostId);
        if (cancelled) return;
        setApi(client);
        const boot = await client.bootstrap();
        if (cancelled) return;
        const verifiedName = session.getVerifiedHostName(hostId) ?? (typeof boot.host?.name === "string" ? boot.host.name.trim() : "");
        const verifiedPlatform = typeof boot.host?.platform === "string" ? boot.host.platform.trim() : "";
        if (verifiedName || verifiedPlatform) {
          setHosts(prev => prev.map(h => (
            h.deviceId === hostId
              ? { ...h, name: verifiedName || h.name, platform: verifiedPlatform || h.platform }
              : h
          )));
        }
        const cached = ensureHostCache(hostId);
        cached.bootstrap = boot;
        bumpCacheVersion();
        setBootstrap(boot);
        const resolvedDefault = boot.harnesses.some(
          h => h.id === preferredHarnessRef.current && h.online && h.mode === "readwrite",
        )
          ? preferredHarnessRef.current
          : defaultWritableHarness(boot.harnesses);
        setPreferredHarnessId(resolvedDefault);
        setNewHarnessId(resolvedDefault);
        await refreshDirectoryAndRequests(client, hostId, showArchivedRef.current);
        if (cancelled) return;
        setConnectionState("connected");
        const supportsStreamingDrafts = Array.isArray(boot.capabilities) && boot.capabilities.includes("streamingDrafts");

        for (const h of boot.harnesses) {
          if (supportsHarnessModels(h)) {
            void fetchModelsForHarness(client, hostId, h.id, true);
          }
        }

        void client.openEvents(
          (event: OwnerEvent) => {
            if (cancelled) return;
            setHostError(null);
            if (event.method === "host/ready") {
              const nextHarnesses = (event.params as Fields).harnesses;
              if (Array.isArray(nextHarnesses)) {
                setBootstrap(prev => {
                  const next = prev ? { ...prev, harnesses: nextHarnesses as HarnessDescriptor[] } : prev;
                  ensureHostCache(hostId).bootstrap = next;
                  return next;
                });
              }
              scheduleDirRefresh(client);
              if (selectedThreadRef.current) scheduleTailRefresh(client, selectedThreadRef.current);
              return;
            }
            if (event.method === "harnesses/changed" && Array.isArray((event.params as Fields).harnesses)) {
              setBootstrap(prev => {
                const next = prev ? { ...prev, harnesses: (event.params as Fields).harnesses as HarnessDescriptor[] } : prev;
                ensureHostCache(hostId).bootstrap = next;
                return next;
              });
              scheduleDirRefresh(client);
              return;
            }
            if (event.method === "codex/server-request" || event.method === "codex/server-requests-cleared") {
              scheduleDirRefresh(client);
            }
            const evThreadId = typeof event.params.threadId === "string" ? event.params.threadId : "";
            if (event.method === "agent/draft") {
              if (!evThreadId) return;
              const entry = ensureHostCache(hostId);
              const existingSnap = getCachedSnapshot(entry.snapshots, evThreadId) ?? (snapshotRef.current?.id === evThreadId ? snapshotRef.current : null);
              if (existingSnap) {
                const p = event.params as Fields;
                const nextSnap = applyStreamingDraftToSnapshot(existingSnap, {
                  turnId: typeof p.turnId === "string" ? p.turnId : undefined,
                  itemId: typeof p.itemId === "string" ? p.itemId : undefined,
                  text: typeof p.text === "string" ? p.text : undefined,
                  reasoning: typeof p.reasoning === "string" ? p.reasoning : undefined,
                  clear: p.clear === true,
                });
                if (nextSnap !== existingSnap) {
                  setCachedSnapshot(entry.snapshots, evThreadId, nextSnap, undefined, entry.selectedThreadId);
                  if (entry.selectedThreadId === evThreadId) entry.threadSnapshot = nextSnap;
                  bumpCacheVersion();
                  if (selectedHostIdRef.current === hostId && selectedThreadRef.current === evThreadId) {
                    setThreadSnapshot(nextSnap);
                  }
                }
              }
              return;
            }
            const isRawDelta = event.method === "item/agentMessage/delta" || event.method === "item/reasoning/textDelta";
            if (evThreadId && evThreadId === selectedThreadRef.current && !(supportsStreamingDrafts && isRawDelta)) {
              scheduleTailRefresh(client, evThreadId);
            }
            if (["turn/completed", "turn/started", "turn/stalled", "thread/started", "thread/name/updated", "thread/archived", "thread/unarchived"].includes(event.method)) {
              scheduleDirRefresh(client);
            }
          },
          err => {
            if (cancelled) return;
            const sessionStatus = err instanceof Error && err.name === "SessionError"
              ? (err as Error & { status?: unknown }).status
              : undefined;
            if (sessionStatus === 401 || sessionStatus === 403) {
              void session.logout().catch(() => {});
              setAccountEmail(null);
              setHostError("登录状态已过期，请重新登录");
              return;
            }
            setHostError(formatLinkError(err, "实时连接暂时中断（正在重连，已保留缓存内容）"));
          },
          abort.signal,
          {
            partial: supportsStreamingDrafts,
            onStateChange: state => {
              if (!cancelled) {
                setConnectionState(state);
                if (state === "connected") setHostError(null);
              }
            },
          },
        );
      } catch (err) {
        if (!cancelled) {
          setConnectionState("offline");
          setHostError(formatLinkError(err, "连接设备失败"));
        }
      }
    })();

    return () => {
      cancelled = true;
      abort.abort();
      if (tailTimer) clearTimeout(tailTimer);
      if (dirTimer) clearTimeout(dirTimer);
    };
  }, [accountEmail, demoMode, selectedHostId, activeHostOnline, activeHostName, session, ensureHostCache, bumpCacheVersion, refreshActiveTail, refreshDirectoryAndRequests, reconnectNonce]);

  const harnesses = bootstrap?.harnesses ?? [];
  const scopeThreads = useMemo(
    () => dedupeThreads(threads.filter(t => Boolean(t.archived) === showArchived)),
    [threads, showArchived],
  );
  const harnessFilterEntries = useMemo(
    () => harnessFilterOptions(harnesses, scopeThreads, harnessFilter),
    [harnesses, scopeThreads, harnessFilter],
  );

  useEffect(() => {
    if (harnessFilter === "all" || !bootstrap) return;
    if (!harnessFilterEntries.some(entry => entry.id === harnessFilter)) {
      setHarnessFilter("all");
    }
  }, [harnessFilter, bootstrap, harnessFilterEntries]);

  useEffect(() => {
    if (!accountEmail) {
      setTransportStats(null);
      return;
    }
    let active = true;
    const refresh = () => {
      if (!active) return;
      if (demoMode) {
        setTransportStats(api ? api.transportStats() : null);
        return;
      }
      const next = session.transportStats(selectedHostId ?? undefined);
      const nextDisplay = next.state === "idle" ? null : next;
      setTransportStats(prev => {
        if (prev === nextDisplay) return prev;
        if (!prev || !nextDisplay) return nextDisplay;
        if (
          prev.state === nextDisplay.state
          && prev.mode === nextDisplay.mode
          && prev.sessionRelayBytes === nextDisplay.sessionRelayBytes
        ) {
          return prev;
        }
        return nextDisplay;
      });
      const current = next.sessionRelayBytes;
      const prev = lastSessionRelayBytesRef.current;
      if (current < prev) {
        lastSessionRelayBytesRef.current = current;
        if (current > 0) {
          setCumulativeRelayBytes(total => writeCumulativeRelayBytes(total + current));
        }
      } else if (current > prev) {
        const delta = current - prev;
        lastSessionRelayBytesRef.current = current;
        setCumulativeRelayBytes(total => writeCumulativeRelayBytes(total + delta));
      }
    };
    refresh();
    const unsubscribe = session.subscribeTransportStats(refresh);
    return () => {
      active = false;
      unsubscribe();
    };
  }, [accountEmail, demoMode, session, selectedHostId, api]);

  const activeHarness: HarnessDescriptor | null = useMemo(() => {
    if (threadSnapshot) {
      return harnesses.find(h => h.id === threadSnapshot.harnessId) ?? {
        id: threadSnapshot.harnessId,
        kind: threadSnapshot.harnessKind,
        name: threadSnapshot.harnessName,
        mode: threadSnapshot.readOnly ? "readonly" : "readwrite",
        online: true,
        capabilities: !threadSnapshot.readOnly && (threadSnapshot.harnessKind === "codex" || threadSnapshot.harnessId === "antigravity-cli")
          ? ["readCodexModels"]
          : [],
      };
    }
    return harnesses.find(h => h.id === newHarnessId)
      ?? harnesses.find(h => h.online && h.mode === "readwrite")
      ?? null;
  }, [harnesses, newHarnessId, threadSnapshot]);

  const canPickModels = supportsHarnessModels(activeHarness);
  const activeHarnessKey = activeHarness?.id ?? "__default__";
  const activeModels = useMemo(
    () => (activeHarness ? (modelsByHarness[activeHarness.id] ?? []) : []),
    [activeHarness, modelsByHarness],
  );
  const activeModelsLoading = Boolean(activeHarness && modelsLoadingByHarness[activeHarness.id]);
  const activeModelSelection = modelSelectionByHarness[activeHarnessKey];
  const selectedModel = activeModelSelection?.model ?? "";
  const selectedEffort = activeModelSelection?.effort ?? "";

  useEffect(() => {
    if (!api || !selectedHostId || !activeHarness || !canPickModels) return;
    const cached = ensureHostCache(selectedHostId);
    if (!Object.hasOwn(cached.modelsByHarness, activeHarness.id)) {
      void fetchModelsForHarness(api, selectedHostId, activeHarness.id);
    }
  }, [api, selectedHostId, activeHarness, canPickModels, ensureHostCache, fetchModelsForHarness]);

  const handleSelectModel = useCallback((nextModel: string) => {
    const nextEfforts = resolveEffortChoices(activeModels, nextModel).efforts;
    setModelSelectionByHarness(prev => {
      const currentEffort = prev[activeHarnessKey]?.effort ?? "";
      const nextEffort = currentEffort && nextEfforts.some(e => e.value === currentEffort) ? currentEffort : "";
      return { ...prev, [activeHarnessKey]: { model: nextModel, effort: nextEffort } };
    });
  }, [activeHarnessKey, activeModels]);

  const handleSelectEffort = useCallback((nextEffort: string) => {
    setModelSelectionByHarness(prev => ({
      ...prev,
      [activeHarnessKey]: { model: prev[activeHarnessKey]?.model ?? "", effort: nextEffort },
    }));
  }, [activeHarnessKey]);

  const handleSelectComposerHarness = useCallback((id: string) => {
    setPreferredHarnessId(id);
    setNewHarnessId(id);
    const chosen = harnesses.find(h => h.id === id);
    if (supportsHarnessModels(chosen) && apiRef.current && selectedHostIdRef.current) {
      void fetchModelsForHarness(apiRef.current, selectedHostIdRef.current, id, true);
    }
  }, [harnesses, fetchModelsForHarness]);

  const openThread = useCallback(async (summary: ThreadSummary) => {
    const prevId = selectedThreadRef.current;
    const prevSnap = snapshotRef.current;
    if (prevId && prevId !== summary.id) {
      releaseIdleCodexThread(prevId, prevSnap?.id === prevId ? prevSnap.harnessId : undefined);
    }
    setLockedConflict(null);
    const hostId = selectedHostIdRef.current;
    const cached = hostId ? ensureHostCache(hostId) : undefined;
    const cachedSnap = cached ? (getCachedSnapshot(cached.snapshots, summary.id) ?? null) : null;
    if (cached) {
      cached.selectedThreadId = summary.id;
      cached.threadSnapshot = cachedSnap;
      cached.recentOrder = markThreadOrderRead(cached.recentOrder, summary.id);
      cached.archivedOrder = markThreadOrderRead(cached.archivedOrder, summary.id);
    }
    setOrderState(prev => markThreadOrderRead(prev, summary.id));
    setSelectedThreadId(summary.id);
    setThreadSnapshot(cachedSnap);
    setSidebarOpen(false);

    const client = apiRef.current;
    if (!client) return;
    setLoadingThread(true);
    setHostError(null);
    try {
      const snap = await client.readThread(summary.id, { slim: true, tailTurns: 15, harnessId: summary.harnessId });
      if (snap.unchanged) return;
      if (cached) {
        setCachedSnapshot(cached.snapshots, summary.id, snap, undefined, cached.selectedThreadId);
        if (cached.selectedThreadId === summary.id) cached.threadSnapshot = snap;
        bumpCacheVersion();
      }
      if (selectedHostIdRef.current === hostId && selectedThreadRef.current === summary.id) {
        setThreadSnapshot(snap);
      }
    } catch (err) {
      setHostError(formatLinkError(err, "读取对话失败"));
    } finally {
      setLoadingThread(false);
    }
  }, [ensureHostCache, bumpCacheVersion, releaseIdleCodexThread]);

  const loadOlder = async () => {
    const client = apiRef.current;
    const current = snapshotRef.current;
    const hostId = selectedHostIdRef.current;
    if (!client || !current || !current.oldestTurnId || loadingOlder) return;
    setLoadingOlder(true);
    try {
      const older = await client.readThread(current.id, {
        slim: true,
        tailTurns: 15,
        beforeTurnId: current.oldestTurnId,
        harnessId: current.harnessId,
      });
      if (!older.unchanged && snapshotRef.current?.id === current.id) {
        const scroller = messagesScrollRef.current;
        if (scroller) {
          pendingScrollAnchorRef.current = {
            scrollTop: scroller.scrollTop,
            scrollHeight: scroller.scrollHeight,
          };
        }
        const merged = prependOlderTurns(current, older);
        if (hostId) {
          const cached = ensureHostCache(hostId);
          setCachedSnapshot(cached.snapshots, current.id, merged, undefined, cached.selectedThreadId);
          if (cached.selectedThreadId === current.id) cached.threadSnapshot = merged;
          bumpCacheVersion();
        }
        setThreadSnapshot(merged);
      }
    } catch (err) {
      setHostError(formatLinkError(err, "加载更早消息失败"));
    } finally {
      setLoadingOlder(false);
    }
  };

  const expandItem = useCallback(async (turnId: string, itemId: string) => {
    const client = apiRef.current;
    const current = snapshotRef.current;
    const hostId = selectedHostIdRef.current;
    if (!client || !current) return;
    setExpandingItemId(itemId);
    try {
      const res = await client.readThreadItem(current.id, itemId, turnId, current.harnessId);
      setThreadSnapshot(prev => {
        if (!prev || prev.id !== current.id) return prev;
        const next: ThreadSnapshot = {
          ...prev,
          turns: prev.turns.map(t => (t.id !== turnId ? t : {
            ...t,
            items: t.items.map(it => (it.id === itemId ? { ...res.item, truncated: res.truncated, fullBytes: res.fullBytes } : it)),
          })),
        };
        if (hostId) {
          const cached = ensureHostCache(hostId);
          setCachedSnapshot(cached.snapshots, current.id, next, undefined, cached.selectedThreadId);
          if (cached.selectedThreadId === current.id) cached.threadSnapshot = next;
        }
        return next;
      });
    } catch (err) {
      setHostError(formatLinkError(err, "展开完整内容失败"));
    } finally {
      setExpandingItemId(null);
    }
  }, [ensureHostCache]);

  const handleToggleArchived = async () => {
    const nextArchived = !showArchived;
    frozenHoverLayoutRef.current = null;
    setSidebarHovered(false);
    setShowArchived(nextArchived);
    if (nextArchived) setOnlyRunning(false);
    const hostId = selectedHostIdRef.current;
    const client = apiRef.current;
    if (hostId) {
      const cached = ensureHostCache(hostId);
      setThreads(nextArchived ? cached.archivedThreads : cached.recentThreads);
      setOrderState(nextArchived ? cached.archivedOrder : cached.recentOrder);
    }
    if (client && hostId) {
      await refreshDirectoryAndRequests(client, hostId, nextArchived).catch(err => {
        setHostError(formatLinkError(err, "切换列表失败"));
      });
    }
  };

  const handleArchiveThread = (item: ThreadSummary) => {
    if (!api || !selectedHostId || archivingThreadId) return;
    setPendingConfirmation({ kind: "archive", api, hostId: selectedHostId, item });
  };

  const archiveThread = async (client: LinkAPI, hostId: string, item: ThreadSummary) => {
    const nextArchived = !item.archived;
    setArchivingThreadId(item.id);
    setHostError(null);
    try {
      await client.setArchived(item.id, nextArchived, item.harnessId);
      const cached = ensureHostCache(hostId);
      cached.snapshots.delete(item.id);
      if (selectedThreadRef.current === item.id) {
        cached.selectedThreadId = null;
        cached.threadSnapshot = null;
        setSelectedThreadId(null);
        setThreadSnapshot(null);
      }
      await refreshDirectoryAndRequests(client, hostId, showArchivedRef.current);
    } catch (err) {
      setHostError(formatLinkError(err, "更新归档状态失败"));
    } finally {
      setArchivingThreadId(null);
    }
  };

  const handleResetCumulativeRelay = () => {
    setPendingConfirmation({ kind: "reset-relay-usage" });
  };

  const confirmPendingAction = () => {
    const action = pendingConfirmation;
    setPendingConfirmation(null);
    if (action?.kind === "archive") {
      void archiveThread(action.api, action.hostId, action.item);
    } else if (action?.kind === "reset-relay-usage") {
      setCumulativeRelayBytes(writeCumulativeRelayBytes(0));
    }
  };

  // Decoupled: changing directory filter never silently mutates the Composer's default Agent
  const handleSelectFilter = (nextId: string) => {
    frozenHoverLayoutRef.current = null;
    setSidebarHovered(false);
    setHarnessFilter(nextId);
    hidePopoverSafe(agentFilterPopRef.current);
  };

  const handleOpenCockpit = useCallback(() => {
    const prevSnap = snapshotRef.current;
    if (selectedThreadRef.current) {
      releaseIdleCodexThread(selectedThreadRef.current, prevSnap?.harnessId);
    }
    setLockedConflict(null);
    if (selectedHostId) {
      const cached = ensureHostCache(selectedHostId);
      cached.selectedThreadId = null;
      cached.threadSnapshot = null;
      if (showArchivedRef.current) {
        setShowArchived(false);
        setThreads(cached.recentThreads);
        setOrderState(cached.recentOrder);
      }
      bumpCacheVersion();
    } else if (showArchivedRef.current) {
      setShowArchived(false);
    }
    setSelectedThreadId(null);
    setThreadSnapshot(null);
    setNewThreadCwd("");
    setInspectorOpen(false);
    setSidebarOpen(false);
    setNewHarnessId(resolveContextualNewHarness("all", harnesses, preferredHarnessRef.current));
    requestAnimationFrame(() => {
      messagesScrollRef.current?.scrollTo({ top: 0, behavior: "smooth" });
    });
  }, [selectedHostId, harnesses, ensureHostCache, bumpCacheVersion, releaseIdleCodexThread]);

  const handleStartNewChat = useCallback((projectPath?: string) => {
    const prevSnap = snapshotRef.current;
    if (selectedThreadRef.current) {
      releaseIdleCodexThread(selectedThreadRef.current, prevSnap?.harnessId);
    }
    setLockedConflict(null);
    if (selectedHostId) {
      const cached = ensureHostCache(selectedHostId);
      cached.selectedThreadId = null;
      cached.threadSnapshot = null;
      if (showArchivedRef.current) {
        setShowArchived(false);
        setThreads(cached.recentThreads);
        setOrderState(cached.recentOrder);
      }
      bumpCacheVersion();
    } else if (showArchivedRef.current) {
      setShowArchived(false);
    }
    setSelectedThreadId(null);
    setThreadSnapshot(null);
    setNewThreadCwd(projectPath ?? "");
    setInspectorOpen(false);
    setSidebarOpen(false);
    setNewHarnessId(resolveContextualNewHarness(harnessFilter, harnesses, preferredHarnessRef.current));
    requestAnimationFrame(() => {
      composerTextareaRef.current?.focus();
    });
  }, [selectedHostId, harnessFilter, harnesses, ensureHostCache, bumpCacheVersion, releaseIdleCodexThread]);

  const handleDraftChange = useCallback((value: string) => {
    setDraftsByKey(prev => ({ ...prev, [activeDraftKey]: value }));
  }, [activeDraftKey]);

  const handleAddAttachments = (files: FileList) => {
    const incoming = Array.from(files);
    if (incoming.length === 0) return;
    const oversized = incoming.find(file => file.size < 1 || file.size > MAX_ATTACHMENT_BYTES);
    if (oversized) {
      setHostError(`附件「${oversized.name}」大小超出限制（需在 1 B 至 10 MB 之间）`);
      return;
    }
    setAttachmentsByKey(prev => {
      const currentList = prev[activeDraftKey] ?? [];
      const merged = [...currentList, ...incoming];
      if (merged.length > MAX_ATTACHMENT_COUNT) {
        setHostError(`单次最多附加 ${MAX_ATTACHMENT_COUNT} 个文件`);
        return { ...prev, [activeDraftKey]: merged.slice(0, MAX_ATTACHMENT_COUNT) };
      }
      setHostError(null);
      return { ...prev, [activeDraftKey]: merged };
    });
  };

  const handleRemoveAttachment = (index: number) => {
    setAttachmentsByKey(prev => {
      const currentList = prev[activeDraftKey] ?? [];
      return { ...prev, [activeDraftKey]: currentList.filter((_, idx) => idx !== index) };
    });
  };

  const handleRemovePhoneContext = (index: number) => {
    setPhoneContextsByKey(prev => {
      const currentList = prev[activeDraftKey] ?? [];
      return { ...prev, [activeDraftKey]: currentList.filter((_, idx) => idx !== index) };
    });
  };

  const handleConfirmRename = async (nextName: string) => {
    const client = apiRef.current;
    const hostId = selectedHostIdRef.current;
    const item = renamingThread;
    if (!client || !hostId || !item) return;
    setRenamingBusy(true);
    setRenameError(null);
    try {
      await client.renameThread(item.id, nextName, item.harnessId);
      const cached = ensureHostCache(hostId);
      const patchList = (list: ThreadSummary[]) => list.map(entry => (entry.id === item.id ? { ...entry, name: nextName } : entry));
      cached.recentThreads = patchList(cached.recentThreads);
      cached.archivedThreads = patchList(cached.archivedThreads);
      setThreads(prev => patchList(prev));
      const snap = getCachedSnapshot(cached.snapshots, item.id);
      if (snap) {
        const updatedSnap = { ...snap, name: nextName };
        setCachedSnapshot(cached.snapshots, item.id, updatedSnap, undefined, cached.selectedThreadId);
        if (cached.selectedThreadId === item.id) {
          cached.threadSnapshot = updatedSnap;
          setThreadSnapshot(updatedSnap);
        }
      }
      setRenamingThread(null);
      void refreshDirectoryAndRequests(client, hostId, showArchivedRef.current).catch(() => {});
    } catch (err) {
      setRenameError(formatLinkError(err, "重命名失败"));
    } finally {
      setRenamingBusy(false);
    }
  };

  const handleSend = async (options?: { forkLockedThread?: boolean }) => {
    const client = apiRef.current;
    const submitKey = activeDraftKey;
    const text = (draftsByKey[submitKey] ?? "").trim();
    const submitAttachments = attachmentsByKey[submitKey] ?? [];
    const submitPhoneContexts = phoneContextsByKey[submitKey] ?? [];
    const hostId = selectedHostIdRef.current;
    if (!client || (!text && submitAttachments.length === 0 && submitPhoneContexts.length === 0) || submitting || !hostId) return;
    void triggerHaptic("light");
    const forkMode = options?.forkLockedThread === true;
    setSubmitting(true);
    setHostError(null);
    let uploadedIds: string[] = [];
    const current = snapshotRef.current;
    try {
      const inProgress = !forkMode ? current?.turns.find(t => t.status === "inProgress") : undefined;
      const finalPrompt = composePromptWithPhoneContexts(submitPhoneContexts, text);
      const effectiveModel = selectedModel && activeModels.some(m => m.id === selectedModel) ? selectedModel : "";
      const activeEffortChoices = resolveEffortChoices(activeModels, effectiveModel).efforts;
      const validEffort = selectedEffort && activeEffortChoices.some(e => e.value === selectedEffort) ? selectedEffort : "";
      const modelOptions = canPickModels
        ? {
          ...(effectiveModel ? { model: effectiveModel } : {}),
          ...(validEffort ? { reasoningEffort: validEffort } : {}),
        }
        : {};
      const targetHarnessId = current ? current.harnessId : (activeHarness?.id ?? newHarnessId);
      const targetCwd = newThreadCwd || bootstrap?.cwd;
      const uploaded = !(current && inProgress) && submitAttachments.length > 0
        ? await Promise.all(submitAttachments.map(file => client.uploadAttachment(file, {
            name: file.name,
            mimeType: file.type,
            ...(current ? { threadId: current.id } : (targetCwd ? { cwd: targetCwd } : {})),
            harnessId: targetHarnessId,
          })))
        : [];
      uploadedIds = uploaded.map(item => item.uploadId);
      const attachmentRefs = uploadedIds.length > 0
        ? { attachments: uploadedIds.map(uploadId => ({ uploadId })) }
        : {};

      if (current && forkMode) {
        const forked = await client.forkThread(current.id, {
          prompt: finalPrompt,
          harnessId: current.harnessId,
          ...modelOptions,
          ...attachmentRefs,
        });
        setLockedConflict(null);
        const cached = ensureHostCache(hostId);
        cached.selectedThreadId = forked.threadId;
        setSelectedThreadId(forked.threadId);
        const bumpedKey = threadOrderKey({ id: forked.threadId, harnessId: current.harnessId });
        await refreshDirectoryAndRequests(client, hostId, showArchivedRef.current, [bumpedKey]);
        const snap = await client.readThread(forked.threadId, { slim: true, tailTurns: 15, harnessId: current.harnessId });
        if (!snap.unchanged) {
          setCachedSnapshot(cached.snapshots, forked.threadId, snap, undefined, forked.threadId);
          cached.threadSnapshot = snap;
          bumpCacheVersion();
          setThreadSnapshot(snap);
        }
      } else if (current && inProgress) {
        await client.steerTurn(current.id, { prompt: finalPrompt, expectedTurnId: inProgress.id, harnessId: current.harnessId });
        setLockedConflict(null);
        const bumpedKey = threadOrderKey({ id: current.id, harnessId: current.harnessId });
        void refreshDirectoryAndRequests(client, hostId, showArchivedRef.current, [bumpedKey]).catch(() => {});
      } else if (current) {
        await client.startTurn(current.id, {
          prompt: finalPrompt,
          harnessId: current.harnessId,
          ...modelOptions,
          ...attachmentRefs,
        });
        setLockedConflict(null);
        const bumpedKey = threadOrderKey({ id: current.id, harnessId: current.harnessId });
        void refreshDirectoryAndRequests(client, hostId, showArchivedRef.current, [bumpedKey]).catch(() => {});
      } else {
        const created = await client.startThread({
          prompt: finalPrompt,
          harnessId: targetHarnessId,
          cwd: targetCwd,
          ...modelOptions,
          ...attachmentRefs,
        });
        setLockedConflict(null);
        const cached = ensureHostCache(hostId);
        cached.selectedThreadId = created.threadId;
        setSelectedThreadId(created.threadId);
        const bumpedKey = threadOrderKey({ id: created.threadId, harnessId: targetHarnessId });
        await refreshDirectoryAndRequests(client, hostId, showArchivedRef.current, [bumpedKey]);
        const snap = await client.readThread(created.threadId, { slim: true, tailTurns: 15, harnessId: targetHarnessId });
        if (!snap.unchanged) {
          setCachedSnapshot(cached.snapshots, created.threadId, snap, undefined, created.threadId);
          cached.threadSnapshot = snap;
          bumpCacheVersion();
          setThreadSnapshot(snap);
        }
      }
      setDraftsByKey(prev => {
        const next = { ...prev };
        delete next[submitKey];
        return next;
      });
      if (!inProgress) {
        setAttachmentsByKey(prev => {
          const next = { ...prev };
          delete next[submitKey];
          return next;
        });
        setPhoneContextsByKey(prev => {
          const next = { ...prev };
          delete next[submitKey];
          return next;
        });
      }
      if (current && !forkMode) await refreshActiveTail(client, hostId, current.id);
    } catch (err) {
      if (uploadedIds.length > 0) {
        await Promise.allSettled(uploadedIds.map(uploadId => client.deleteUpload(uploadId)));
      }
      if (!forkMode && current && isWriterLockConflictError(err)) {
        setLockedConflict({
          hostId,
          threadId: current.id,
          message: err instanceof Error && err.message.trim()
            ? formatLinkError(err, "当前对话正在被其他端占用，可稍后重试或分叉新分支继续。")
            : "当前对话正在被其他端占用，可稍后重试或分叉新分支继续。",
        });
      } else {
        setHostError(formatLinkError(err, "发送失败，请刷新核对当前对话状态"));
      }
    } finally {
      setSubmitting(false);
    }
  };

  const handleInterrupt = async () => {
    const client = apiRef.current;
    const current = snapshotRef.current;
    const hostId = selectedHostIdRef.current;
    if (!client || !current || !hostId) return;
    const activeTurn = current.turns.find(t => t.status === "inProgress");
    try {
      await client.interruptTurn(current.id, activeTurn?.id, current.harnessId);
      await refreshActiveTail(client, hostId, current.id);
    } catch (err) {
      setHostError(formatLinkError(err, "停止任务失败"));
    }
  };

  const handleHandoff = async () => {
    const client = apiRef.current;
    const current = snapshotRef.current;
    const hostId = selectedHostIdRef.current;
    if (!client || !current || !hostId) return;
    setSubmitting(true);
    setHostError(null);
    try {
      const receipt = await client.handoffReadOnlyThread(current.id, "antigravity-cli");
      const cached = ensureHostCache(hostId);
      cached.selectedThreadId = receipt.threadId;
      setSelectedThreadId(receipt.threadId);
      const bumpedKey = threadOrderKey({ id: receipt.threadId, harnessId: "antigravity-cli" });
      await refreshDirectoryAndRequests(client, hostId, showArchivedRef.current, [bumpedKey]);
      const snap = await client.readThread(receipt.threadId, { slim: true, tailTurns: 15, harnessId: "antigravity-cli" });
      if (!snap.unchanged) {
        setCachedSnapshot(cached.snapshots, receipt.threadId, snap, undefined, receipt.threadId);
        cached.threadSnapshot = snap;
        setThreadSnapshot(snap);
      }
    } catch (err) {
      setHostError(formatLinkError(err, "接力继续失败"));
    } finally {
      setSubmitting(false);
    }
  };

  const handleReconnect = useCallback(() => {
    void refreshHosts();
    setReconnectNonce(n => n + 1);
  }, [refreshHosts]);

  const openInspectorTab = useCallback((tab: InspectorTabKey) => {
    setInspectorTab(tab);
    setInspectorOpen(true);
    setSidebarOpen(false);
  }, []);

  const handleLogout = async () => {
    if (demoMode) {
      setDemoMode(false);
      setAccountEmail(null);
      return;
    }
    try {
      await session.logout();
    } finally {
      setAccountEmail(null);
    }
  };

  useEffect(() => {
    if (typeof window === "undefined") return;
    const handleBack = () => {
      if (activeRequest) { setActiveRequest(null); return true; }
      if (renamingThread) { setRenamingThread(null); return true; }
      if (pendingConfirmation) { setPendingConfirmation(null); return true; }
      if (desktopDialogOpen) { handleCloseDesktopDialog(); return true; }
      if (settingsDialogOpen) { setSettingsDialogOpen(false); return true; }
      if (accountDialogOpen) { setAccountDialogOpen(false); return true; }
      if (inspectorOpen) { setInspectorOpen(false); return true; }
      if (isCompactViewport && sidebarOpen) { setSidebarOpen(false); return true; }
      return false;
    };
    (window as { __OPL_LINK_HANDLE_BACK__?: () => boolean }).__OPL_LINK_HANDLE_BACK__ = handleBack;
    return () => {
      delete (window as { __OPL_LINK_HANDLE_BACK__?: () => boolean }).__OPL_LINK_HANDLE_BACK__;
    };
  }, [
    activeRequest, renamingThread, pendingConfirmation, desktopDialogOpen,
    settingsDialogOpen, accountDialogOpen, inspectorOpen, isCompactViewport,
    sidebarOpen, handleCloseDesktopDialog,
  ]);

  useEffect(() => {
    if (typeof window === "undefined" || typeof window.matchMedia !== "function") return;
    const mqSidebar = window.matchMedia("(max-width: 840px)");
    const mqInspector = window.matchMedia("(max-width: 1120px)");
    const sync = () => {
      setIsCompactViewport(mqSidebar.matches);
      setIsOverlayInspectorViewport(mqInspector.matches);
    };
    sync();
    mqSidebar.addEventListener("change", sync);
    mqInspector.addEventListener("change", sync);
    return () => {
      mqSidebar.removeEventListener("change", sync);
      mqInspector.removeEventListener("change", sync);
    };
  }, []);

  useEffect(() => {
    const inspectorActive = inspectorOpen && Boolean(threadSnapshot);
    if (sidebarRef.current) sidebarRef.current.inert = isCompactViewport && !sidebarOpen;
    if (inspectorRef.current) inspectorRef.current.inert = !inspectorActive;
    if (mainPaneRef.current) {
      mainPaneRef.current.inert = (isCompactViewport && sidebarOpen) || (isOverlayInspectorViewport && inspectorActive);
    }
  }, [isCompactViewport, isOverlayInspectorViewport, sidebarOpen, inspectorOpen, threadSnapshot]);

  const handleMessagesScroll = useCallback(() => {
    const el = messagesScrollRef.current;
    if (!el) return;
    const distance = el.scrollHeight - el.scrollTop - el.clientHeight;
    const atBottom = distance <= 56;
    stickToBottomRef.current = atBottom;
    setIsAtBottom(atBottom);
    if (atBottom) setUnseenUpdates(false);
  }, []);

  const scrollToBottom = useCallback((behavior: ScrollBehavior = "smooth") => {
    const el = messagesScrollRef.current;
    if (!el) return;
    stickToBottomRef.current = true;
    setIsAtBottom(true);
    setUnseenUpdates(false);
    el.scrollTo({ top: el.scrollHeight, behavior });
  }, []);

  useLayoutEffect(() => {
    const el = messagesScrollRef.current;
    if (!el || !threadSnapshot) {
      prevThreadKeyRef.current = null;
      setIsAtBottom(true);
      setUnseenUpdates(false);
      return;
    }
    const threadKey = `${selectedHostId ?? ""}:${threadSnapshot.id}`;
    const anchor = pendingScrollAnchorRef.current;
    if (anchor) {
      pendingScrollAnchorRef.current = null;
      el.scrollTop = anchor.scrollTop + (el.scrollHeight - anchor.scrollHeight);
      prevThreadKeyRef.current = threadKey;
      const atBottom = el.scrollHeight - el.scrollTop - el.clientHeight <= 56;
      stickToBottomRef.current = atBottom;
      setIsAtBottom(atBottom);
      return;
    }
    if (prevThreadKeyRef.current !== threadKey) {
      prevThreadKeyRef.current = threadKey;
      el.scrollTop = el.scrollHeight;
      stickToBottomRef.current = true;
      setIsAtBottom(true);
      setUnseenUpdates(false);
      return;
    }
    if (stickToBottomRef.current) {
      el.scrollTop = el.scrollHeight;
      setIsAtBottom(true);
      setUnseenUpdates(false);
    } else {
      const distance = el.scrollHeight - el.scrollTop - el.clientHeight;
      const atBottom = distance <= 56;
      setIsAtBottom(atBottom);
      if (!atBottom) setUnseenUpdates(true);
    }
  }, [threadSnapshot, selectedHostId]);

  useEffect(() => {
    if (isAtBottom && jumpBtnFocusedRef.current) {
      jumpBtnFocusedRef.current = false;
      messagesScrollRef.current?.focus({ preventScroll: true });
    }
  }, [isAtBottom]);

  useEffect(() => {
    const pending = pendingJumpRequestRef.current;
    if (!pending || pending.hostId !== selectedHostId || !api) return;
    pendingJumpRequestRef.current = null;
    const reqThreadId = typeof pending.request.params.threadId === "string" ? pending.request.params.threadId : "";
    const matchedReq = requests.find(r => r.id === pending.request.id) ?? pending.request;
    if (reqThreadId && selectedThreadId !== reqThreadId && pending.thread) {
      void openThread(pending.thread);
    }
    setActiveRequest(matchedReq);
  }, [selectedHostId, selectedThreadId, api, requests, openThread]);

  const activeHostLabel = activeHost ? disambiguateHostLabel(activeHost, hosts) : "";
  desktopInfoRef.current = desktopInfo;
  activeHostRef.current = activeHost;
  activeHostLabelRef.current = activeHostLabel;
  deskOriginRef.current = resolveSafeDeskOrigin(desktopInfo?.deskUrl || directoryDeskOrigin || buildOplProductUrl("desk"));
  const activeHostPlatform = resolveHostPlatform(activeHost?.platform ?? bootstrap?.host?.platform, activeHost?.name);
  const effectiveNewCwd = newThreadCwd || bootstrap?.cwd || "";
  const effectiveWorkspaceName = pathBasename(effectiveNewCwd);
  const currentRequests = requests.filter(r => !selectedThreadId || r.params.threadId === selectedThreadId || !r.params.threadId);
  const activeTurnRunning = threadSnapshot?.turns.some(t => t.status === "inProgress") ?? false;
  const agyCliOnline = harnesses.some(h => h.id === "antigravity-cli" && h.online && h.mode === "readwrite");
  const isReadOnlyThread = threadSnapshot?.readOnly === true;
  const displayConvTitle = threadSnapshot ? (sanitizeDisplayText(threadSnapshot.name) || "未命名对话") : "新对话";
  const threadProjectName = threadSnapshot ? pathBasename(threadSnapshot.workspace || threadSnapshot.cwd) : "";
  const showWelcomeHero = Boolean(activeHost && !threadSnapshot && !selectedThreadId && !showArchived && (api || threads.length > 0 || requests.length > 0));
  const isCockpitActive = !selectedThreadId && !showArchived;
  const isAppleClient = typeof navigator !== "undefined" && /Mac|iPhone|iPad|iPod/i.test(navigator.platform || navigator.userAgent);
  const searchShortcutLabel = isAppleClient ? "⌘K" : "Ctrl+K";

  const pendingCountByThread = useMemo(() => {
    const counts = new Map<string, number>();
    for (const req of requests) {
      const tid = typeof req.params.threadId === "string" ? req.params.threadId : "";
      if (tid) counts.set(tid, (counts.get(tid) ?? 0) + 1);
    }
    return counts;
  }, [requests]);

  const cockpitSummary = useMemo(() => {
    void cacheVersion;
    const threadsByHost: Record<string, ThreadSummary[]> = {};
    const requestsByHost: Record<string, PendingServerRequest[]> = {};
    const orderByHost: Record<string, ThreadOrderState | undefined> = {};
    for (const [hid, entry] of hostCacheRef.current.entries()) {
      threadsByHost[hid] = entry.recentThreads;
      requestsByHost[hid] = entry.requests;
      orderByHost[hid] = entry.recentOrder;
    }
    if (selectedHostId) {
      if (!showArchived) {
        threadsByHost[selectedHostId] = threads;
        orderByHost[selectedHostId] = orderState;
      }
      requestsByHost[selectedHostId] = requests;
    }
    return buildCockpitSummary({
      activeHostId: selectedHostId,
      hosts: hosts.map(h => ({ deviceId: h.deviceId, label: disambiguateHostLabel(h, hosts) })),
      threadsByHost,
      requestsByHost,
      orderByHost,
    });
  }, [cacheVersion, hosts, selectedHostId, showArchived, threads, orderState, requests]);

  const otherPendingItems = useMemo(() => cockpitSummary.pendingRequests.filter(item => {
    if (!selectedThreadId) return false;
    const reqThreadId = typeof item.request.params.threadId === "string" ? item.request.params.threadId : "";
    return item.hostId !== selectedHostId || reqThreadId !== selectedThreadId;
  }), [cockpitSummary.pendingRequests, selectedHostId, selectedThreadId]);

  const jumpToPendingItem = useCallback((item: CockpitPendingItem) => {
    const reqThreadId = typeof item.request.params.threadId === "string" ? item.request.params.threadId : "";
    if (item.hostId !== selectedHostIdRef.current) {
      pendingJumpRequestRef.current = item;
      setSelectedHostId(item.hostId);
      setSidebarOpen(false);
      return;
    }
    if (reqThreadId && selectedThreadRef.current !== reqThreadId && item.thread) {
      void openThread(item.thread);
    }
    setActiveRequest(item.request);
  }, [openThread]);

  const openThreadForHost = useCallback((hostId: string, thread: ThreadSummary) => {
    if (hostId === selectedHostIdRef.current) {
      void openThread(thread);
      return;
    }
    const cached = ensureHostCache(hostId);
    cached.selectedThreadId = thread.id;
    cached.threadSnapshot = getCachedSnapshot(cached.snapshots, thread.id) ?? null;
    cached.recentOrder = markThreadOrderRead(cached.recentOrder, thread.id);
    bumpCacheVersion();
    setSelectedHostId(hostId);
    setSidebarOpen(false);
  }, [ensureHostCache, bumpCacheVersion, openThread]);

  const activeRequestContext = useMemo(() => {
    if (!activeRequest) return { hostLabel: undefined, threadTitle: undefined };
    const reqThreadId = typeof activeRequest.params.threadId === "string" ? activeRequest.params.threadId : "";
    if (threadSnapshot && (!reqThreadId || threadSnapshot.id === reqThreadId)) {
      return { hostLabel: activeHostLabel || undefined, threadTitle: displayConvTitle };
    }
    const matched = reqThreadId ? threads.find(t => t.id === reqThreadId) : undefined;
    return {
      hostLabel: activeHostLabel || undefined,
      threadTitle: matched ? threadDisplayInfo(matched).title : undefined,
    };
  }, [activeRequest, threadSnapshot, threads, activeHostLabel, displayConvTitle]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !document.querySelector("dialog[open]")) {
        if (sidebarOpen || inspectorOpen) {
          event.preventDefault();
          const restoreToMenu = sidebarOpen && isCompactViewport;
          setSidebarOpen(false);
          setInspectorOpen(false);
          if (restoreToMenu) requestAnimationFrame(() => menuTriggerRef.current?.focus());
        }
        return;
      }
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k") {
        event.preventDefault();
        if (isCompactViewport && !sidebarOpen) {
          setSidebarOpen(true);
          setInspectorOpen(false);
          requestAnimationFrame(() => searchInputRef.current?.focus());
        } else {
          searchInputRef.current?.focus();
        }
        return;
      }
      if (event.altKey && event.shiftKey && event.key.toLowerCase() === "a" && cockpitSummary.pendingRequests.length > 0) {
        event.preventDefault();
        jumpToPendingItem(cockpitSummary.pendingRequests[0]);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [sidebarOpen, inspectorOpen, isCompactViewport, cockpitSummary.pendingRequests, jumpToPendingItem]);

  const runningScopeCount = useMemo(() => scopeThreads.filter(t => (
    matchesHarnessFilter(t.harnessId, harnessFilter)
    && (t.status?.type === "active" || (pendingCountByThread.get(t.id) ?? 0) > 0)
  )).length, [scopeThreads, harnessFilter, pendingCountByThread]);

  const filteredThreads = useMemo(() => {
    const q = searchTerm.trim().toLowerCase();
    return scopeThreads.filter(t => {
      if (!matchesHarnessFilter(t.harnessId, harnessFilter)) return false;
      if (onlyRunning && t.status?.type !== "active" && (pendingCountByThread.get(t.id) ?? 0) === 0) {
        return false;
      }
      if (!q) return true;
      return t.name.toLowerCase().includes(q)
        || t.preview.toLowerCase().includes(q)
        || (t.workspace || "").toLowerCase().includes(q)
        || (typeof t.projectLabel === "string" && t.projectLabel.toLowerCase().includes(q));
    });
  }, [scopeThreads, harnessFilter, onlyRunning, pendingCountByThread, searchTerm]);

  const baseGroups = useMemo(
    () => groupThreads(filteredThreads, { orderState, pendingCountByThread }),
    [filteredThreads, orderState, pendingCountByThread],
  );
  const groups = useMemo(
    () => (sidebarHovered ? stabilizeGroupsWhileHovered(baseGroups, frozenHoverLayoutRef.current) : baseGroups),
    [baseGroups, sidebarHovered],
  );
  lastRenderedGroupsRef.current = groups;

  const activeFilterOption = useMemo(
    () => harnessFilterEntries.find(entry => entry.id === harnessFilter) ?? null,
    [harnessFilterEntries, harnessFilter],
  );
  const hasActiveFilters = harnessFilter !== "all" || onlyRunning || searchTerm.trim().length > 0;

  useLayoutEffect(() => {
    const anchor = pendingSidebarAnchorRef.current;
    pendingSidebarAnchorRef.current = null;
    if (!anchor || anchor.hostId !== selectedHostId || anchor.archived !== showArchived) return;
    const el = threadListRef.current;
    if (!el) return;
    const sections = el.querySelectorAll<HTMLElement>(":scope > section[data-group-key]");
    const byKey = new Map<string, { node: HTMLElement; index: number }>();
    for (let idx = 0; idx < sections.length; idx++) {
      const node = sections[idx];
      const key = node.dataset.groupKey;
      if (key) byKey.set(key, { node, index: idx });
    }
    const maxScroll = Math.max(0, el.scrollHeight - el.clientHeight);
    const stationary = anchor.candidates.find(candidate => {
      const entry = byKey.get(candidate.key);
      return entry !== undefined && entry.index >= candidate.prevIndex;
    });
    if (stationary) {
      const entry = byKey.get(stationary.key)!;
      const delta = (entry.node.getBoundingClientRect().top - el.getBoundingClientRect().top) - stationary.offsetTop;
      el.scrollTop = Math.max(0, Math.min(maxScroll, anchor.scrollTop + delta));
    } else {
      el.scrollTop = Math.max(0, Math.min(maxScroll, anchor.scrollTop));
    }
  }, [groups, selectedHostId, showArchived]);

  const projectOptions = useMemo<ProjectDirectoryOption[]>(() => {
    const seen = new Set<string>();
    const options: ProjectDirectoryOption[] = [];
    const defaultCwd = bootstrap?.cwd?.replace(/\/+$/, "");
    if (defaultCwd) {
      seen.add(defaultCwd);
      options.push({ path: defaultCwd, label: `${pathBasename(defaultCwd) || defaultCwd}（默认）` });
    }
    for (const group of groupThreads(threads, { orderState })) {
      if (group.isProjectless || group.isSecondary || !group.path) continue;
      const cleanPath = group.path.replace(/\/+$/, "");
      if (!cleanPath || seen.has(cleanPath)) continue;
      seen.add(cleanPath);
      options.push({ path: cleanPath, label: group.label || pathBasename(cleanPath) || cleanPath });
    }
    return options;
  }, [bootstrap?.cwd, threads, orderState]);

  const composerDisabled = !api || connectionState !== "connected";
  const disconnectedComposerNotice = connectionState === "reconnecting"
    ? "连接重连中，已保留草稿"
    : composerDisabled
      ? "设备暂未连接，已保留草稿；重连后即可发送"
      : null;

  if (checkingAuth) {
    return (
      <main className="auth-shell">
        <div className="auth-loading">
          <OplLiquidGlassIcon size={36} className="auth-logo-img" />
          <p className="conv-subtitle">正在恢复 OPL Cloud 安全会话…</p>
        </div>
      </main>
    );
  }

  const updateNoticeNode = (
    <UpdateNoticeStrip
      notice={updateMonitor.notice}
      applying={updateMonitor.applying}
      feedback={updateMonitor.feedback}
      onApply={() => void updateMonitor.apply()}
      onDismiss={updateMonitor.dismiss}
    />
  );

  if (!accountEmail) {
    return (
      <SignInView
        session={session}
        updateNoticeSlot={updateNoticeNode}
        onSignedIn={email => setAccountEmail(email)}
        onEnterDemo={() => {
          void loadDemoMode().then(m => {
            setDemoMode(true);
            setAccountEmail(m.DEMO_ACCOUNT_EMAIL);
          });
        }}
      />
    );
  }

  const cockpitComposer = (
    <Composer
      mode="centered"
      textareaRef={composerTextareaRef}
      isReadOnlyThread={false}
      agyCliOnline={agyCliOnline}
      isNewThread
      harnesses={harnesses}
      activeHarness={activeHarness}
      newHarnessId={newHarnessId}
      onSelectNewHarness={handleSelectComposerHarness}
      models={activeModels}
      modelsLoading={activeModelsLoading}
      selectedModel={selectedModel}
      onSelectModel={handleSelectModel}
      selectedEffort={selectedEffort}
      onSelectEffort={handleSelectEffort}
      draft={draft}
      onDraftChange={handleDraftChange}
      phoneContexts={phoneContexts}
      onRemovePhoneContext={handleRemovePhoneContext}
      activeTurnRunning={false}
      submitting={submitting}
      sendingHint={showSendingHint}
      disabled={composerDisabled}
      disconnectedNotice={disconnectedComposerNotice}
      onReconnect={handleReconnect}
      onSend={() => void handleSend()}
      onInterrupt={() => void handleInterrupt()}
      onHandoff={() => void handleHandoff()}
      projectOptions={projectOptions}
      selectedProjectPath={effectiveNewCwd}
      onSelectProjectPath={setNewThreadCwd}
      attachments={attachments}
      onAddAttachments={handleAddAttachments}
      onRemoveAttachment={handleRemoveAttachment}
    />
  );

  const overviewPendingTotal = cockpitSummary.pendingRequests.length;
  const overviewRunningTotal = cockpitSummary.runningThreads.length;
  const cloudPortalUrl = accountSummary?.origins.cloud || buildOplProductUrl("cloud");
  const cloudHosts = hosts.filter(h => resolveHostPlatform(h.platform, h.name).kind === "cloud");
  const localHosts = hosts.filter(h => resolveHostPlatform(h.platform, h.name).kind !== "cloud");
  const stoppedCloudWorkspaces = (accountSummary?.cloudWorkspaces?.items ?? []).filter(
    ws => !cloudHosts.some(h => (ws.id && h.deviceId === ws.id) || (ws.name && h.name === ws.name)),
  );
  const showEntitlementBannerCta = Boolean(
    hostError && (hostError.includes("未开通") || hostError.includes("未启用")),
  );
  const connectionSummaryLabel = connectionState === "connected"
    ? (transportStats?.mode === "lan"
        ? "局域网直连"
        : transportStats?.mode === "p2p"
          ? "点对点直连"
          : "云端安全中转")
    : connectionState === "connecting"
      ? "连接中"
      : connectionState === "reconnecting"
        ? "重连中"
        : connectionState === "offline"
          ? "设备离线"
          : "未连接";

  return (
    <div className="workbench">
      <a href="#main-stage" className="skip-link visually-hidden">跳至主工作区</a>
      <div
        className={`drawer-scrim${(isCompactViewport && sidebarOpen) || (isOverlayInspectorViewport && inspectorOpen && Boolean(threadSnapshot)) ? " open" : ""}`}
        onClick={() => { setSidebarOpen(false); setInspectorOpen(false); }}
      />

      <aside ref={sidebarRef} className={`sidebar${sidebarOpen ? " open" : ""}`} aria-label="项目与对话目录">
        <div className="sidebar-brand-bar">
          <div className="opl-brand-anchor">
            <OplAppSwitcher current="link" />
            <OplBrandLockup product="Link" compact onClick={handleOpenCockpit} />
          </div>
        </div>

        <div className="sidebar-head">
          <div className="sidebar-host-row">
          <button
            type="button"
            className="host-trigger host-trigger-full"
            popoverTarget={hostPopId}
            title={activeHost ? `${activeHostLabel}（${activeHostPlatform.label}，点击切换设备）` : "选择在线设备"}
          >
            <HostPlatformIcon kind={activeHostPlatform.kind} className="host-trigger-icon" />
            <span className="host-trigger-name">{activeHost ? activeHostLabel : "未发现设备"}</span>
            {activeHost && (
              <span
                className={`status-dot${activeHost.online ? " online" : ""}`}
                aria-label={activeHost.online ? "在线" : "离线"}
              />
            )}
            <IconChevronDown className="host-trigger-caret" />
          </button>

          <div
            id={hostPopId}
            ref={hostPopRef}
            popover="auto"
            className="popover-panel popover-down popover-end"
          >
            <div className="popover-heading">切换在线设备</div>
            {hosts.length === 0 && deskHosts.length === 0 && stoppedCloudWorkspaces.length === 0 ? (
              <div className="popover-empty">暂无已登记设备</div>
            ) : (
              <>
                {(cloudHosts.length > 0 || stoppedCloudWorkspaces.length > 0) && (
                  <>
                    <div className="host-group-label">OPL Cloud 云端工作空间</div>
                    {cloudHosts.map(h => {
                      const chosen = h.deviceId === selectedHostId;
                      const hPlat = resolveHostPlatform(h.platform, h.name);
                      return (
                        <button
                          key={h.deviceId}
                          type="button"
                          className={`popover-item${chosen ? " selected" : ""}`}
                          onClick={() => {
                            setSelectedHostId(h.deviceId);
                            hidePopoverSafe(hostPopRef.current);
                          }}
                        >
                          <span className="popover-item-check">{chosen ? <IconCheck /> : null}</span>
                          <span className="popover-item-body">
                            <span className="popover-item-title">{disambiguateHostLabel(h, hosts)}</span>
                            <span className="popover-item-desc">
                              {hPlat.label} · {h.online ? "在线 · 安全连接" : "当前离线"}
                            </span>
                          </span>
                        </button>
                      );
                    })}
                    {stoppedCloudWorkspaces.map((ws, idx) => (
                      <a
                        key={ws.id || ws.name || `ws-${idx}`}
                        className="popover-item"
                        href={ws.url || cloudPortalUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        onClick={() => hidePopoverSafe(hostPopRef.current)}
                      >
                        <span className="popover-item-check" />
                        <span className="popover-item-body">
                          <span className="popover-item-title">{ws.name || "云端工作空间"}</span>
                          <span className="popover-item-desc">已停止 · 前往 OPL Cloud 启动</span>
                        </span>
                      </a>
                    ))}
                  </>
                )}
                {localHosts.length > 0 && (
                  <>
                    <div className="host-group-label">我的本地设备</div>
                    {localHosts.map(h => {
                      const chosen = h.deviceId === selectedHostId;
                      const hPlat = resolveHostPlatform(h.platform, h.name);
                      const siteLabel = formatSiteLabel(h.desk?.site);
                      const wakeKey = h.desk?.fleetNodeId || h.desk?.deviceId || h.deviceId;
                      const canWake = !h.online && h.desk?.wolConfigured === true;
                      const waking = Boolean(wakingHostKeys[wakeKey]);
                      const displayTitle = disambiguateHostLabel(h, hosts);
                      const descParts = [
                        siteLabel,
                        h.desk?.hardwareSummary || hPlat.label,
                        h.online ? "在线 · 安全连接" : "当前离线",
                      ].filter(Boolean);
                      const itemBtn = (
                        <button
                          key={canWake ? undefined : h.deviceId}
                          type="button"
                          className={`popover-item${chosen ? " selected" : ""}`}
                          onClick={() => {
                            setSelectedHostId(h.deviceId);
                            hidePopoverSafe(hostPopRef.current);
                          }}
                        >
                          <span className="popover-item-check">{chosen ? <IconCheck /> : null}</span>
                          <span className="popover-item-body">
                            <span className="popover-item-title">{displayTitle}</span>
                            <span className="popover-item-desc">{descParts.join(" · ")}</span>
                          </span>
                        </button>
                      );
                      if (!canWake) return itemBtn;
                      return (
                        <div key={h.deviceId} className="popover-host-row">
                          {itemBtn}
                          <button
                            type="button"
                            className="popover-wake-btn"
                            disabled={waking}
                            onClick={() => void handleWakeHost(wakeKey, displayTitle)}
                          >
                            <IconPower />
                            <span>{waking ? "唤醒中" : "唤醒"}</span>
                          </button>
                        </div>
                      );
                    })}
                  </>
                )}
                {deskHosts.length > 0 && (
                  <>
                    <div className="host-group-label">OPL Fleet 托管主机（桌面 / 待机）</div>
                    {deskHosts.map(d => {
                      const siteLabel = formatSiteLabel(d.site);
                      const wakeKey = d.fleetNodeId || d.deviceId;
                      const waking = Boolean(wakingHostKeys[wakeKey]);
                      const deskHref = buildDeskLaunchUrl({
                        deskUrl: deskOriginRef.current,
                        linkHostId: d.linkHostId,
                        alias: d.alias,
                        hostname: d.hostname || d.fleetNodeId,
                        platform: undefined,
                        crossdeskDeviceId: d.protocol === "crossdesk" ? d.deviceId : undefined,
                        rustdeskDeviceId: d.rustdeskId || (d.protocol === "rustdesk" ? d.deviceId : undefined),
                      });
                      const descParts = [
                        siteLabel,
                        d.hardwareSummary || (d.protocol === "rustdesk" ? "RustDesk" : "CrossDesk"),
                        d.online ? "桌面在线" : "休眠 / 离线",
                      ].filter(Boolean);
                      return (
                        <div key={`desk-${d.deviceId}`} className="popover-desk-host">
                          <div className="popover-desk-host-info">
                            <span className="popover-desk-host-title">
                              <span className={`status-dot${d.online ? " online" : ""}`} aria-hidden="true" />
                              <span>{d.alias || d.fleetNodeId || d.deviceId}</span>
                            </span>
                            <span className="popover-item-desc">{descParts.join(" · ")}</span>
                          </div>
                          <div className="popover-desk-host-actions">
                            {!d.online && d.wolConfigured && (
                              <button
                                type="button"
                                className="popover-wake-btn"
                                disabled={waking}
                                onClick={() => void handleWakeHost(wakeKey, d.alias || d.deviceId)}
                              >
                                <IconPower />
                                <span>{waking ? "唤醒中" : "唤醒"}</span>
                              </button>
                            )}
                            <a
                              className="popover-desk-link"
                              href={deskHref}
                              target="_blank"
                              rel="noopener noreferrer"
                              onClick={() => hidePopoverSafe(hostPopRef.current)}
                            >
                              远程桌面
                            </a>
                          </div>
                        </div>
                      );
                    })}
                  </>
                )}
                {wakeFeedback && (
                  <div className={`popover-wake-feedback${wakeFeedback.isError ? " is-error" : ""}`} role="status">
                    {wakeFeedback.message}
                  </div>
                )}
              </>
            )}
            <hr className="popover-sep" />
            <button
              type="button"
              className="popover-item"
              onClick={() => {
                void refreshHosts({ manual: true });
                hidePopoverSafe(hostPopRef.current);
              }}
            >
              <span className="popover-item-check"><IconRefresh /></span>
              <span className="popover-item-body">
                <span className="popover-item-title">重新扫描在线设备</span>
              </span>
            </button>
          </div>
          </div>
          <div className="sidebar-primary-row">
            <button
              type="button"
              className={`overview-nav-btn${isCockpitActive ? " active" : ""}`}
              aria-pressed={isCockpitActive}
              disabled={!activeHost}
              title="查看跨项目运行中任务与待处理审批总览"
              onClick={handleOpenCockpit}
            >
              <IconLayoutGrid />
              <span>总览</span>
              {overviewPendingTotal > 0 ? (
                <span className="nav-pill is-amber tabular" title={`${overviewPendingTotal} 项待审批`}>
                  {overviewPendingTotal}
                </span>
              ) : overviewRunningTotal > 0 ? (
                <span className="nav-pill is-running tabular" title={`${overviewRunningTotal} 项运行中`}>
                  {overviewRunningTotal}
                </span>
              ) : null}
            </button>
            <button
              type="button"
              className="new-chat-btn"
              disabled={!api}
              onClick={() => handleStartNewChat()}
            >
              <IconSquarePen />
              <span>新建对话</span>
            </button>
            <button
              type="button"
              className={`icon-btn${showArchived ? " active" : ""}`}
              aria-pressed={showArchived}
              aria-label={showArchived ? "查看最近对话" : "查看已归档对话"}
              title={showArchived ? "返回最近对话" : "查看已归档对话"}
              disabled={!activeHost}
              onClick={() => void handleToggleArchived()}
            >
              <IconArchive />
            </button>
          </div>

          <div className="search-box">
            <IconSearch className="search-icon" />
            <input
              ref={searchInputRef}
              type="search"
              className="search-input"
              aria-label={`搜索项目或对话（${searchShortcutLabel}）`}
              placeholder={`搜索项目或对话 (${searchShortcutLabel})…`}
              value={searchTerm}
              onChange={e => {
                frozenHoverLayoutRef.current = null;
                setSidebarHovered(false);
                setSearchTerm(e.target.value);
              }}
            />
            {searchTerm && (
              <button
                type="button"
                className="search-clear-btn"
                aria-label="清除搜索"
                onClick={() => {
                  frozenHoverLayoutRef.current = null;
                  setSidebarHovered(false);
                  setSearchTerm("");
                }}
              >
                <IconX />
              </button>
            )}
          </div>

          {(harnessFilterEntries.length > 0 || scopeThreads.length > 0) && (
            <div className="sidebar-filter-row" role="group" aria-label="目录筛选与活跃任务快筛">
              <button
                type="button"
                className={`agent-filter-trigger${harnessFilter !== "all" ? " active" : ""}`}
                popoverTarget={agentFilterPopId}
                title="按工具筛选对话目录（不会改动默认新建工具）"
              >
                <IconTerminal className="filter-trigger-icon" />
                <span className="filter-trigger-label">
                  {activeFilterOption ? activeFilterOption.label : "全部工具"}
                </span>
                <span className="filter-trigger-count tabular">
                  {activeFilterOption ? activeFilterOption.threadCount : scopeThreads.length}
                </span>
                <IconChevronDown className="filter-trigger-caret" />
              </button>

              <div
                id={agentFilterPopId}
                ref={agentFilterPopRef}
                popover="auto"
                className="popover-panel popover-down agent-filter-popover"
              >
                <div className="popover-heading">按工具筛选对话</div>
                <button
                  type="button"
                  className={`popover-item${harnessFilter === "all" ? " selected" : ""}`}
                  onClick={() => handleSelectFilter("all")}
                >
                  <span className="popover-item-check">{harnessFilter === "all" ? <IconCheck /> : null}</span>
                  <span className="popover-item-body">
                    <span className="popover-item-title">全部工具</span>
                    <span className="popover-item-desc">按项目目录聚合所有会话</span>
                  </span>
                  <span className="popover-item-trailing">
                    <span className="badge tabular">{scopeThreads.length}</span>
                  </span>
                </button>
                {harnessFilterEntries.length > 0 && <hr className="popover-sep" />}
                {harnessFilterEntries.map(entry => {
                  const chosen = harnessFilter === entry.id;
                  return (
                    <button
                      key={entry.id}
                      type="button"
                      className={`popover-item${chosen ? " selected" : ""}`}
                      onClick={() => handleSelectFilter(entry.id)}
                    >
                      <span className="popover-item-check">{chosen ? <IconCheck /> : null}</span>
                      <span className="popover-item-body">
                        <span className="popover-item-title">{entry.label}</span>
                        <span className="popover-item-desc">{describeFilterOptionStatus(entry)}</span>
                      </span>
                      <span className="popover-item-trailing">
                        {entry.runningCount > 0 && (
                          <span className="status-dot running" title={`${entry.runningCount} 项运行中`} />
                        )}
                        <span className="badge tabular">{entry.threadCount}</span>
                      </span>
                    </button>
                  );
                })}
              </div>

              {!showArchived && (
                <button
                  type="button"
                  className={`running-filter-btn${onlyRunning ? " active" : ""}${runningScopeCount > 0 ? " has-running" : ""}`}
                  aria-pressed={onlyRunning}
                  title={onlyRunning ? "点击显示全部对话" : "仅查看正在运行或待审批的对话"}
                  onClick={() => {
                    frozenHoverLayoutRef.current = null;
                    setSidebarHovered(false);
                    setOnlyRunning(v => !v);
                  }}
                >
                  <span className={`status-dot${runningScopeCount > 0 ? " running" : ""}`} aria-hidden="true" />
                  <span>运行中</span>
                  <span className="tabular">{runningScopeCount}</span>
                </button>
              )}
            </div>
          )}
        </div>

        <div
          ref={threadListRef}
          className="thread-list scroller"
          onPointerEnter={e => {
            if (e.pointerType === "mouse") {
              frozenHoverLayoutRef.current = captureGroupLayoutSnapshot(lastRenderedGroupsRef.current);
              setSidebarHovered(true);
            }
          }}
          onPointerLeave={() => {
            frozenHoverLayoutRef.current = null;
            setSidebarHovered(false);
          }}
        >
          {showArchived && (
            <div className="archived-view-banner">
              <span>正在查看已归档对话</span>
              <button type="button" className="btn btn-ghost btn-sm" onClick={() => void handleToggleArchived()}>
                返回最近
              </button>
            </div>
          )}
          {groups.length === 0 ? (
            <div className="sidebar-empty-wrap">
              <p className="sidebar-empty">
                {!activeHost
                  ? "请先在设备端登录 OPL Cloud 并开启 OPL Link"
                  : !activeHost.online && scopeThreads.length === 0
                    ? "选中设备当前离线"
                    : onlyRunning && !searchTerm.trim()
                      ? "当前没有正在运行或待审批的对话"
                      : "暂无符合筛选条件的项目或对话"}
              </p>
              {hasActiveFilters && scopeThreads.length > 0 && (
                <button
                  type="button"
                  className="btn btn-sm btn-subtle"
                  onClick={() => {
                    frozenHoverLayoutRef.current = null;
                    setSidebarHovered(false);
                    setHarnessFilter("all");
                    setOnlyRunning(false);
                    setSearchTerm("");
                  }}
                >
                  清除筛选条件
                </button>
              )}
            </div>
          ) : (
            groups.map(group => {
              const forceExpand = onlyRunning || searchTerm.trim().length > 0;
              const collapsed = !forceExpand && Boolean(collapsedGroups[group.key]);
              const sectionClass = `group-section${group.isProjectless ? " is-projectless" : ""}${group.isSecondary ? " is-secondary" : ""}`;
              const canCreateInGroup = !group.isProjectless && !group.isSecondary && Boolean(group.path);
              const groupPendingCount = group.items.reduce(
                (sum, entry) => sum + (pendingCountByThread.get(entry.id) ?? 0),
                0,
              );
              const groupRunningCount = group.items.reduce(
                (sum, entry) => sum + (entry.status?.type === "active" ? 1 : 0),
                0,
              );
              return (
                <section key={group.key} data-group-key={group.key} className={sectionClass}>
                  <div className={`group-header-row${canCreateInGroup ? " can-create" : ""}`}>
                    <button
                      type="button"
                      className="group-toggle"
                      aria-expanded={!collapsed}
                      onClick={() => setCollapsedGroups(prev => ({ ...prev, [group.key]: !prev[group.key] }))}
                    >
                      <span className="group-toggle-main">
                        <IconChevronRight className={`group-chevron-icon${collapsed ? "" : " open"}`} />
                        {group.isProjectless || group.isSecondary ? (
                          <IconInbox className="group-folder-icon muted-icon" />
                        ) : collapsed ? (
                          <IconFolder className="group-folder-icon" />
                        ) : (
                          <IconFolderOpen className="group-folder-icon" />
                        )}
                        <span className="group-name-wrap">
                          <span className="group-title" title={group.path || group.label}>{group.label}</span>
                          {group.subtitle && <span className="group-subtitle" title={group.subtitle}>{group.subtitle}</span>}
                        </span>
                      </span>
                      <span className="group-header-badges">
                        {groupPendingCount > 0 && (
                          <span className="badge badge-amber tabular" title={`${groupPendingCount} 项待审批`}>
                            待审 {groupPendingCount}
                          </span>
                        )}
                        {groupRunningCount > 0 && (
                          <span className="badge badge-running tabular" title={`${groupRunningCount} 项对话运行中`}>
                            <span className="status-dot running" aria-hidden="true" />
                            <span>{groupRunningCount}</span>
                          </span>
                        )}
                        <span className="group-count tabular">{group.items.length}</span>
                      </span>
                    </button>
                    {canCreateInGroup && (
                      <button
                        type="button"
                        className="group-new-btn"
                        aria-label={`在 ${group.label} 新建对话`}
                        title={`在此项目新建对话：${group.path}`}
                        disabled={!api}
                        onClick={() => handleStartNewChat(group.path)}
                      >
                        <IconPlus />
                      </button>
                    )}
                  </div>

                  {!collapsed && (
                    <div className="group-threads">
                      {group.items.map(item => {
                        const display = threadDisplayInfo(item);
                        const selected = selectedThreadId === item.id;
                        const archivable = Boolean(api) && canArchiveThread(item, harnesses);
                        const renamable = Boolean(api) && canRenameThread(item, harnesses);
                        const hasActions = renamable || archivable;
                        const sourceBadge = threadSourceBadge(item, harnessFilter);
                        const threadPendingCount = pendingCountByThread.get(item.id) ?? 0;
                        const isRunning = item.status?.type === "active";
                        const isFailed = item.status?.type === "failed";
                        const isUnreadDone = !selected && !isRunning && isThreadUnreadCompleted(orderState, item);
                        return (
                          <div
                            key={`${item.harnessId}:${item.id}`}
                            className={`thread-row${selected ? " selected" : ""}${hasActions ? " has-actions" : ""}${isUnreadDone ? " is-unread" : ""}`}
                          >
                            <button
                              type="button"
                              className={`thread-item${selected ? " selected" : ""}`}
                              title={display.preview ? `${display.title}\n${display.preview}` : display.title}
                              onClick={() => void openThread(item)}
                            >
                              <span className="thread-item-name">{display.title}</span>
                              <span className="thread-item-trailing">
                                {threadPendingCount > 0 && <span className="thread-pending-badge">待审</span>}
                                {item.readOnly && (
                                  <span className="thread-readonly-wrap" title="只读会话">
                                    <IconEye className="thread-readonly-icon" />
                                  </span>
                                )}
                                {sourceBadge && <span className="thread-source-badge">{sourceBadge}</span>}
                                {isRunning ? (
                                  <span className="status-dot running" aria-label="运行中" title="正在运行" />
                                ) : isFailed ? (
                                  <span className="status-dot failed" aria-label="执行未完成" title="上次执行未完成" />
                                ) : isUnreadDone ? (
                                  <span className="status-dot unread" aria-label="已完成未读" title="后台已执行完毕（未读）" />
                                ) : null}
                                <span className="thread-item-time tabular">{formatRelativeTime(item.updatedAt)}</span>
                              </span>
                            </button>
                            {hasActions && (
                              <span className="thread-row-actions">
                                {renamable && (
                                  <button
                                    type="button"
                                    className="thread-action-btn"
                                    aria-label={`重命名对话：${display.title}`}
                                    title={`重命名对话：${display.title}`}
                                    disabled={!activeHostOnline || connectionState !== "connected"}
                                    onClick={e => {
                                      e.stopPropagation();
                                      setRenameError(null);
                                      setRenamingThread(item);
                                    }}
                                  >
                                    <IconPencil />
                                  </button>
                                )}
                                {archivable && (
                                  <button
                                    type="button"
                                    className="thread-archive-btn"
                                    aria-label={(item.archived ? "恢复对话" : "归档对话") + "：" + display.title}
                                    title={(item.archived ? "恢复对话" : "归档对话") + "：" + display.title}
                                    disabled={archivingThreadId === item.id || !activeHostOnline || connectionState !== "connected"}
                                    onClick={e => {
                                      e.stopPropagation();
                                      void handleArchiveThread(item);
                                    }}
                                  >
                                    <IconArchive />
                                  </button>
                                )}
                              </span>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  )}
                </section>
              );
            })
          )}
        </div>

        <div className="sidebar-footer">
          <button
            type="button"
            className="sidebar-user-btn"
            title={`${accountEmail} · 点击查看 OPL Cloud 账号、权益与设置`}
            onClick={() => setAccountDialogOpen(true)}
          >
            <IconShieldLock className="muted-icon" />
            <span className="sidebar-user-meta">
              <span className="sidebar-user-email">{accountEmail}</span>
              <span className="sidebar-user-sub">OPL Cloud · Gateway 共用账号</span>
            </span>
            <IconChevronRight className="muted-icon" />
          </button>
          <button
            type="button"
            className="icon-btn"
            aria-label="退出登录"
            title="退出登录"
            onClick={() => void handleLogout()}
          >
            <IconLogOut />
          </button>
        </div>
      </aside>

      <main ref={mainPaneRef} id="main-stage" tabIndex={-1} className="main-pane">
        <header className={`stage-header${threadSnapshot ? " is-thread-view" : ""}`}>
          <div className="stage-header-left">
            <button
              ref={menuTriggerRef}
              type="button"
              className="icon-btn mobile-only"
              aria-label="打开项目与对话目录"
              aria-expanded={sidebarOpen}
              onClick={() => { setSidebarOpen(v => !v); setInspectorOpen(false); }}
            >
              <IconMenu />
            </button>
            <div className="mobile-only opl-brand-anchor">
              <OplAppSwitcher current="link" />
            </div>
            <div className="conv-title-wrap">
              <h1 className="conv-title">
                {threadSnapshot ? displayConvTitle : activeHost ? "跨设备工作台" : "One Person Lab / Link"}
              </h1>
              <p className="conv-subtitle" title={threadSnapshot ? undefined : effectiveNewCwd || undefined}>
                {threadSnapshot
                  ? [
                      activeTurnRunning ? "正在运行" : "",
                      activeHostLabel,
                      threadProjectName,
                      (threadSourceBadge(threadSnapshot, "all") || formatHarnessDisplayName({ id: threadSnapshot.harnessId, name: threadSnapshot.harnessName }))
                        + (isReadOnlyThread ? "（只读）" : ""),
                    ].filter(Boolean).join(" · ")
                  : activeHost
                    ? ([activeHostLabel, effectiveWorkspaceName].filter(Boolean).join(" · ") || "工作台总览")
                    : "等待设备端 OPL Link 上线"}
              </p>
            </div>
          </div>

          <div className="stage-header-right">
            <ConnectionStatusPopover
              connectionState={connectionState}
              hasActiveHost={Boolean(activeHost)}
              transportStats={transportStats}
              cumulativeRelayBytes={cumulativeRelayBytes}
              activeHostLabel={activeHostLabel}
              onReconnect={handleReconnect}
              onResetRelayUsage={handleResetCumulativeRelay}
            />
            {activeHost && (
              <div className="desktop-split-actions">
                <button
                  type="button"
                  className="btn btn-sm btn-subtle"
                  aria-label="远程桌面"
                  title="直接前往 OPL Desk 启动浏览器桌面"
                  onClick={() => handleOpenDeskLaunch(false)}
                >
                  <IconMonitor />
                  <span className="inspector-btn-label">远程桌面</span>
                </button>
                {desktopBridgeSupported && (
                  <button
                    type="button"
                    className="btn btn-sm btn-subtle"
                    aria-label="远程桌面与 RustDesk 配置"
                    title="远程桌面与 RustDesk 配置"
                    onClick={handleOpenDesktopDialog}
                  >
                    <IconSliders />
                  </button>
                )}
              </div>
            )}
            {threadSnapshot && api && selectedHostId && canRenameThread(threadSnapshot, harnesses) && (
              <button
                type="button"
                className="icon-btn header-secondary-action"
                aria-label="重命名当前对话"
                title="重命名当前对话"
                onClick={() => {
                  setRenameError(null);
                  setRenamingThread(threadSnapshot);
                }}
              >
                <IconPencil />
              </button>
            )}
            {threadSnapshot && api && selectedHostId && canArchiveThread(threadSnapshot, harnesses) && (
              <button
                type="button"
                className="icon-btn header-secondary-action"
                aria-label={threadSnapshot.archived ? "恢复当前对话" : "归档当前对话"}
                title={threadSnapshot.archived ? "恢复当前对话" : "归档当前对话"}
                disabled={archivingThreadId === threadSnapshot.id || !activeHostOnline || connectionState !== "connected"}
                onClick={() => handleArchiveThread(threadSnapshot)}
              >
                <IconArchive />
              </button>
            )}
            {threadSnapshot && api && selectedHostId && (
              <button
                type="button"
                className="icon-btn header-secondary-action"
                aria-label="刷新当前对话"
                title="刷新当前对话"
                disabled={loadingThread}
                onClick={() => void refreshActiveTail(api, selectedHostId, threadSnapshot.id)}
              >
                <IconRefresh />
              </button>
            )}
            {threadSnapshot && api && selectedHostId && (
              <>
                <button
                  type="button"
                  className="icon-btn header-mobile-more"
                  popoverTarget={mobileMorePopId}
                  aria-label="更多操作"
                  title="更多操作"
                >
                  <IconMoreHorizontal />
                </button>
                <div
                  id={mobileMorePopId}
                  ref={mobileMorePopRef}
                  popover="auto"
                  className="popover-panel popover-down popover-end"
                >
                  <button
                    type="button"
                    className="popover-item"
                    disabled={loadingThread}
                    onClick={() => {
                      hidePopoverSafe(mobileMorePopRef.current);
                      void refreshActiveTail(api, selectedHostId, threadSnapshot.id);
                    }}
                  >
                    <span className="popover-item-check"><IconRefresh /></span>
                    <span className="popover-item-body">
                      <span className="popover-item-title">刷新当前对话</span>
                    </span>
                  </button>
                  {canRenameThread(threadSnapshot, harnesses) && (
                    <button
                      type="button"
                      className="popover-item"
                      onClick={() => {
                        hidePopoverSafe(mobileMorePopRef.current);
                        setRenameError(null);
                        setRenamingThread(threadSnapshot);
                      }}
                    >
                      <span className="popover-item-check"><IconPencil /></span>
                      <span className="popover-item-body">
                        <span className="popover-item-title">重命名对话</span>
                      </span>
                    </button>
                  )}
                  {canArchiveThread(threadSnapshot, harnesses) && (
                    <button
                      type="button"
                      className="popover-item"
                      disabled={archivingThreadId === threadSnapshot.id || !activeHostOnline || connectionState !== "connected"}
                      onClick={() => {
                        hidePopoverSafe(mobileMorePopRef.current);
                        handleArchiveThread(threadSnapshot);
                      }}
                    >
                      <span className="popover-item-check"><IconArchive /></span>
                      <span className="popover-item-body">
                        <span className="popover-item-title">{threadSnapshot.archived ? "恢复对话" : "归档对话"}</span>
                      </span>
                    </button>
                  )}
                  <button
                    type="button"
                    className="popover-item"
                    onClick={() => {
                      hidePopoverSafe(mobileMorePopRef.current);
                      toggleTheme();
                    }}
                  >
                    <span className="popover-item-check">{activeTheme === "dark" ? <IconSun /> : <IconMoon />}</span>
                    <span className="popover-item-body">
                      <span className="popover-item-title">{activeTheme === "dark" ? "切换浅色外观" : "切换深色外观"}</span>
                    </span>
                  </button>
                </div>
              </>
            )}
            {threadSnapshot && (
              <button
                type="button"
                className={`btn btn-sm btn-subtle${inspectorOpen ? " active" : ""}`}
                aria-label={`工作区${(threadSnapshot.artifactsSummary?.length ?? 0) > 0 ? `（${threadSnapshot.artifactsSummary!.length} 项产出物）` : ""}`}
                aria-pressed={inspectorOpen}
                onClick={() => { setInspectorOpen(v => !v); setSidebarOpen(false); }}
              >
                <IconPanelRight />
                <span className="inspector-btn-label">工作区</span>
                {(threadSnapshot.artifactsSummary?.length ?? 0) > 0 && (
                  <>
                    <span className="inspector-btn-sep" aria-hidden="true">·</span>
                    <span className="tabular">{threadSnapshot.artifactsSummary!.length}</span>
                  </>
                )}
              </button>
            )}
            <OplThemeToggle className="stage-header-theme-toggle" />
          </div>
        </header>

        {updateNoticeNode}

        {demoMode && (
          <div className="global-approval-strip demo-mode-strip" role="region" aria-label="离线演示模式">
            <div className="global-approval-text">
              <span className="badge badge-amber">演示模式</span>
              <span className="global-approval-title">免登录体验预设对话、审批与文件</span>
            </div>
            <button
              type="button"
              className="btn btn-sm btn-subtle"
              aria-label="退出演示模式"
              data-testid="exit-demo-btn"
              onClick={() => void handleLogout()}
            >
              退出演示
            </button>
          </div>
        )}

        {threadSnapshot && otherPendingItems.length > 0 && (
          <div className="global-approval-strip" role="region" aria-label="其他待处理审批">
            <div className="global-approval-text">
              <span className="badge badge-amber tabular">另有 {otherPendingItems.length} 项待审批</span>
              <span className="global-approval-title">
                {otherPendingItems[0].hostId !== selectedHostId ? `${otherPendingItems[0].hostLabel} · ` : ""}
                {otherPendingItems[0].threadTitle}
              </span>
            </div>
            <button
              type="button"
              className="btn btn-sm btn-subtle"
              onClick={() => jumpToPendingItem(otherPendingItems[0])}
            >
              立即处理 →
            </button>
          </div>
        )}

        <div className="stage-body">
          <div
            ref={messagesScrollRef}
            tabIndex={-1}
            className="messages-scroll scroller"
            onScroll={handleMessagesScroll}
          >
            {!activeHost ? (
              <div className="empty-center">
                <h2>尚未发现可连接的设备</h2>
                <p>在你的 Mac、Linux、Windows、云端工作空间或 Android 平板上的 OPL App 登录同一个 OPL Cloud 账号并开启 OPL Link，设备上线后会自动出现。</p>
                {deskHosts.length > 0 && (
                  <div className="empty-desk-hosts">
                    {deskHosts.map(d => {
                      const wakeKey = d.fleetNodeId || d.deviceId;
                      const waking = Boolean(wakingHostKeys[wakeKey]);
                      const siteLabel = formatSiteLabel(d.site);
                      const deskHref = buildDeskLaunchUrl({
                        deskUrl: deskOriginRef.current,
                        linkHostId: d.linkHostId,
                        alias: d.alias,
                        hostname: d.hostname || d.fleetNodeId,
                        crossdeskDeviceId: d.protocol === "crossdesk" ? d.deviceId : undefined,
                        rustdeskDeviceId: d.rustdeskId || (d.protocol === "rustdesk" ? d.deviceId : undefined),
                      });
                      return (
                        <div key={`empty-desk-${d.deviceId}`} className="empty-desk-host-row">
                          <div className="empty-desk-host-meta">
                            <strong>{d.alias || d.fleetNodeId || d.deviceId}</strong>
                            <span>{[siteLabel, d.hardwareSummary, d.online ? "桌面在线" : "休眠 / 离线"].filter(Boolean).join(" · ")}</span>
                          </div>
                          <div className="popover-desk-host-actions">
                            {!d.online && d.wolConfigured && (
                              <button
                                type="button"
                                className="btn btn-sm btn-subtle"
                                disabled={waking}
                                onClick={() => void handleWakeHost(wakeKey, d.alias || d.deviceId)}
                              >
                                <IconPower />
                                <span>{waking ? "唤醒中…" : "唤醒开机"}</span>
                              </button>
                            )}
                            <a className="btn btn-sm btn-subtle" href={deskHref} target="_blank" rel="noopener noreferrer">
                              远程桌面
                            </a>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
                <button type="button" className="btn btn-primary" onClick={() => void refreshHosts({ manual: true })}>
                  立即检查在线设备
                </button>
              </div>
            ) : !api && !threadSnapshot && threads.length === 0 && requests.length === 0 ? (
              <div className="empty-center">
                <h2>
                  {connectionState === "connecting" || connectionState === "reconnecting"
                    ? `正在与 ${activeHost.name} 建立安全加密连接…`
                    : `${activeHost.name} 暂未连接`}
                </h2>
                {activeHost.desk && (activeHost.desk.site || activeHost.desk.hardwareSummary) && (
                  <p className="empty-host-meta">
                    {[formatSiteLabel(activeHost.desk.site), activeHost.desk.hardwareSummary].filter(Boolean).join(" · ")}
                  </p>
                )}
                {wakeFeedback && (
                  <div className={wakeFeedback.isError ? "error-banner" : "wake-status-banner"} role="status">
                    <span>{wakeFeedback.message}</span>
                  </div>
                )}
                {hostError && (
                  <div className={showEntitlementBannerCta ? "error-banner error-banner-with-action" : "error-banner"} role="alert">
                    <span>{hostError}</span>
                    {showEntitlementBannerCta && (
                      <a className="btn btn-sm btn-subtle" href={cloudPortalUrl} target="_blank" rel="noopener noreferrer">
                        前往 OPL Cloud 开通服务
                      </a>
                    )}
                  </div>
                )}
                {connectionState !== "connecting" && (
                  <div className="empty-center-actions">
                    {!activeHost.online && activeHost.desk?.wolConfigured && (
                      <button
                        type="button"
                        className="btn btn-subtle"
                        disabled={Boolean(wakingHostKeys[activeHost.desk.fleetNodeId || activeHost.desk.deviceId || activeHost.deviceId])}
                        onClick={() => void handleWakeHost(activeHost.desk?.fleetNodeId || activeHost.desk?.deviceId || activeHost.deviceId, activeHostLabel || activeHost.name)}
                      >
                        <IconPower />
                        <span>{wakingHostKeys[activeHost.desk.fleetNodeId || activeHost.desk.deviceId || activeHost.deviceId] ? "唤醒中…" : "唤醒开机"}</span>
                      </button>
                    )}
                    <button type="button" className="btn btn-primary" onClick={handleReconnect}>
                      <IconRefresh />
                      <span>重新连接</span>
                    </button>
                  </div>
                )}
              </div>
            ) : showWelcomeHero ? (
              <Suspense fallback={null}>
                <RemoteCockpit
                  activeHostId={selectedHostId}
                  activeHostLabel={activeHostLabel}
                  activeHostPlatform={activeHostPlatform.kind}
                  connectedHostsCount={Array.from(hostCacheRef.current.keys()).filter(id => hosts.some(h => h.deviceId === id && h.online)).length || (activeHost.online ? 1 : 0)}
                  onlineHostsCount={hosts.filter(h => h.online).length}
                  effectiveWorkspaceName={effectiveWorkspaceName}
                  activeHarness={activeHarness}
                  connectionState={connectionState}
                  summary={cockpitSummary}
                  hostError={hostError}
                  onReconnect={handleReconnect}
                  onSelectPending={jumpToPendingItem}
                  onOpenThread={openThreadForHost}
                  composerNode={cockpitComposer}
                />
              </Suspense>
            ) : !threadSnapshot ? (
              <div className="empty-center">
                {hostError && (
                  <div className={showEntitlementBannerCta ? "error-banner error-banner-with-action" : "error-banner"} role="alert">
                    <span>{hostError}</span>
                    {showEntitlementBannerCta && (
                      <a className="btn btn-sm btn-subtle" href={cloudPortalUrl} target="_blank" rel="noopener noreferrer">
                        前往 OPL Cloud 开通服务
                      </a>
                    )}
                  </div>
                )}
                <h2>{loadingThread ? "正在同步对话内容…" : selectedThreadId && !api ? "此对话正文暂未缓存" : "从左侧项目选择对话"}</h2>
                <p>
                  {selectedThreadId && !api
                    ? "当前处于离线或重连状态；等待设备恢复连接后将自动同步此对话记录。"
                    : "按项目目录收拢历史记录，点击新建对话即可在该设备上发起新任务。"}
                </p>
                {selectedThreadId && !api && (
                  <button type="button" className="btn btn-primary" onClick={handleReconnect}>
                    <IconRefresh />
                    <span>立即重连同步</span>
                  </button>
                )}
              </div>
            ) : (
              <div className="messages-column">
                {hostError && (
                  <div className={showEntitlementBannerCta ? "error-banner error-banner-with-action" : "error-banner"} role="alert">
                    <span>{hostError}</span>
                    {showEntitlementBannerCta && (
                      <a className="btn btn-sm btn-subtle" href={cloudPortalUrl} target="_blank" rel="noopener noreferrer">
                        前往 OPL Cloud 开通服务
                      </a>
                    )}
                  </div>
                )}
                {lockedConflict && lockedConflict.hostId === selectedHostId && lockedConflict.threadId === threadSnapshot.id && (
                  <div className="lock-conflict-banner" role="alert">
                    <div className="lock-conflict-head">
                      <div className="lock-conflict-title">该对话正在其他设备或桌面窗口打开</div>
                      <button
                        type="button"
                        className="icon-btn"
                        aria-label="关闭占用提示"
                        onClick={() => setLockedConflict(null)}
                      >
                        <IconX />
                      </button>
                    </div>
                    <div className="lock-conflict-desc">
                      草稿与附件已安全保留。你可以在关闭另一端窗口后点击重试，或直接分叉出新分支继续对话。
                    </div>
                    <div className="lock-conflict-actions">
                      <button
                        type="button"
                        className="btn btn-sm"
                        disabled={submitting || composerDisabled}
                        onClick={() => void handleSend()}
                      >
                        重试发送
                      </button>
                      {canForkLockedThread(threadSnapshot, bootstrap?.capabilities) && (
                        <button
                          type="button"
                          className="btn btn-sm btn-primary"
                          disabled={submitting || composerDisabled}
                          onClick={() => void handleSend({ forkLockedThread: true })}
                        >
                          分叉新分支并发送
                        </button>
                      )}
                    </div>
                  </div>
                )}

                {threadSnapshot.hasOlderTurns && (
                  <div className="older-bar">
                    <button type="button" className="btn btn-sm" disabled={loadingOlder} onClick={() => void loadOlder()}>
                      {loadingOlder ? "正在载入…" : "加载更早的消息"}
                    </button>
                  </div>
                )}

                {threadSnapshot.turns.map(turn => (
                  <TurnRow
                    key={turn.id}
                    turn={turn}
                    expandingId={expandingItemId}
                    onExpandItem={(turnId, itemId) => { void expandItem(turnId, itemId); }}
                  />
                ))}

                {(threadSnapshot.artifactsSummary?.length ?? 0) > 0 && (
                  <button
                    type="button"
                    className="artifacts-inline-bar"
                    onClick={() => openInspectorTab("artifacts")}
                  >
                    <span className="artifacts-inline-left">
                      <IconFile className="file-icon" />
                      <span>本次对话涉及 {threadSnapshot.artifactsSummary!.length} 个工作区文件</span>
                    </span>
                    <span className="artifacts-inline-cta">查看产出物 →</span>
                  </button>
                )}

                {currentRequests.map(req => {
                  const info = describePendingRequest(req);
                  return (
                    <button
                      key={String(req.id)}
                      type="button"
                      className="request-banner"
                      onClick={() => setActiveRequest(req)}
                    >
                      <div>
                        <strong>{info.title}</strong>
                        <div className="conv-subtitle">{info.summary}</div>
                      </div>
                      <span className="badge badge-amber">点击处理 →</span>
                    </button>
                  );
                })}
              </div>
            )}
          </div>

          {threadSnapshot && !isAtBottom && (
            <button
              ref={jumpBottomBtnRef}
              type="button"
              className="jump-bottom-btn"
              onFocus={() => { jumpBtnFocusedRef.current = true; }}
              onBlur={() => { jumpBtnFocusedRef.current = false; }}
              onClick={() => {
                scrollToBottom("smooth");
                messagesScrollRef.current?.focus({ preventScroll: true });
              }}
            >
              <IconArrowDown />
              <span>{unseenUpdates ? "有新回复 · 回到底部" : "回到最新消息"}</span>
            </button>
          )}
        </div>

        {threadSnapshot && (
          <div className="composer-dock">
            <Composer
              mode="docked"
              isReadOnlyThread={isReadOnlyThread}
              agyCliOnline={agyCliOnline}
              isNewThread={false}
              harnesses={harnesses}
              activeHarness={activeHarness}
              newHarnessId={newHarnessId}
              onSelectNewHarness={handleSelectComposerHarness}
              models={activeModels}
              modelsLoading={activeModelsLoading}
              selectedModel={selectedModel}
              onSelectModel={handleSelectModel}
              selectedEffort={selectedEffort}
              onSelectEffort={handleSelectEffort}
              draft={draft}
              onDraftChange={handleDraftChange}
              phoneContexts={phoneContexts}
              onRemovePhoneContext={handleRemovePhoneContext}
              activeTurnRunning={activeTurnRunning}
              submitting={submitting}
              sendingHint={showSendingHint}
              disabled={composerDisabled}
              disconnectedNotice={disconnectedComposerNotice}
              onReconnect={handleReconnect}
              onSend={() => void handleSend()}
              onInterrupt={() => void handleInterrupt()}
              onHandoff={() => void handleHandoff()}
              attachments={attachments}
              onAddAttachments={handleAddAttachments}
              onRemoveAttachment={handleRemoveAttachment}
            />
          </div>
        )}
      </main>

      <Suspense fallback={null}>
        <WorkspaceInspector
          asideRef={inspectorRef}
          open={inspectorOpen && Boolean(threadSnapshot)}
          api={api}
          threadId={threadSnapshot?.id ?? null}
          harnessId={threadSnapshot?.harnessId}
          artifacts={threadSnapshot?.artifactsSummary ?? []}
          activeTab={inspectorTab}
          onTabChange={setInspectorTab}
          onClose={() => setInspectorOpen(false)}
        />

        <ApprovalDialog
          api={api}
          request={activeRequest}
          thread={threadSnapshot}
          syncingThread={loadingThread}
          hostLabel={activeRequestContext.hostLabel}
          threadTitle={activeRequestContext.threadTitle}
          onExpandTruncatedItem={expandItem}
          onReloadChanges={() => {
            if (api && selectedHostId && threadSnapshot) {
              void refreshActiveTail(api, selectedHostId, threadSnapshot.id);
            }
          }}
          onClose={() => setActiveRequest(null)}
          onResponded={id => {
            setRequests(prev => prev.filter(r => r.id !== id));
            if (selectedHostId) {
              const cached = ensureHostCache(selectedHostId);
              cached.requests = cached.requests.filter(r => r.id !== id);
              bumpCacheVersion();
            }
          }}
        />
      </Suspense>
      <RenameThreadDialog
        open={renamingThread !== null}
        initialName={renamingThread ? threadDisplayInfo(renamingThread).title : ""}
        busy={renamingBusy}
        error={renameError}
        onCancel={() => setRenamingThread(null)}
        onConfirm={nextName => void handleConfirmRename(nextName)}
      />
      <ConfirmActionDialog
        open={pendingConfirmation !== null}
        title={pendingConfirmation?.kind === "archive"
          ? pendingConfirmation.item.archived ? "恢复对话" : "归档对话"
          : "清零中转流量统计"}
        description={pendingConfirmation?.kind === "archive"
          ? pendingConfirmation.item.archived
            ? "将这段对话恢复到最近列表。"
            : "这段对话会移入归档列表，文件和内容仍保留在原设备上。"
          : "清除当前浏览器保存的累计中转流量记录。"}
        confirmLabel={pendingConfirmation?.kind === "archive"
          ? pendingConfirmation.item.archived ? "恢复对话" : "归档对话"
          : "清零累计"}
        confirmStyle={pendingConfirmation?.kind === "reset-relay-usage" ? "danger" : "primary"}
        onCancel={() => setPendingConfirmation(null)}
        onConfirm={confirmPendingAction}
      />
      <Suspense fallback={null}>
        <DesktopConnectDialog
          open={desktopDialogOpen}
          hostLabel={activeHostLabel}
          loading={desktopLoading}
          configuring={desktopConfiguring}
          error={desktopError}
          configureNotice={desktopNotice}
          desktopSupported={desktopBridgeSupported}
          autoConfigureSupported={desktopAutoConfigureSupported}
          hostConnected={Boolean(api && activeHostOnline && connectionState === "connected")}
          info={desktopInfo}
          onClose={handleCloseDesktopDialog}
          onRetry={() => void loadDesktopInfo()}
          onAutoConfigure={opts => void handleAutoConfigureDesktop(opts)}
          onOpenDeskLaunch={handleOpenDeskLaunch}
        />
        <AccountSummaryDialog
          open={accountDialogOpen}
          email={accountEmail}
          accountSummary={accountSummary}
          activeHostLabel={activeHostLabel}
          connectionSummary={connectionSummaryLabel}
          onClose={() => setAccountDialogOpen(false)}
          onOpenSettings={() => setSettingsDialogOpen(true)}
          onLogout={() => void handleLogout()}
        />
        <LinkSettingsDialog
          open={settingsDialogOpen}
          email={accountEmail}
          relayOrigin={accountSummary?.relayOrigin || accountSummary?.origins.link || buildOplProductUrl("link")}
          activeHostLabel={activeHostLabel}
          connectionSummary={connectionSummaryLabel}
          cumulativeRelayBytes={cumulativeRelayBytes}
          onResetRelayUsage={handleResetCumulativeRelay}
          onClose={() => setSettingsDialogOpen(false)}
        />
      </Suspense>
    </div>
  );
}
