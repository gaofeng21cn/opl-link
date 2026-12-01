import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import {
  BrowserSession, LinkAPI, type AccountHostSummary, type BootstrapResponse, type Fields,
  type HarnessDescriptor, type OwnerEvent, type PendingServerRequest, type ThreadItem, type ThreadSnapshot,
  type ThreadSummary, type ThreadTurn, type TransportStats,
} from "./protocol/index.ts";
import { ApprovalDialog } from "./components/ApprovalDialog.tsx";
import { ConfirmActionDialog } from "./components/ConfirmActionDialog.tsx";
import { Composer, type ProjectDirectoryOption } from "./components/Composer.tsx";
import {
  IconArchive, IconCheck, IconChevronDown, IconChevronRight, IconFolder, IconFolderOpen, IconInbox, IconLogOut,
  IconMenu, IconMonitor, IconPanelRight, IconPencil, IconPlus, IconRefresh, IconSearch, IconShieldLock, IconSparkles,
  IconSquarePen, IconX,
} from "./components/Icons.tsx";
import { MarkdownView } from "./components/MarkdownView.tsx";
import { RenameThreadDialog } from "./components/RenameThreadDialog.tsx";
import { SignInView } from "./components/SignInView.tsx";
import { WorkspaceInspector } from "./components/WorkspaceInspector.tsx";
import {
  canArchiveThread, canRenameThread, describeProcessItem, disambiguateHostLabel, extractText, formatHarnessShortName,
  formatRelativeTime, groupThreads, groupTurnItems, harnessFilterOptions, hostsEquivalent, matchesHarnessFilter,
  normalizeDisplayHosts, normalizeModels, pickPreferredHost, prependOlderTurns, readCumulativeRelayBytes,
  resolveEffortChoices, sanitizeDisplayText, supportsHarnessModels, syncNewHarnessWithFilter, threadDisplayInfo,
  threadSourceBadge, writeCumulativeRelayBytes, type ModelChoice,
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

  return (
    <div className="turn-block">
      {segments.map(seg => {
        if (seg.kind === "user") {
          return (
            <div key={seg.id} className="msg-user">
              {extractText(seg.item)}
            </div>
          );
        }
        if (seg.kind === "assistant") {
          const text = extractText(seg.item);
          return text ? (
            <div key={seg.id} className="msg-assistant">
              <MarkdownView text={text} />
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
    </div>
  );
}

function defaultWritableHarness(harnesses: HarnessDescriptor[]): string {
  return harnesses.find(h => h.online && h.mode === "readwrite")?.id ?? harnesses[0]?.id ?? "codex";
}

type ConnectionState = "idle" | "connecting" | "connected" | "reconnecting" | "offline";

interface HostCacheEntry {
  bootstrap: BootstrapResponse | null;
  recentThreads: ThreadSummary[];
  archivedThreads: ThreadSummary[];
  models: ModelChoice[];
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
    models: [],
    requests: [],
    selectedThreadId: null,
    threadSnapshot: null,
    snapshots: new Map(),
  };
}

function connectionStatusText(state: ConnectionState, hasCachedData: boolean): { label: string; tone: "neutral" | "amber" } | null {
  switch (state) {
    case "connected":
      return null;
    case "connecting":
      return { label: hasCachedData ? "正在重连…" : "正在握手…", tone: "neutral" };
    case "reconnecting":
      return { label: hasCachedData ? "重连中 · 已保留缓存" : "正在重连…", tone: "amber" };
    case "offline":
      return { label: hasCachedData ? "电脑已离线 · 缓存" : "电脑离线", tone: "amber" };
    default:
      return { label: "未连接", tone: "neutral" };
  }
}

function transportLabel(mode: TransportStats["mode"]): string {
  switch (mode) {
    case "lan": return "局域网直连";
    case "p2p": return "互联网直连";
    case "turn": return "TURN 中继";
    default: return "中转";
  }
}

const MAX_ATTACHMENT_COUNT = 5;
const MAX_ATTACHMENT_BYTES = 10 * 1024 * 1024;

function formatByteCount(value: number): string {
  if (value < 1024) return `${value} B`;
  if (value < 1024 * 1024) return `${(value / 1024).toFixed(value < 10 * 1024 ? 1 : 0)} KB`;
  return `${(value / (1024 * 1024)).toFixed(value < 10 * 1024 * 1024 ? 1 : 0)} MB`;
}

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
  if (!sessionRef.current) sessionRef.current = new BrowserSession();
  const session = sessionRef.current;

  const hostPopId = useId();
  const hostPopRef = useRef<HTMLDivElement | null>(null);

  const [checkingAuth, setCheckingAuth] = useState(true);
  const [accountEmail, setAccountEmail] = useState<string | null>(null);
  const [hosts, setHosts] = useState<AccountHostSummary[]>([]);
  const [selectedHostId, setSelectedHostId] = useState<string | null>(null);

  const [api, setApi] = useState<LinkAPI | null>(null);
  const [transportStats, setTransportStats] = useState<TransportStats | null>(null);
  const [cumulativeRelayBytes, setCumulativeRelayBytes] = useState<number>(() => readCumulativeRelayBytes());
  const [archivingThreadId, setArchivingThreadId] = useState<string | null>(null);
  const [connectionState, setConnectionState] = useState<ConnectionState>("idle");
  const [bootstrap, setBootstrap] = useState<BootstrapResponse | null>(null);
  const [threads, setThreads] = useState<ThreadSummary[]>([]);
  const [models, setModels] = useState<ModelChoice[]>([]);
  const [requests, setRequests] = useState<PendingServerRequest[]>([]);

  const [showArchived, setShowArchived] = useState(false);
  const [collapsedGroups, setCollapsedGroups] = useState<Record<string, boolean>>({});
  const [harnessFilter, setHarnessFilter] = useState<string>("all");
  const [searchTerm, setSearchTerm] = useState("");
  const [selectedThreadId, setSelectedThreadId] = useState<string | null>(null);
  const [threadSnapshot, setThreadSnapshot] = useState<ThreadSnapshot | null>(null);
  const [loadingThread, setLoadingThread] = useState(false);
  const [loadingOlder, setLoadingOlder] = useState(false);
  const [expandingItemId, setExpandingItemId] = useState<string | null>(null);

  const [draft, setDraft] = useState("");
  const [newHarnessId, setNewHarnessId] = useState("codex");
  const [newThreadCwd, setNewThreadCwd] = useState("");
  const [attachments, setAttachments] = useState<File[]>([]);
  const [selectedModel, setSelectedModel] = useState("");
  const [selectedEffort, setSelectedEffort] = useState("");
  const [submitting, setSubmitting] = useState(false);

  const [activeRequest, setActiveRequest] = useState<PendingServerRequest | null>(null);
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [inspectorOpen, setInspectorOpen] = useState(false);
  const [hostError, setHostError] = useState<string | null>(null);
  const [renamingThread, setRenamingThread] = useState<ThreadSummary | null>(null);
  const [renamingBusy, setRenamingBusy] = useState(false);
  const [renameError, setRenameError] = useState<string | null>(null);
  const [pendingConfirmation, setPendingConfirmation] = useState<
    | { kind: "archive"; api: LinkAPI; hostId: string; item: ThreadSummary }
    | { kind: "reset-relay-usage" }
    | null
  >(null);

  const selectedThreadRef = useRef<string | null>(null);
  const snapshotRef = useRef<ThreadSnapshot | null>(null);
  const apiRef = useRef<LinkAPI | null>(null);
  const showArchivedRef = useRef(false);
  const selectedHostIdRef = useRef<string | null>(null);
  const hostCacheRef = useRef(new Map<string, HostCacheEntry>());
  const lastSessionRelayBytesRef = useRef(0);
  selectedThreadRef.current = selectedThreadId;
  snapshotRef.current = threadSnapshot;
  apiRef.current = api;
  showArchivedRef.current = showArchived;
  selectedHostIdRef.current = selectedHostId;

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

  useEffect(() => {
    let active = true;
    void session.checkSession()
      .then(res => {
        if (!active) return;
        if (res.signedIn) setAccountEmail(res.email);
      })
      .catch(() => {})
      .finally(() => { if (active) setCheckingAuth(false); });
    return () => { active = false; };
  }, [session]);

  const refreshHosts = useCallback(async () => {
    try {
      const directory = await session.fetchHosts();
      const displayHosts = normalizeDisplayHosts(directory.items);
      setHosts(prev => (hostsEquivalent(prev, displayHosts) ? prev : displayHosts));
      setSelectedHostId(prev => pickPreferredHost(displayHosts, prev));
    } catch (err) {
      setHostError(err instanceof Error ? err.message : "读取电脑目录失败");
    }
  }, [session]);

  useEffect(() => {
    if (!accountEmail) {
      hostCacheRef.current.clear();
      setHosts([]);
      setSelectedHostId(null);
      setApi(null);
      setConnectionState("idle");
      return;
    }
    void refreshHosts();
    const timer = setInterval(() => { void refreshHosts(); }, 15_000);
    return () => clearInterval(timer);
  }, [accountEmail, refreshHosts]);

  const refreshDirectoryAndRequests = useCallback(async (client: LinkAPI, hostId: string, archived = showArchivedRef.current) => {
    const [listRes, reqRes] = await Promise.all([
      client.listThreads({ limit: 150, archived }),
      client.listPendingRequests().catch(() => []),
    ]);
    const list = Array.isArray(listRes?.data) ? listRes.data : [];
    const reqs = Array.isArray(reqRes) ? reqRes : [];
    const cached = ensureHostCache(hostId);
    if (archived) cached.archivedThreads = list;
    else cached.recentThreads = list;
    cached.requests = reqs;
    if (selectedHostIdRef.current !== hostId) return;
    if (showArchivedRef.current === archived) setThreads(list);
    setRequests(reqs);
  }, [ensureHostCache]);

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
    const merged = computeMerged(cached.snapshots.get(threadId) ?? (current?.id === threadId ? current : null));
    cached.snapshots.set(threadId, merged);
    if (cached.selectedThreadId === threadId) cached.threadSnapshot = merged;
    if (selectedHostIdRef.current === hostId && selectedThreadRef.current === threadId) {
      setThreadSnapshot(merged);
    }
  }, [ensureHostCache]);

  // Hydrate displayed state from per-host memory cache ONLY when switching host
  useEffect(() => {
    if (!accountEmail || !selectedHostId) {
      setBootstrap(null);
      setThreads([]);
      setModels([]);
      setRequests([]);
      setSelectedThreadId(null);
      setThreadSnapshot(null);
      setHostError(null);
      return;
    }
    const cached = ensureHostCache(selectedHostId);
    setBootstrap(cached.bootstrap);
    setThreads(showArchivedRef.current ? cached.archivedThreads : cached.recentThreads);
    setModels(cached.models);
    setRequests(cached.requests);
    setSelectedThreadId(cached.selectedThreadId);
    setThreadSnapshot(cached.threadSnapshot);
    setNewThreadCwd("");
    setAttachments([]);
    setHostError(null);
  }, [accountEmail, selectedHostId, ensureHostCache]);

  const activeHost = hosts.find(h => h.deviceId === selectedHostId) ?? null;
  const activeHostOnline = activeHost?.online ?? false;
  const activeHostName = activeHost?.name ?? "";

  // Connect selected online host over direct browser WSS + Noise IK without wiping cached UI
  useEffect(() => {
    setApi(null);
    if (!accountEmail || !selectedHostId) {
      setConnectionState("idle");
      return;
    }
    if (!activeHostOnline) {
      setConnectionState("offline");
      setHostError(`${activeHostName || "电脑"}当前离线`);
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
      }, 450);
    };

    setConnectionState("connecting");
    setHostError(null);
    void (async () => {
      try {
        const client = await session.connectHost(hostId);
        if (cancelled) return;
        setApi(client);
        const boot = await client.bootstrap();
        if (cancelled) return;
        const cached = ensureHostCache(hostId);
        cached.bootstrap = boot;
        setBootstrap(boot);
        setNewHarnessId(defaultWritableHarness(boot.harnesses));
        await refreshDirectoryAndRequests(client, hostId, showArchivedRef.current);
        if (cancelled) return;
        setConnectionState("connected");

        void client.listModels().then(raw => {
          if (cancelled) return;
          const normalized = normalizeModels(raw);
          ensureHostCache(hostId).models = normalized;
          setModels(normalized);
        }).catch(() => {});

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
            if (evThreadId && evThreadId === selectedThreadRef.current) {
              scheduleTailRefresh(client, evThreadId);
            }
            if (["turn/completed", "turn/started", "thread/started", "thread/name/updated", "thread/archived", "thread/unarchived"].includes(event.method)) {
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
            setHostError(err instanceof Error ? `${err.message}（重连中，已保留缓存内容）` : "实时事件连接中断（重连中）");
          },
          abort.signal,
          {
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
          setHostError(err instanceof Error ? err.message : "连接电脑失败");
        }
      }
    })();

    return () => {
      cancelled = true;
      abort.abort();
      if (tailTimer) clearTimeout(tailTimer);
      if (dirTimer) clearTimeout(dirTimer);
    };
  }, [accountEmail, selectedHostId, activeHostOnline, activeHostName, session, ensureHostCache, refreshActiveTail, refreshDirectoryAndRequests]);

  const harnesses = bootstrap?.harnesses ?? [];
  const harnessFilterEntries = useMemo(() => harnessFilterOptions(harnesses), [harnesses]);

  useEffect(() => {
    if (!accountEmail) {
      setTransportStats(null);
      return;
    }
    let active = true;
    const refresh = () => {
      if (!active) return;
      const next = session.transportStats(selectedHostId ?? undefined);
      const nextDisplay = next.state === "idle" ? null : next;
      setTransportStats(prev => {
        if (prev === nextDisplay) return prev;
        if (!prev || !nextDisplay) return nextDisplay;
        if (
          prev.state === nextDisplay.state
          && prev.mode === nextDisplay.mode
          && prev.connectedAt === nextDisplay.connectedAt
          && prev.connectionSentBytes === nextDisplay.connectionSentBytes
          && prev.connectionReceivedBytes === nextDisplay.connectionReceivedBytes
          && prev.connectionRelayBytes === nextDisplay.connectionRelayBytes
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
    const timer = setInterval(refresh, 1000);
    return () => {
      active = false;
      unsubscribe();
      clearInterval(timer);
    };
  }, [accountEmail, session, selectedHostId, api]);

  const activeHarness: HarnessDescriptor | null = useMemo(() => {
    if (threadSnapshot) {
      return harnesses.find(h => h.id === threadSnapshot.harnessId) ?? {
        id: threadSnapshot.harnessId,
        kind: threadSnapshot.harnessKind,
        name: threadSnapshot.harnessName,
        mode: threadSnapshot.readOnly ? "readonly" : "readwrite",
        online: true,
        capabilities: threadSnapshot.harnessKind === "codex" && !threadSnapshot.readOnly ? ["readCodexModels"] : [],
      };
    }
    return harnesses.find(h => h.id === newHarnessId)
      ?? harnesses.find(h => h.online && h.mode === "readwrite")
      ?? null;
  }, [harnesses, newHarnessId, threadSnapshot]);

  const canPickModels = supportsHarnessModels(activeHarness);

  const handleSelectModel = useCallback((nextModel: string) => {
    setSelectedModel(nextModel);
    const nextEfforts = resolveEffortChoices(models, nextModel).efforts;
    setSelectedEffort(prev => (prev && nextEfforts.some(e => e.value === prev) ? prev : ""));
  }, [models]);

  const openThread = useCallback(async (summary: ThreadSummary) => {
    const hostId = selectedHostIdRef.current;
    const cached = hostId ? ensureHostCache(hostId) : undefined;
    const cachedSnap = cached?.snapshots.get(summary.id) ?? null;
    if (cached) {
      cached.selectedThreadId = summary.id;
      cached.threadSnapshot = cachedSnap;
    }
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
        cached.snapshots.set(summary.id, snap);
        if (cached.selectedThreadId === summary.id) cached.threadSnapshot = snap;
      }
      if (selectedHostIdRef.current === hostId && selectedThreadRef.current === summary.id) {
        setThreadSnapshot(snap);
      }
    } catch (err) {
      setHostError(err instanceof Error ? err.message : "读取对话失败");
    } finally {
      setLoadingThread(false);
    }
  }, [ensureHostCache]);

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
        const merged = prependOlderTurns(current, older);
        if (hostId) {
          const cached = ensureHostCache(hostId);
          cached.snapshots.set(current.id, merged);
          if (cached.selectedThreadId === current.id) cached.threadSnapshot = merged;
        }
        setThreadSnapshot(merged);
      }
    } catch (err) {
      setHostError(err instanceof Error ? err.message : "加载更早消息失败");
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
          cached.snapshots.set(current.id, next);
          if (cached.selectedThreadId === current.id) cached.threadSnapshot = next;
        }
        return next;
      });
    } catch (err) {
      setHostError(err instanceof Error ? err.message : "展开完整内容失败");
    } finally {
      setExpandingItemId(null);
    }
  }, [ensureHostCache]);

  const handleToggleArchived = async () => {
    const nextArchived = !showArchived;
    setShowArchived(nextArchived);
    const hostId = selectedHostIdRef.current;
    const client = apiRef.current;
    if (hostId) {
      const cached = ensureHostCache(hostId);
      setThreads(nextArchived ? cached.archivedThreads : cached.recentThreads);
    }
    if (client && hostId) {
      await refreshDirectoryAndRequests(client, hostId, nextArchived).catch(err => {
        setHostError(err instanceof Error ? err.message : "切换列表失败");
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
      if (selectedThreadRef.current === item.id) {
        const cached = ensureHostCache(hostId);
        cached.selectedThreadId = null;
        cached.threadSnapshot = null;
        setSelectedThreadId(null);
        setThreadSnapshot(null);
      }
      await refreshDirectoryAndRequests(client, hostId, showArchivedRef.current);
    } catch (err) {
      setHostError(err instanceof Error ? err.message : "更新归档状态失败");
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

  const handleSelectFilter = (nextId: string) => {
    setHarnessFilter(nextId);
    if (!snapshotRef.current) {
      setNewHarnessId(prev => syncNewHarnessWithFilter(nextId, harnesses, prev));
    }
  };

  const handleStartNewChat = (projectPath?: string) => {
    if (selectedHostId) {
      const cached = ensureHostCache(selectedHostId);
      cached.selectedThreadId = null;
      cached.threadSnapshot = null;
    }
    setSelectedThreadId(null);
    setThreadSnapshot(null);
    setNewThreadCwd(projectPath ?? "");
    setAttachments([]);
    setInspectorOpen(false);
    setSidebarOpen(false);
    setNewHarnessId(prev => syncNewHarnessWithFilter(harnessFilter, harnesses, prev));
  };

  const handleAddAttachments = (files: FileList) => {
    const incoming = Array.from(files);
    if (incoming.length === 0) return;
    const oversized = incoming.find(file => file.size < 1 || file.size > MAX_ATTACHMENT_BYTES);
    if (oversized) {
      setHostError(`附件「${oversized.name}」大小超出限制（需在 1 B 至 10 MB 之间）`);
      return;
    }
    setAttachments(prev => {
      const merged = [...prev, ...incoming];
      if (merged.length > MAX_ATTACHMENT_COUNT) {
        setHostError(`单次最多附加 ${MAX_ATTACHMENT_COUNT} 个文件`);
        return merged.slice(0, MAX_ATTACHMENT_COUNT);
      }
      setHostError(null);
      return merged;
    });
  };

  const handleRemoveAttachment = (index: number) => {
    setAttachments(prev => prev.filter((_, idx) => idx !== index));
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
      const snap = cached.snapshots.get(item.id);
      if (snap) {
        const updatedSnap = { ...snap, name: nextName };
        cached.snapshots.set(item.id, updatedSnap);
        if (cached.selectedThreadId === item.id) {
          cached.threadSnapshot = updatedSnap;
          setThreadSnapshot(updatedSnap);
        }
      }
      setRenamingThread(null);
      void refreshDirectoryAndRequests(client, hostId, showArchivedRef.current).catch(() => {});
    } catch (err) {
      setRenameError(err instanceof Error ? err.message : "重命名失败");
    } finally {
      setRenamingBusy(false);
    }
  };

  const handleSend = async () => {
    const client = apiRef.current;
    const text = draft.trim();
    const hostId = selectedHostIdRef.current;
    if (!client || !text || submitting || !hostId) return;
    setSubmitting(true);
    setHostError(null);
    let uploadedIds: string[] = [];
    try {
      const current = snapshotRef.current;
      const inProgress = current?.turns.find(t => t.status === "inProgress");
      const activeEffortChoices = resolveEffortChoices(models, selectedModel).efforts;
      const validEffort = selectedEffort && activeEffortChoices.some(e => e.value === selectedEffort) ? selectedEffort : "";
      const modelOptions = canPickModels
        ? {
          ...(selectedModel ? { model: selectedModel } : {}),
          ...(validEffort ? { reasoningEffort: validEffort } : {}),
        }
        : {};
      const targetHarnessId = current ? current.harnessId : (activeHarness?.id ?? newHarnessId);
      const targetCwd = newThreadCwd || bootstrap?.cwd;
      const uploaded = !(current && inProgress) && attachments.length > 0
        ? await Promise.all(attachments.map(file => client.uploadAttachment(file, {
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

      if (current && inProgress) {
        await client.steerTurn(current.id, { prompt: text, expectedTurnId: inProgress.id, harnessId: current.harnessId });
      } else if (current) {
        await client.startTurn(current.id, {
          prompt: text,
          harnessId: current.harnessId,
          ...modelOptions,
          ...attachmentRefs,
        });
      } else {
        const created = await client.startThread({
          prompt: text,
          harnessId: targetHarnessId,
          cwd: targetCwd,
          ...modelOptions,
          ...attachmentRefs,
        });
        const cached = ensureHostCache(hostId);
        cached.selectedThreadId = created.threadId;
        setSelectedThreadId(created.threadId);
        await refreshDirectoryAndRequests(client, hostId, showArchivedRef.current);
        const snap = await client.readThread(created.threadId, { slim: true, tailTurns: 15, harnessId: targetHarnessId });
        if (!snap.unchanged) {
          cached.snapshots.set(created.threadId, snap);
          cached.threadSnapshot = snap;
          setThreadSnapshot(snap);
        }
      }
      setDraft("");
      if (!inProgress) setAttachments([]);
      if (current) await refreshActiveTail(client, hostId, current.id);
    } catch (err) {
      if (uploadedIds.length > 0) {
        await Promise.allSettled(uploadedIds.map(uploadId => client.deleteUpload(uploadId)));
      }
      setHostError(err instanceof Error ? `${err.message}` : "发送失败，请刷新核对当前对话状态");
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
      setHostError(err instanceof Error ? err.message : "停止任务失败");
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
      await refreshDirectoryAndRequests(client, hostId, showArchivedRef.current);
      const snap = await client.readThread(receipt.threadId, { slim: true, tailTurns: 15, harnessId: "antigravity-cli" });
      if (!snap.unchanged) {
        cached.snapshots.set(receipt.threadId, snap);
        cached.threadSnapshot = snap;
        setThreadSnapshot(snap);
      }
    } catch (err) {
      setHostError(err instanceof Error ? err.message : "CLI 接力失败");
    } finally {
      setSubmitting(false);
    }
  };

  const handleLogout = async () => {
    try {
      await session.logout();
    } finally {
      setAccountEmail(null);
    }
  };

  const filteredThreads = useMemo(() => {
    const q = searchTerm.trim().toLowerCase();
    return threads.filter(t => {
      if (Boolean(t.archived) !== showArchived) return false;
      if (!matchesHarnessFilter(t.harnessId, harnessFilter)) return false;
      if (!q) return true;
      return t.name.toLowerCase().includes(q)
        || t.preview.toLowerCase().includes(q)
        || (t.workspace || "").toLowerCase().includes(q)
        || (typeof t.projectLabel === "string" && t.projectLabel.toLowerCase().includes(q));
    });
  }, [threads, showArchived, harnessFilter, searchTerm]);

  const groups = useMemo(() => groupThreads(filteredThreads), [filteredThreads]);
  const projectOptions = useMemo<ProjectDirectoryOption[]>(() => {
    const seen = new Set<string>();
    const options: ProjectDirectoryOption[] = [];
    const defaultCwd = bootstrap?.cwd?.replace(/\/+$/, "");
    if (defaultCwd) {
      seen.add(defaultCwd);
      options.push({ path: defaultCwd, label: `${pathBasename(defaultCwd) || defaultCwd}（默认）` });
    }
    for (const group of groupThreads(threads)) {
      if (group.isProjectless || group.isSecondary || !group.path) continue;
      const cleanPath = group.path.replace(/\/+$/, "");
      if (!cleanPath || seen.has(cleanPath)) continue;
      seen.add(cleanPath);
      options.push({ path: cleanPath, label: group.label || pathBasename(cleanPath) || cleanPath });
    }
    return options;
  }, [bootstrap?.cwd, threads]);

  const activeHostLabel = activeHost ? disambiguateHostLabel(activeHost, hosts) : "";
  const effectiveNewCwd = newThreadCwd || bootstrap?.cwd || "";
  const effectiveWorkspaceName = pathBasename(effectiveNewCwd);
  const connNotice = connectionStatusText(connectionState, threads.length > 0 || threadSnapshot !== null);
  const currentRequests = requests.filter(r => !selectedThreadId || r.params.threadId === selectedThreadId || !r.params.threadId);
  const activeTurnRunning = threadSnapshot?.turns.some(t => t.status === "inProgress") ?? false;
  const agyCliOnline = harnesses.some(h => h.id === "antigravity-cli" && h.online && h.mode === "readwrite");
  const isReadOnlyThread = threadSnapshot?.readOnly === true;
  const displayConvTitle = threadSnapshot ? (sanitizeDisplayText(threadSnapshot.name) || "未命名对话") : "新对话";
  const threadProjectName = threadSnapshot ? pathBasename(threadSnapshot.workspace || threadSnapshot.cwd) : "";
  const showWelcomeHero = Boolean(activeHost && api && !threadSnapshot && !selectedThreadId);

  if (checkingAuth) {
    return (
      <main className="auth-shell">
        <p className="conv-subtitle">正在恢复安全会话…</p>
      </main>
    );
  }

  if (!accountEmail) {
    return (
      <SignInView
        session={session}
        onSignedIn={({ email }) => {
          setAccountEmail(email);
        }}
      />
    );
  }

  return (
    <div className="workbench">
      <div
        className={`drawer-scrim${sidebarOpen || inspectorOpen ? " open" : ""}`}
        onClick={() => { setSidebarOpen(false); setInspectorOpen(false); }}
      />

      <aside className={`sidebar${sidebarOpen ? " open" : ""}`} aria-label="项目与对话目录">
        <div className="sidebar-brand-bar">
          <div className="brand-chip">
            <img src="/favicon.svg" width={20} height={20} alt="" />
            <span>OPL Link</span>
          </div>

          <button
            type="button"
            className="host-trigger"
            popoverTarget={hostPopId}
            title={activeHost ? `${activeHostLabel}（点击切换电脑）` : "选择在线电脑"}
          >
            <IconMonitor className="host-trigger-icon" />
            <span className="host-trigger-name">{activeHost ? activeHostLabel : "未发现电脑"}</span>
            {activeHost && transportStats?.state === "connected" && (
              <span className="host-trigger-path">{transportLabel(transportStats.mode)}</span>
            )}
            {activeHost && !activeHost.online && <span className="status-dot" aria-label="离线" />}
            <IconChevronDown className="host-trigger-caret" />
          </button>

          <div
            id={hostPopId}
            ref={hostPopRef}
            popover="auto"
            className="popover-panel popover-down"
          >
            <div className="popover-heading">切换在线电脑</div>
            {hosts.length === 0 ? (
              <div className="popover-empty">暂无已登记电脑</div>
            ) : (
              hosts.map(h => {
                const chosen = h.deviceId === selectedHostId;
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
                      <span className="popover-item-desc">{h.online ? "在线 · 端到端加密" : "当前离线"}</span>
                    </span>
                  </button>
                );
              })
            )}
            <hr className="popover-sep" />
            <button
              type="button"
              className="popover-item"
              onClick={() => {
                void refreshHosts();
                hidePopoverSafe(hostPopRef.current);
              }}
            >
              <span className="popover-item-check"><IconRefresh /></span>
              <span className="popover-item-body">
                <span className="popover-item-title">重新扫描在线电脑</span>
              </span>
            </button>
          </div>
        </div>

        <div className="sidebar-head">
          <div className="sidebar-primary-row">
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
              type="search"
              className="search-input"
              aria-label="搜索项目或对话"
              placeholder="搜索项目或对话…"
              value={searchTerm}
              onChange={e => setSearchTerm(e.target.value)}
            />
            {searchTerm && (
              <button
                type="button"
                className="search-clear-btn"
                aria-label="清除搜索"
                onClick={() => setSearchTerm("")}
              >
                <IconX />
              </button>
            )}
          </div>

          {harnesses.length > 0 && (
            <div className="segmented-control harness-segmented" role="group" aria-label="按引擎筛选">
              <button
                type="button"
                className={`seg-item${harnessFilter === "all" ? " active" : ""}`}
                aria-pressed={harnessFilter === "all"}
                onClick={() => handleSelectFilter("all")}
              >
                全部
              </button>
              {harnessFilterEntries.map(entry => (
                <button
                  key={entry.id}
                  type="button"
                  className={`seg-item${harnessFilter === entry.id ? " active" : ""}${entry.online ? "" : " is-offline"}`}
                  aria-pressed={harnessFilter === entry.id}
                  title={`${entry.label}${entry.mode === "readonly" ? "（只读）" : ""}${entry.online ? "" : "（离线）"}`}
                  onClick={() => handleSelectFilter(entry.id)}
                >
                  <span>{entry.label}</span>
                </button>
              ))}
            </div>
          )}
        </div>

        <div className="thread-list scroller">
          {showArchived && (
            <div className="archived-view-banner">
              <span>正在查看已归档对话</span>
              <button type="button" className="btn btn-ghost btn-sm" onClick={() => void handleToggleArchived()}>
                返回最近
              </button>
            </div>
          )}
          {groups.length === 0 ? (
            <p className="sidebar-empty">
              {activeHost ? (activeHost.online ? "暂无符合条件的项目或对话" : "选中电脑当前离线") : "请先在电脑启动 OPL Link"}
            </p>
          ) : (
            groups.map(group => {
              const collapsed = Boolean(collapsedGroups[group.key]);
              const sectionClass = `group-section${group.isProjectless ? " is-projectless" : ""}${group.isSecondary ? " is-secondary" : ""}`;
              return (
                <section key={group.key} className={sectionClass}>
                  <div className="group-header-row">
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
                      <span className="group-count tabular">{group.items.length}</span>
                    </button>
                    {!group.isProjectless && !group.isSecondary && group.path && (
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
                        const sourceBadge = threadSourceBadge(item, harnessFilter);
                        return (
                          <div
                            key={`${item.harnessId}:${item.id}`}
                            className={`thread-row${selected ? " selected" : ""}`}
                          >
                            <button
                              type="button"
                              className={`thread-item${selected ? " selected" : ""}`}
                              title={display.preview ? `${display.title}\n${display.preview}` : display.title}
                              onClick={() => void openThread(item)}
                            >
                              <span className="thread-item-name">{display.title}</span>
                              <span className="thread-item-trailing">
                                {sourceBadge && <span className="thread-source-badge">{sourceBadge}</span>}
                                {item.status?.type === "active" && <span className="status-dot running" aria-label="运行中" />}
                                <span className="thread-item-time tabular">{formatRelativeTime(item.updatedAt)}</span>
                              </span>
                            </button>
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
          <div className="sidebar-user" title={`${accountEmail} · Noise IK 端到端加密`}>
            <IconShieldLock className="muted-icon" />
            <span className="sidebar-user-email">{accountEmail}</span>
          </div>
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

      <main className="main-pane">
        <header className="stage-header">
          <div className="stage-header-left">
            <button
              type="button"
              className="icon-btn mobile-only"
              aria-label="打开项目与对话目录"
              onClick={() => { setSidebarOpen(v => !v); setInspectorOpen(false); }}
            >
              <IconMenu />
            </button>
            <div className="conv-title-wrap">
              <h1 className="conv-title">{threadSnapshot ? displayConvTitle : activeHost ? activeHostLabel : "OPL Link"}</h1>
              <p className="conv-subtitle">
                {threadSnapshot
                  ? [
                      activeHostLabel,
                      threadProjectName,
                      (threadSourceBadge(threadSnapshot, "all") || formatHarnessShortName({ id: threadSnapshot.harnessId, name: threadSnapshot.harnessName }))
                        + (isReadOnlyThread ? "（只读）" : ""),
                    ].filter(Boolean).join(" · ")
                  : activeHost
                    ? (effectiveNewCwd ? `工作区 · ${effectiveNewCwd}` : "已准备好开始新对话")
                    : "等待电脑端 OPL Link 上线"}
              </p>
            </div>
          </div>

          <div className="stage-header-right">
            {connNotice && (
              <span className={`badge${connNotice.tone === "amber" ? " badge-amber" : ""}`}>
                {connNotice.label}
              </span>
            )}
            {connectionState === "connected" && (
              <span className="e2ee-pill" title="Noise IK 端到端加密隧道已建立">
                <IconShieldLock />
                <span className="e2ee-label">Noise E2EE</span>
              </span>
            )}
            {transportStats && transportStats.state === "connected" && (
              <button
                type="button"
                className="transport-usage"
                title="浏览器本地估算的加密中转业务字节。本次会话汇总所有电脑，累计保存在当前浏览器；不含 TLS/TCP 等协议开销，也不代表云端账单。点击可清零累计。"
                aria-label={`中转，本次会话 ${formatByteCount(transportStats.sessionRelayBytes)}，浏览器累计 ${formatByteCount(cumulativeRelayBytes)}，点击清零累计中转流量`}
                onClick={handleResetCumulativeRelay}
              >
                <strong>{transportLabel(transportStats.mode)}</strong>
                <span className="tabular">本次会话 {formatByteCount(transportStats.sessionRelayBytes)}</span>
                <span className="tabular">累计 {formatByteCount(cumulativeRelayBytes)}</span>
              </button>
            )}
            {threadSnapshot && api && selectedHostId && canRenameThread(threadSnapshot, harnesses) && (
              <button
                type="button"
                className="icon-btn"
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
            {threadSnapshot && api && selectedHostId && (
              <button
                type="button"
                className="icon-btn"
                aria-label="刷新当前对话"
                title="刷新当前对话"
                disabled={loadingThread}
                onClick={() => void refreshActiveTail(api, selectedHostId, threadSnapshot.id)}
              >
                <IconRefresh />
              </button>
            )}
            {threadSnapshot && (
              <button
                type="button"
                className={`btn btn-sm btn-subtle${inspectorOpen ? " active" : ""}`}
                aria-pressed={inspectorOpen}
                onClick={() => { setInspectorOpen(v => !v); setSidebarOpen(false); }}
              >
                <IconPanelRight />
                <span>工作区</span>
              </button>
            )}
          </div>
        </header>

        <div className="messages-scroll scroller">
          {!activeHost ? (
            <div className="empty-center">
              <h2>尚未发现可连接的电脑</h2>
              <p>在你的 Mac 或 Linux 工作站登录同一个 OPL 账号并启用 OPL Link，电脑上线后会自动出现。</p>
              <button type="button" className="btn btn-primary" onClick={() => void refreshHosts()}>
                立即检查在线电脑
              </button>
            </div>
          ) : !api && !threadSnapshot && threads.length === 0 ? (
            <div className="empty-center">
              <h2>
                {connectionState === "connecting" || connectionState === "reconnecting"
                  ? `正在与 ${activeHost.name} 建立 Noise 加密隧道…`
                  : `${activeHost.name} 暂未连接`}
              </h2>
              {hostError && <div className="error-banner">{hostError}</div>}
            </div>
          ) : showWelcomeHero ? (
            <div className="welcome-stage">
              <div className="welcome-hero">
                <div className="welcome-mark">
                  <img src="/favicon.svg" width={28} height={28} alt="" />
                </div>
                <h2 className="welcome-title">接下来，做点什么？</h2>
                <p className="welcome-subtitle">
                  {[
                    activeHostLabel,
                    effectiveWorkspaceName ? `目标目录 ${effectiveWorkspaceName}` : "",
                    activeHarness ? `当前引擎 ${activeHarness.name}` : "",
                  ].filter(Boolean).join(" · ")}
                </p>
              </div>
              {hostError && <div className="error-banner">{hostError}</div>}
              <Composer
                mode="centered"
                isReadOnlyThread={false}
                agyCliOnline={agyCliOnline}
                isNewThread
                harnesses={harnesses}
                activeHarness={activeHarness}
                newHarnessId={newHarnessId}
                onSelectNewHarness={setNewHarnessId}
                models={models}
                selectedModel={selectedModel}
                onSelectModel={handleSelectModel}
                selectedEffort={selectedEffort}
                onSelectEffort={setSelectedEffort}
                draft={draft}
                onDraftChange={setDraft}
                activeTurnRunning={false}
                submitting={submitting}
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
            </div>
          ) : !threadSnapshot ? (
            <div className="empty-center">
              {hostError && <div className="error-banner">{hostError}</div>}
              <h2>{loadingThread ? "正在同步对话内容…" : selectedThreadId && !api ? "此对话正文暂未缓存" : "从左侧项目选择对话"}</h2>
              <p>
                {selectedThreadId && !api
                  ? "当前处于离线或重连状态；等待电脑恢复连接后将自动同步此对话记录。"
                  : "按项目目录收拢历史记录，点击新建对话即可在电脑上发起新任务。"}
              </p>
            </div>
          ) : (
            <div className="messages-column">
              {hostError && <div className="error-banner">{hostError}</div>}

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

              {currentRequests.map(req => (
                <button
                  key={String(req.id)}
                  type="button"
                  className="request-banner"
                  onClick={() => setActiveRequest(req)}
                >
                  <div>
                    <strong>
                      {req.method === "item/tool/requestUserInput" ? "需要你的确认与输入" : "电脑正在等待操作审批"}
                    </strong>
                    <div className="conv-subtitle">
                      {typeof req.params.reason === "string" ? req.params.reason : req.method}
                    </div>
                  </div>
                  <span className="badge badge-amber">点击处理 →</span>
                </button>
              ))}
            </div>
          )}
        </div>

        {api && threadSnapshot && (
          <div className="composer-dock">
            <Composer
              mode="docked"
              isReadOnlyThread={isReadOnlyThread}
              agyCliOnline={agyCliOnline}
              isNewThread={false}
              harnesses={harnesses}
              activeHarness={activeHarness}
              newHarnessId={newHarnessId}
              onSelectNewHarness={setNewHarnessId}
              models={models}
              selectedModel={selectedModel}
              onSelectModel={handleSelectModel}
              selectedEffort={selectedEffort}
              onSelectEffort={setSelectedEffort}
              draft={draft}
              onDraftChange={setDraft}
              activeTurnRunning={activeTurnRunning}
              submitting={submitting}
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

      <WorkspaceInspector
        open={inspectorOpen && Boolean(threadSnapshot)}
        api={api}
        threadId={threadSnapshot?.id ?? null}
        harnessId={threadSnapshot?.harnessId}
        artifacts={threadSnapshot?.artifactsSummary ?? []}
        onClose={() => setInspectorOpen(false)}
      />

      <ApprovalDialog
        api={api}
        request={activeRequest}
        thread={threadSnapshot}
        onExpandTruncatedItem={expandItem}
        onClose={() => setActiveRequest(null)}
        onResponded={id => setRequests(prev => prev.filter(r => r.id !== id))}
      />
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
            : "这段对话会移入归档列表，文件和内容仍保留在电脑上。"
          : "清除当前浏览器保存的累计中转流量记录。"}
        confirmLabel={pendingConfirmation?.kind === "archive"
          ? pendingConfirmation.item.archived ? "恢复对话" : "归档对话"
          : "清零累计"}
        confirmStyle={pendingConfirmation?.kind === "reset-relay-usage" ? "danger" : "primary"}
        onCancel={() => setPendingConfirmation(null)}
        onConfirm={confirmPendingAction}
      />
    </div>
  );
}
