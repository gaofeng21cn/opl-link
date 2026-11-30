import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  BrowserSession, HostError, LinkAPI, type AccountHostSummary, type BootstrapResponse, type Fields,
  type HarnessDescriptor, type OwnerEvent, type PendingServerRequest, type ThreadItem, type ThreadSnapshot,
  type ThreadSummary, type ThreadTurn,
} from "./protocol/index.ts";
import { ApprovalDialog } from "./components/ApprovalDialog.tsx";
import { MarkdownView } from "./components/MarkdownView.tsx";
import { SignInView } from "./components/SignInView.tsx";
import { WorkspaceInspector } from "./components/WorkspaceInspector.tsx";
import {
  describeProcessItem, extractText, formatRelativeTime, groupThreads, hostsEquivalent, normalizeDisplayHosts,
  normalizeModels, pickPreferredHost, prependOlderTurns, sanitizeDisplayText, threadDisplayInfo, type ModelChoice,
} from "./ui-helpers.ts";

function ProcessCard({
  item,
  busy,
  onExpand,
}: {
  item: ThreadItem;
  busy: boolean;
  onExpand: () => void;
}) {
  const [open, setOpen] = useState(false);
  const info = describeProcessItem(item);
  const truncated = item.truncated === true;

  return (
    <div className="process-card">
      <button type="button" className="process-summary" onClick={() => setOpen(v => !v)}>
        <span className="process-title">
          <span className="badge">{info.badge}</span>
          <span>{info.title}</span>
        </span>
        <span className="conv-subtitle">
          {truncated ? "摘要" : item.status === "inProgress" ? "进行中" : open ? "收起" : "展开"}
        </span>
      </button>
      {open && (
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
      )}
    </div>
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
  return (
    <div className="turn-block">
      {turn.items.map(item => {
        if (item.type === "userMessage") {
          return (
            <div key={item.id} className="msg-user">
              {extractText(item)}
            </div>
          );
        }
        if (item.type === "agentMessage") {
          const text = extractText(item);
          return text ? (
            <div key={item.id} className="msg-assistant">
              <MarkdownView text={text} />
            </div>
          ) : null;
        }
        return (
          <ProcessCard
            key={item.id}
            item={item}
            busy={expandingId === item.id}
            onExpand={() => onExpandItem(turn.id, item.id)}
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

function connectionBadgeText(state: ConnectionState, hasCachedData: boolean): { label: string; tone: string } {
  switch (state) {
    case "connected": return { label: "Noise E2EE", tone: "badge-accent" };
    case "connecting": return { label: hasCachedData ? "正在重连…" : "正在握手…", tone: "badge-accent" };
    case "reconnecting": return { label: hasCachedData ? "重连中 · 缓存" : "正在重连…", tone: "badge-amber" };
    case "offline": return { label: hasCachedData ? "已离线 · 缓存" : "电脑离线", tone: "badge-amber" };
    default: return { label: "未连接", tone: "" };
  }
}

export default function App() {
  const sessionRef = useRef<BrowserSession | null>(null);
  if (!sessionRef.current) sessionRef.current = new BrowserSession();
  const session = sessionRef.current;

  const [checkingAuth, setCheckingAuth] = useState(true);
  const [accountEmail, setAccountEmail] = useState<string | null>(null);
  const [hosts, setHosts] = useState<AccountHostSummary[]>([]);
  const [selectedHostId, setSelectedHostId] = useState<string | null>(null);

  const [api, setApi] = useState<LinkAPI | null>(null);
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
  const [selectedModel, setSelectedModel] = useState("");
  const [submitting, setSubmitting] = useState(false);

  const [activeRequest, setActiveRequest] = useState<PendingServerRequest | null>(null);
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [inspectorOpen, setInspectorOpen] = useState(false);
  const [hostError, setHostError] = useState<string | null>(null);

  const selectedThreadRef = useRef<string | null>(null);
  const snapshotRef = useRef<ThreadSnapshot | null>(null);
  const apiRef = useRef<LinkAPI | null>(null);
  const showArchivedRef = useRef(false);
  const selectedHostIdRef = useRef<string | null>(null);
  const hostCacheRef = useRef(new Map<string, HostCacheEntry>());
  selectedThreadRef.current = selectedThreadId;
  snapshotRef.current = threadSnapshot;
  apiRef.current = api;
  showArchivedRef.current = showArchived;
  selectedHostIdRef.current = selectedHostId;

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
          setSelectedModel(prev => prev || normalized[0]?.id || "");
        }).catch(() => {});

        void client.openEvents(
          (event: OwnerEvent) => {
            if (cancelled) return;
            setHostError(null);
            if (event.method === "host/ready") {
              const harnesses = (event.params as Fields).harnesses;
              if (Array.isArray(harnesses)) {
                setBootstrap(prev => {
                  const next = prev ? { ...prev, harnesses: harnesses as HarnessDescriptor[] } : prev;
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
            if (["turn/completed", "turn/started", "thread/started", "thread/archived", "thread/unarchived"].includes(event.method)) {
              scheduleDirRefresh(client);
            }
          },
          err => {
            if (cancelled) return;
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

  const handleSend = async () => {
    const client = apiRef.current;
    const text = draft.trim();
    const hostId = selectedHostIdRef.current;
    if (!client || !text || submitting || !hostId) return;
    setSubmitting(true);
    setHostError(null);
    try {
      const current = snapshotRef.current;
      const inProgress = current?.turns.find(t => t.status === "inProgress");
      if (current && inProgress) {
        await client.steerTurn(current.id, { prompt: text, expectedTurnId: inProgress.id, harnessId: current.harnessId });
      } else if (current) {
        await client.startTurn(current.id, {
          prompt: text,
          harnessId: current.harnessId,
          ...(selectedModel ? { model: selectedModel } : {}),
        });
      } else {
        const created = await client.startThread({
          prompt: text,
          harnessId: newHarnessId,
          cwd: bootstrap?.cwd,
          ...(selectedModel ? { model: selectedModel } : {}),
        });
        const cached = ensureHostCache(hostId);
        cached.selectedThreadId = created.threadId;
        setSelectedThreadId(created.threadId);
        await refreshDirectoryAndRequests(client, hostId, showArchivedRef.current);
        const snap = await client.readThread(created.threadId, { slim: true, tailTurns: 15, harnessId: newHarnessId });
        if (!snap.unchanged) {
          cached.snapshots.set(created.threadId, snap);
          cached.threadSnapshot = snap;
          setThreadSnapshot(snap);
        }
      }
      setDraft("");
      if (current) await refreshActiveTail(client, hostId, current.id);
    } catch (err) {
      setHostError(err instanceof HostError ? `${err.message}` : "发送失败，请刷新核对当前对话状态");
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

  const harnesses = bootstrap?.harnesses ?? [];
  const filteredThreads = useMemo(() => {
    const q = searchTerm.trim().toLowerCase();
    return threads.filter(t => {
      if (harnessFilter !== "all" && t.harnessId !== harnessFilter) return false;
      if (!q) return true;
      return t.name.toLowerCase().includes(q) || t.preview.toLowerCase().includes(q) || (t.workspace || "").toLowerCase().includes(q);
    });
  }, [threads, harnessFilter, searchTerm]);
  const groups = useMemo(() => groupThreads(filteredThreads), [filteredThreads]);

  const statusBadge = connectionBadgeText(connectionState, threads.length > 0 || threadSnapshot !== null);
  const currentRequests = requests.filter(r => !selectedThreadId || r.params.threadId === selectedThreadId || !r.params.threadId);
  const activeTurnRunning = threadSnapshot?.turns.some(t => t.status === "inProgress") ?? false;
  const agyCliOnline = harnesses.some(h => h.id === "antigravity-cli" && h.online && h.mode === "readwrite");
  const isReadOnlyThread = threadSnapshot?.readOnly === true;
  const displayConvTitle = threadSnapshot ? (sanitizeDisplayText(threadSnapshot.name) || "未命名对话") : "新对话";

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
      <header className="topbar">
        <div className="topbar-left">
          <button
            type="button"
            className="btn btn-sm mobile-only"
            onClick={() => { setSidebarOpen(v => !v); setInspectorOpen(false); }}
          >
            目录
          </button>
          <div className="brand-chip">
            <img src="/favicon.svg" width={20} height={20} alt="" />
            <span>OPL Link</span>
          </div>
          <select
            aria-label="选择在线电脑"
            className="host-select"
            value={selectedHostId ?? ""}
            onChange={e => setSelectedHostId(e.target.value || null)}
          >
            {hosts.length === 0 ? (
              <option value="">暂无已登记电脑</option>
            ) : (
              hosts.map(h => (
                <option key={h.deviceId} value={h.deviceId}>
                  {h.name}{h.online ? " · 在线" : " · 离线"}
                </option>
              ))
            )}
          </select>
          <span className={`badge${statusBadge.tone ? ` ${statusBadge.tone}` : ""}`}>
            {statusBadge.label}
          </span>
        </div>

        <div className="topbar-right">
          <span className="conv-subtitle">{accountEmail}</span>
          <button
            type="button"
            className="btn btn-sm"
            disabled={!threadSnapshot}
            onClick={() => { setInspectorOpen(v => !v); setSidebarOpen(false); }}
          >
            工作区
          </button>
          <button type="button" className="btn btn-sm" onClick={() => void handleLogout()}>
            退出
          </button>
        </div>
      </header>

      <div className="workbench-body">
        <div
          className={`drawer-scrim${sidebarOpen || inspectorOpen ? " open" : ""}`}
          onClick={() => { setSidebarOpen(false); setInspectorOpen(false); }}
        />

        <aside className={`sidebar${sidebarOpen ? " open" : ""}`} aria-label="对话目录">
          <div className="sidebar-head">
            <div className="sidebar-actions">
              <input
                type="search"
                className="search-input"
                aria-label="搜索对话"
                placeholder="搜索对话或目录…"
                value={searchTerm}
                onChange={e => setSearchTerm(e.target.value)}
              />
              <button
                type="button"
                className="btn btn-sm"
                disabled={!activeHost}
                onClick={() => void handleToggleArchived()}
              >
                {showArchived ? "最近" : "归档"}
              </button>
              <button
                type="button"
                className="btn btn-primary btn-sm"
                disabled={!api}
                onClick={() => {
                  if (selectedHostId) {
                    const cached = ensureHostCache(selectedHostId);
                    cached.selectedThreadId = null;
                    cached.threadSnapshot = null;
                  }
                  setSelectedThreadId(null);
                  setThreadSnapshot(null);
                  setSidebarOpen(false);
                }}
              >
                + 新建
              </button>
            </div>

            {harnesses.length > 0 && (
              <div className="harness-pills">
                <button
                  type="button"
                  className={`pill${harnessFilter === "all" ? " active" : ""}`}
                  onClick={() => setHarnessFilter("all")}
                >
                  全部
                </button>
                {harnesses.map(h => (
                  <button
                    key={h.id}
                    type="button"
                    className={`pill${harnessFilter === h.id ? " active" : ""}`}
                    onClick={() => setHarnessFilter(h.id)}
                  >
                    <span className={`status-dot${h.online ? " online" : ""}`} />
                    <span>{h.name}</span>
                    {h.mode === "readonly" && <span className="conv-subtitle">只读</span>}
                  </button>
                ))}
              </div>
            )}
          </div>

          <div className="thread-list scroller">
            {groups.length === 0 ? (
              <p className="conv-subtitle">
                {activeHost ? (activeHost.online ? "暂无符合条件的对话" : "选中电脑当前离线") : "请先在电脑启动 OPL Link"}
              </p>
            ) : (
              groups.map(group => {
                const collapsed = Boolean(collapsedGroups[group.key]);
                return (
                  <section key={group.key} className="group-section">
                    <button
                      type="button"
                      className="group-toggle"
                      aria-expanded={!collapsed}
                      onClick={() => setCollapsedGroups(prev => ({ ...prev, [group.key]: !prev[group.key] }))}
                    >
                      <span className="group-toggle-main">
                        <span className="group-chevron">{collapsed ? "▸" : "▾"}</span>
                        <span className="group-name-wrap">
                          <span className="group-path" title={group.path || group.label}>{group.label}</span>
                          {group.subtitle && <span className="group-subtitle" title={group.subtitle}>{group.subtitle}</span>}
                        </span>
                      </span>
                      <span className="group-count">{group.items.length}</span>
                    </button>
                    {!collapsed && group.items.map(item => {
                      const display = threadDisplayInfo(item);
                      return (
                        <button
                          key={`${item.harnessId}:${item.id}`}
                          type="button"
                          className={`thread-item${selectedThreadId === item.id ? " selected" : ""}`}
                          onClick={() => void openThread(item)}
                        >
                          <div className="thread-item-top">
                            <span className="thread-item-name">{display.title}</span>
                            {item.status?.type === "active" && <span className="status-dot running" />}
                          </div>
                          {display.preview && <div className="thread-item-preview">{display.preview}</div>}
                          <div className="thread-item-meta">
                            <span>{item.harnessName}{item.readOnly ? " · 只读" : ""}</span>
                            <span>{formatRelativeTime(item.updatedAt)}</span>
                          </div>
                        </button>
                      );
                    })}
                  </section>
                );
              })
            )}
          </div>
        </aside>

        <main className="main-pane">
          <div className="conv-header">
            <div className="conv-title-wrap">
              <h2 className="conv-title">{displayConvTitle}</h2>
              <p className="conv-subtitle">
                {activeHost?.name ?? "未选择电脑"}
                {threadSnapshot ? ` · ${threadSnapshot.harnessName}${isReadOnlyThread ? "（只读）" : ""}` : ""}
              </p>
            </div>
            <div className="conv-actions">
              {threadSnapshot && api && selectedHostId && (
                <button
                  type="button"
                  className="btn btn-sm"
                  disabled={loadingThread}
                  onClick={() => void refreshActiveTail(api, selectedHostId, threadSnapshot.id)}
                >
                  刷新
                </button>
              )}
              <button type="button" className="btn btn-sm" onClick={() => void refreshHosts()}>
                重扫电脑
              </button>
            </div>
          </div>

          <div className="messages-scroll scroller">
            {!activeHost ? (
              <div className="empty-center">
                <h2>尚未发现可连接的电脑</h2>
                <p>在你的 Mac 或 Linux 工作站登录同一个 OPL 账号并启用 OPL Link，页面会自动刷新出现。</p>
                <button type="button" className="btn btn-primary" onClick={() => void refreshHosts()}>
                  立即检查在线电脑
                </button>
              </div>
            ) : !api && !threadSnapshot && threads.length === 0 ? (
              <div className="empty-center">
                <h2>{connectionState === "connecting" || connectionState === "reconnecting" ? `正在与 ${activeHost.name} 建立 Noise 加密隧道…` : `${activeHost.name} 暂未连接`}</h2>
                {hostError && <div className="error-banner">{hostError}</div>}
              </div>
            ) : !threadSnapshot ? (
              <div className="empty-center">
                {hostError && <div className="error-banner">{hostError}</div>}
                <h2>{loadingThread ? "正在同步对话内容…" : selectedThreadId && !api ? "此对话正文暂未缓存" : "发起新任务或从左侧选择对话"}</h2>
                <p>{selectedThreadId && !api ? "当前处于离线或重连状态；等待电脑恢复连接后将自动同步此对话记录。" : "默认启用过程瘦身、gzip 压缩与尾部轮次分页，长对话也能快速打开。"}</p>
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

          {api && (
            <div className="composer-dock">
              {isReadOnlyThread ? (
                <div className="readonly-bar">
                  <span className="conv-subtitle">当前为 Antigravity 桌面端只读会话，只可查看实时进展。</span>
                  {agyCliOnline && (
                    <button type="button" className="btn btn-primary btn-sm" disabled={submitting} onClick={() => void handleHandoff()}>
                      {submitting ? "正在接力…" : "用 Antigravity CLI 接力继续"}
                    </button>
                  )}
                </div>
              ) : (
                <div className="composer-inner">
                  <textarea
                    className="composer-textarea"
                    aria-label="输入消息"
                    placeholder={activeTurnRunning ? "任务进行中，可输入补充指令（Steer）…" : "向电脑上的引擎发送指令…（Cmd/Ctrl + Enter 发送）"}
                    value={draft}
                    onChange={e => setDraft(e.target.value)}
                    onKeyDown={e => {
                      if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
                        e.preventDefault();
                        void handleSend();
                      }
                    }}
                    disabled={submitting}
                  />
                  <div className="composer-bar">
                    <div className="composer-controls">
                      {!threadSnapshot && (
                        <select
                          aria-label="选择新建引擎"
                          className="host-select"
                          value={newHarnessId}
                          onChange={e => setNewHarnessId(e.target.value)}
                        >
                          {harnesses.filter(h => h.online && h.mode === "readwrite").map(h => (
                            <option key={h.id} value={h.id}>{h.name}</option>
                          ))}
                        </select>
                      )}
                      {models.length > 0 && (
                        <select
                          aria-label="选择模型"
                          className="host-select"
                          value={selectedModel}
                          onChange={e => setSelectedModel(e.target.value)}
                        >
                          {models.map(m => (
                            <option key={m.id} value={m.id}>{m.label}</option>
                          ))}
                        </select>
                      )}
                    </div>
                    <div className="composer-controls">
                      {activeTurnRunning && (
                        <button type="button" className="btn btn-danger btn-sm" onClick={() => void handleInterrupt()}>
                          停止当前轮次
                        </button>
                      )}
                      <button
                        type="button"
                        className="btn btn-primary btn-sm"
                        disabled={submitting || !draft.trim()}
                        onClick={() => void handleSend()}
                      >
                        {submitting ? "发送中…" : activeTurnRunning ? "补充指令" : "发送"}
                      </button>
                    </div>
                  </div>
                </div>
              )}
            </div>
          )}
        </main>

        <WorkspaceInspector
          open={inspectorOpen}
          api={api}
          threadId={threadSnapshot?.id ?? null}
          harnessId={threadSnapshot?.harnessId}
          artifacts={threadSnapshot?.artifactsSummary ?? []}
          onClose={() => setInspectorOpen(false)}
        />
      </div>

      <ApprovalDialog
        api={api}
        request={activeRequest}
        thread={threadSnapshot}
        onExpandTruncatedItem={expandItem}
        onClose={() => setActiveRequest(null)}
        onResponded={id => setRequests(prev => prev.filter(r => r.id !== id))}
      />
    </div>
  );
}
