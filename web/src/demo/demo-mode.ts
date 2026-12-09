import { LinkAPI, type EventStreamOptions } from "../protocol/link-api.ts";
import type {
  AccountHostSummary, AccountHosts, AccountSummary, BootstrapResponse, DownloadedWorkspaceFile, Fields, GitSummary,
  HandoffReceipt, HarnessDescriptor, OwnerEvent, PendingServerRequest, ReadThreadOptions, ReleaseThreadReceipt, SteerParams,
  ThreadItemResult, ThreadQuery, ThreadSnapshot, ThreadSummary, TurnParams, TurnReceipt, UnchangedThread,
  UploadedAttachment, WorkspaceEntry, WorkspaceFile, WorkspaceListing,
} from "../protocol/types.ts";

export const DEMO_ACCOUNT_EMAIL = "demo@onepersonlab.local";

export const DEMO_HOSTS: AccountHostSummary[] = [
  {
    deviceId: "demo-mac-studio",
    name: "Mac Studio · 研究主机",
    platform: "darwin",
    identityKey: "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA",
    online: true,
    lastSeenAt: null,
  },
  {
    deviceId: "demo-android-tablet",
    name: "MatePad Pro · 平板宿主",
    platform: "android",
    identityKey: "BBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB",
    online: true,
    lastSeenAt: null,
  },
];

export const DEMO_ACCOUNT_HOSTS: AccountHosts = {
  accountScope: "demo-scope",
  relayOrigin: "https://link.medopl.com",
  items: DEMO_HOSTS,
};

export const DEMO_ACCOUNT_SUMMARY: AccountSummary = {
  account: {
    actorId: "demo-user",
    email: DEMO_ACCOUNT_EMAIL,
    emailVerified: true,
    name: "OPL 离线演示账号",
    role: "owner",
  },
  oplLimits: {},
  origins: {
    cloud: "https://cloud.medopl.com",
    gateway: "https://gateway.medopl.com",
    link: "https://link.medopl.com",
    status: "https://status.medopl.com",
  },
  entitlements: {
    linkRemote: { available: true, enabled: true },
    linkRelay: { available: true, enabled: true, turnEnabled: true },
  },
  gateway: { available: true },
  cloudWorkspaces: { available: false, items: [] },
  relayOrigin: "https://link.medopl.com",
};

const DEMO_HARNESSES: Record<string, HarnessDescriptor[]> = {
  "demo-mac-studio": [
    {
      id: "codex",
      kind: "codex",
      name: "Codex",
      mode: "readwrite",
      online: true,
      capabilities: [
        "listThreads", "readThread", "readThreadItem", "startTurn", "steerTurn", "interruptTurn",
        "listPendingServerRequests", "respondToServerRequest", "readCodexModels", "listThreadWorkspace",
        "readThreadWorkspaceFile", "readThreadWorkspaceGit", "renameThread", "setArchived", "streamingDrafts",
      ],
    },
    {
      id: "claude",
      kind: "claude",
      name: "Claude Code",
      mode: "readwrite",
      online: true,
      capabilities: [
        "listThreads", "readThread", "startTurn", "listPendingServerRequests", "respondToServerRequest",
        "listThreadWorkspace", "readThreadWorkspaceFile", "setArchived",
      ],
    },
    {
      id: "antigravity-cli",
      kind: "antigravity",
      name: "Antigravity CLI",
      mode: "readwrite",
      online: true,
      capabilities: [
        "listThreads", "readThread", "startTurn", "interruptTurn", "readCodexModels",
        "listPendingServerRequests", "respondToServerRequest", "listThreadWorkspace", "readThreadWorkspaceFile",
      ],
    },
  ],
  "demo-android-tablet": [
    {
      id: "codex",
      kind: "codex",
      name: "Codex (Tablet Node)",
      mode: "readwrite",
      online: true,
      capabilities: [
        "listThreads", "readThread", "startTurn", "steerTurn", "interruptTurn",
        "listPendingServerRequests", "respondToServerRequest", "listThreadWorkspace",
        "readThreadWorkspaceFile", "readThreadWorkspaceGit",
      ],
    },
  ],
};

function makeDemoFiles(): Record<string, { content: string; binary?: boolean }> {
  return {
    "summary.md": {
      content: [
        "# 结直肠癌多组学研究汇报",
        "",
        "| 队列分组 | 样本数 | 空间转录组差异通路 | FDR |",
        "| --- | --- | --- | --- |",
        "| CMS2 | 128 | WNT / MYC 信号上调 | 0.0012 |",
        "| CMS4 | 94 | EMT / TGF-beta 富集 | 0.0004 |",
        "",
        "关键脚本文档详见 `analysis.py` 与工作区汇报 `report.pdf`。",
      ].join("\n"),
    },
    "analysis.py": {
      content: [
        "import pandas as pd",
        "",
        "def summarize_cohort(df: pd.DataFrame) -> pd.DataFrame:",
        "    return (",
        "        df.groupby(\"subtype\", as_index=False)",
        "        .agg(samples=(\"patient_id\", \"nunique\"), median_os=(\"os_months\", \"median\"))",
        "    )",
      ].join("\n"),
    },
    "report.pdf": {
      content: "%PDF-1.4\n% OPL Link Demo Workspace Report\n",
    },
    "slides-outline.md": {
      content: [
        "# 术后随访讲课幻灯片大纲",
        "",
        "1. 术后 1-2 年复查间隔（CEA + 胸腹盆增强 CT）",
        "2. 肠镜复查节点与分子残留病灶（ctDNA）评估",
        "3. 营养支持与造口护理要点",
      ].join("\n"),
    },
  };
}

function makeMacDemoData(): {
  snapshots: Map<string, ThreadSnapshot>;
  requests: PendingServerRequest[];
} {
  const now = Date.now();
  const crcThread: ThreadSnapshot = {
    id: "demo-thread-crc",
    name: "结直肠癌多组学研究汇报",
    preview: "已完成 CMS2 / CMS4 多组学富集表与 Python 统计脚本，工作区产出物已就绪。",
    cwd: "/work/crc-multiomics",
    workspace: "/work/crc-multiomics",
    createdAt: now - 3_600_000,
    updatedAt: now - 120_000,
    archived: false,
    status: { type: "idle" },
    harnessId: "codex",
    harnessKind: "codex",
    harnessName: "Codex",
    readOnly: false,
    revision: "demo-rev-1",
    totalTurns: 1,
    hasOlderTurns: false,
    oldestTurnId: "turn-crc-1",
    artifactsSummary: [
      { relativePath: "summary.md", kind: "referenced" },
      { relativePath: "analysis.py", kind: "changed" },
      { relativePath: "report.pdf", kind: "referenced" },
    ],
    turns: [
      {
        id: "turn-crc-1",
        status: "completed",
        items: [
          {
            id: "item-crc-user-1",
            type: "userMessage",
            text: "整理结直肠癌多组学差异分析汇总，并更新队列统计脚本 analysis.py。",
          },
          {
            id: "item-crc-reason-1",
            type: "reasoning",
            text: "已读取空间转录组差异矩阵及临床随访表，正在验证 FDR 阈值。",
          },
          {
            id: "item-crc-tool-1",
            type: "commandExecution",
            command: "python3 analysis.py --cohort crc-multiomics",
            output: "CMS2 n=128 (FDR=0.0012)\nCMS4 n=94  (FDR=0.0004)\nExported summary.md",
            status: "completed",
          },
          {
            id: "item-crc-assistant-1",
            type: "agentMessage",
            text: [
              "已完成 **结直肠癌多组学研究汇报** 的关键指标整理，并更新了统计脚本与产出文档：",
              "",
              "| 分子分型 | 样本量 | 核心富集通路 | 校正 FDR |",
              "| --- | --- | --- | --- |",
              "| CMS2 | 128 | WNT / MYC 信号通路 | `0.0012` |",
              "| CMS4 | 94 | EMT / TGF-beta 间质激活 | `0.0004` |",
              "",
              "核心聚合逻辑如下：",
              "",
              "```python",
              "def summarize_cohort(df):",
              "    return df.groupby(\"subtype\", as_index=False).agg(samples=(\"patient_id\", \"nunique\"))",
              "```",
              "",
              "可在右侧「工作区」面板直接查看并分享 `summary.md`、`analysis.py` 与 `report.pdf`。",
            ].join("\n"),
          },
        ],
      },
    ],
  };

  const approvalThread: ThreadSnapshot = {
    id: "demo-thread-approval",
    name: "整理项目参考材料",
    preview: "等待审批：执行文献元数据归纳脚本",
    cwd: "/work/crc-multiomics",
    workspace: "/work/crc-multiomics",
    createdAt: now - 2_400_000,
    updatedAt: now - 60_000,
    archived: false,
    status: { type: "waiting" },
    harnessId: "claude",
    harnessKind: "claude",
    harnessName: "Claude Code",
    readOnly: false,
    revision: "demo-rev-2",
    totalTurns: 1,
    hasOlderTurns: false,
    oldestTurnId: "turn-app-1",
    artifactsSummary: [{ relativePath: "summary.md", kind: "referenced" }],
    turns: [
      {
        id: "turn-app-1",
        status: "waiting",
        items: [
          {
            id: "item-app-user-1",
            type: "userMessage",
            text: "归纳 `/work/crc-multiomics` 下的文献索引并校验 DOI 完整性。",
          },
          {
            id: "item-app-assistant-1",
            type: "agentMessage",
            text: "已扫描参考书目列表，准备运行本地校验脚本生成 BibTeX 摘要；请在下方确认本次单次命令审批。",
          },
        ],
      },
    ],
  };

  const slidesThread: ThreadSnapshot = {
    id: "demo-thread-slides",
    name: "讲课幻灯片：术后随访",
    preview: "等待回答：确认授课对象与随访案例深度",
    cwd: "/work/teaching-slides",
    workspace: "/work/teaching-slides",
    createdAt: now - 1_800_000,
    updatedAt: now - 30_000,
    archived: false,
    status: { type: "waiting" },
    harnessId: "antigravity-cli",
    harnessKind: "antigravity",
    harnessName: "Antigravity CLI",
    readOnly: false,
    revision: "demo-rev-3",
    totalTurns: 1,
    hasOlderTurns: false,
    oldestTurnId: "turn-slide-1",
    artifactsSummary: [{ relativePath: "slides-outline.md", kind: "changed" }],
    turns: [
      {
        id: "turn-slide-1",
        status: "waiting",
        items: [
          {
            id: "item-slide-user-1",
            type: "userMessage",
            text: "制作一份消化外科《结直肠癌术后随访规范》讲课幻灯片。",
          },
          {
            id: "item-slide-assistant-1",
            type: "agentMessage",
            text: "已拟定三段式大纲 `slides-outline.md`，开始生成正式版讲义前需要确认讲授偏好，请点击下方卡片作答。",
          },
        ],
      },
    ],
  };

  const requests: PendingServerRequest[] = [
    {
      id: "demo-req-command-1",
      method: "item/commandExecution/requestApproval",
      harnessId: "claude",
      params: {
        threadId: "demo-thread-approval",
        turnId: "turn-app-1",
        itemId: "item-app-cmd-1",
        command: "python3 scripts/verify_refs.py --bib references.bib --write summary.md",
        cwd: "/work/crc-multiomics",
        reason: "校验参考文献 DOI 并生成格式化摘要",
        availableDecisions: ["accept", "decline"],
      },
    },
    {
      id: "demo-req-question-1",
      method: "item/tool/requestUserInput",
      harnessId: "antigravity-cli",
      params: {
        threadId: "demo-thread-slides",
        turnId: "turn-slide-1",
        questions: [
          {
            id: "audience",
            question: "本次《术后随访》幻灯片主要面向哪类听众？",
            options: [
              { label: "规培医生与进修医师", description: "侧重规范路径与随访时间表" },
              { label: "本科临床见习生", description: "侧重基础原则与典型病例演示" },
            ],
          },
          {
            id: "depth",
            question: "是否附带 ctDNA 分子残留病灶章节？",
            options: [
              { label: "附带 2 页核心循证对比", description: "结合最新临床研究关键数据" },
              { label: "仅保留常规影像与 CEA", description: "聚焦基层医院标准随访流程" },
            ],
          },
        ],
      },
    },
  ];

  const snapshots = new Map<string, ThreadSnapshot>([
    [crcThread.id, crcThread],
    [approvalThread.id, approvalThread],
    [slidesThread.id, slidesThread],
  ]);

  return { snapshots, requests };
}

function makeTabletDemoData(): {
  snapshots: Map<string, ThreadSnapshot>;
  requests: PendingServerRequest[];
} {
  const now = Date.now();
  const tabletThread: ThreadSnapshot = {
    id: "demo-thread-tablet-1",
    name: "平板节点巡检 · 本地服务已就绪",
    preview: "Android 平板上的 One Person Lab 已作为远控宿主上线。",
    cwd: "/storage/emulated/0/Documents/OPL",
    workspace: "/storage/emulated/0/Documents/OPL",
    createdAt: now - 900_000,
    updatedAt: now - 90_000,
    archived: false,
    status: { type: "idle" },
    harnessId: "codex",
    harnessKind: "codex",
    harnessName: "Codex (Tablet Node)",
    readOnly: false,
    revision: "demo-tablet-rev-1",
    totalTurns: 1,
    hasOlderTurns: false,
    oldestTurnId: "turn-tab-1",
    artifactsSummary: [{ relativePath: "summary.md", kind: "referenced" }],
    turns: [
      {
        id: "turn-tab-1",
        status: "completed",
        items: [
          { id: "item-tab-u", type: "userMessage", text: "检查平板端本地工作区索引状态。" },
          {
            id: "item-tab-a",
            type: "agentMessage",
            text: "Android 平板宿主已接入统一 `link.medopl.com` 控制面，当前处于 `demo-mode` 离线预览模式。",
          },
        ],
      },
    ],
  };
  return {
    snapshots: new Map([[tabletThread.id, tabletThread]]),
    requests: [],
  };
}

class DemoLinkAPI extends LinkAPI {
  private readonly host: AccountHostSummary;
  private readonly harnessesList: HarnessDescriptor[];
  private readonly snapshots: Map<string, ThreadSnapshot>;
  private requestsList: PendingServerRequest[];
  private readonly files = makeDemoFiles();
  private readonly eventListeners = new Set<(event: OwnerEvent) => void>();
  private revSeq = 10;

  constructor(host: AccountHostSummary) {
    super({
      connect: async () => 1,
      epoch: 1,
      transportMode: "lan",
      httpOpen: async () => ({ id: "demo", status: 200, headers: {} }),
      httpRead: async () => ({ data: new Uint8Array(), done: true }),
      httpClose: async () => {},
      close: () => {},
      stats: () => ({
        mode: "lan",
        state: "connected",
        connectedAt: Date.now() - 15_000,
        connectionSentBytes: 3840,
        connectionReceivedBytes: 24576,
        connectionRelayBytes: 0,
        sessionSentBytes: 3840,
        sessionReceivedBytes: 24576,
        sessionRelayBytes: 0,
      }),
    });
    this.host = host;
    this.harnessesList = DEMO_HARNESSES[host.deviceId] ?? DEMO_HARNESSES["demo-mac-studio"];
    const seeded = host.deviceId === "demo-android-tablet" ? makeTabletDemoData() : makeMacDemoData();
    this.snapshots = seeded.snapshots;
    this.requestsList = seeded.requests;
  }

  override close() {
    this.eventListeners.clear();
  }

  override async claimAccount() {}

  override async bootstrap(): Promise<BootstrapResponse> {
    return {
      schema: "opl_link_studio_wire.v2",
      host: { id: this.host.deviceId, name: this.host.name, platform: this.host.platform || "darwin" },
      cwd: this.host.deviceId === "demo-android-tablet" ? "/storage/emulated/0/Documents/OPL" : "/work/crc-multiomics",
      device: {
        id: "demo-client-device",
        name: "OPL Link Demo",
        createdAt: new Date().toISOString(),
        expiresAt: new Date(Date.now() + 86_400_000).toISOString(),
      },
      capabilities: [...new Set(this.harnessesList.flatMap(h => h.capabilities)), "releaseThread"],
      harnesses: this.harnessesList,
    };
  }

  override async listThreads(query: ThreadQuery = {}): Promise<{ data: ThreadSummary[] }> {
    const items = [...this.snapshots.values()]
      .filter(t => query.archived === undefined || t.archived === query.archived)
      .filter(t => !query.harnessId || t.harnessId === query.harnessId)
      .map(({ turns: _turns, artifactsSummary: _art, revision: _rev, ...summary }) => summary);
    return { data: items };
  }

  override async readThread(threadId: string, options: ReadThreadOptions = {}): Promise<ThreadSnapshot | UnchangedThread> {
    const snap = this.snapshots.get(threadId);
    if (!snap) throw new Error("Demo thread not found");
    if (options.ifRevision && options.ifRevision === snap.revision) {
      return { id: snap.id, threadId: snap.id, revision: snap.revision, unchanged: true, totalTurns: snap.turns.length };
    }
    return structuredClone(snap);
  }

  override async readThreadItem(threadId: string, itemId: string, turnId?: string): Promise<ThreadItemResult> {
    const snap = this.snapshots.get(threadId);
    if (!snap) throw new Error("Demo thread not found");
    for (const turn of snap.turns) {
      if (turnId && turn.id !== turnId) continue;
      const item = turn.items.find(it => it.id === itemId);
      if (item) return { threadId, turnId: turn.id, item: structuredClone(item), fullBytes: 128, truncated: false };
    }
    throw new Error("Demo item not found");
  }

  override async startThread(params: TurnParams): Promise<TurnReceipt> {
    const id = `demo-thread-${++this.revSeq}`;
    const turnId = `demo-turn-${this.revSeq}`;
    const now = Date.now();
    const harness = this.harnessesList.find(h => h.id === params.harnessId) ?? this.harnessesList[0];
    const promptText = params.prompt?.trim() || "演示新任务";
    const cwd = params.cwd || "/work/crc-multiomics";
    const snap: ThreadSnapshot = {
      id,
      name: promptText.slice(0, 28),
      preview: "演示模式已模拟收到消息并生成回复。",
      cwd,
      workspace: cwd,
      createdAt: now,
      updatedAt: now,
      archived: false,
      status: { type: "idle" },
      harnessId: harness.id,
      harnessKind: harness.kind,
      harnessName: harness.name,
      readOnly: false,
      revision: `demo-rev-${this.revSeq}`,
      totalTurns: 1,
      hasOlderTurns: false,
      oldestTurnId: turnId,
      artifactsSummary: [{ relativePath: "summary.md", kind: "referenced" }],
      turns: [
        {
          id: turnId,
          status: "completed",
          items: [
            { id: `${turnId}-u`, type: "userMessage", text: promptText },
            {
              id: `${turnId}-a`,
              type: "agentMessage",
              text: `**离线演示回复（${harness.name}）**：已模拟受理「${promptText}」。\n\n> 当前处于免账号演示模式，登录后即可通过端到端加密通道真正执行电脑/平板上的 AI 任务。`,
            },
          ],
        },
      ],
    };
    this.snapshots.set(id, snap);
    this.emit({ method: "thread/started", params: { threadId: id, harnessId: harness.id } });
    this.emit({ method: "turn/completed", params: { threadId: id, turnId, harnessId: harness.id } });
    return { accepted: true, threadId: id, turnId };
  }

  override async startTurn(threadId: string, params: TurnParams): Promise<TurnReceipt> {
    const snap = this.snapshots.get(threadId);
    if (!snap) return this.startThread(params);
    const turnId = `demo-turn-${++this.revSeq}`;
    const promptText = params.prompt?.trim() || "演示续聊";
    snap.turns.push({
      id: turnId,
      status: "completed",
      items: [
        { id: `${turnId}-u`, type: "userMessage", text: promptText },
        {
          id: `${turnId}-a`,
          type: "agentMessage",
          text: `**离线演示续聊回执**：已在对话「${snap.name}」中模拟处理「${promptText}」。`,
        },
      ],
    });
    snap.updatedAt = Date.now();
    snap.preview = `已回复：${promptText}`;
    snap.revision = `demo-rev-${this.revSeq}`;
    snap.totalTurns = snap.turns.length;
    this.emit({ method: "turn/completed", params: { threadId, turnId, harnessId: snap.harnessId } });
    return { accepted: true, threadId, turnId };
  }

  override async forkThread(_forkFromThreadId: string, params: TurnParams): Promise<TurnReceipt> {
    return this.startThread(params);
  }

  override async releaseThread(): Promise<ReleaseThreadReceipt> {
    return { released: [] };
  }

  override async steerTurn(threadId: string, params: SteerParams): Promise<Fields> {
    await this.startTurn(threadId, { prompt: params.prompt, harnessId: params.harnessId });
    return { ok: true };
  }

  override async renameThread(threadId: string, name: string) {
    const snap = this.snapshots.get(threadId);
    if (snap) {
      snap.name = name;
      snap.revision = `demo-rev-${++this.revSeq}`;
    }
    this.emit({ method: "thread/name/updated", params: { threadId, name } });
    return { threadId, name };
  }

  override async interruptTurn(threadId: string) {
    this.emit({ method: "turn/completed", params: { threadId } });
    return { interrupted: true };
  }

  override async listPendingRequests(harnessId?: string): Promise<PendingServerRequest[]> {
    return harnessId ? this.requestsList.filter(r => r.harnessId === harnessId) : [...this.requestsList];
  }

  override async respondToRequest(id: string | number, _response: Fields): Promise<Fields> {
    const req = this.requestsList.find(r => r.id === id);
    this.requestsList = this.requestsList.filter(r => r.id !== id);
    if (req) {
      const tid = typeof req.params.threadId === "string" ? req.params.threadId : "";
      const snap = tid ? this.snapshots.get(tid) : undefined;
      if (snap) {
        snap.status = { type: "idle" };
        snap.preview = "演示审批/问答已处理";
        snap.revision = `demo-rev-${++this.revSeq}`;
      }
      this.emit({ method: "codex/server-requests-cleared", params: { threadId: tid } });
    }
    return { ok: true };
  }

  override async handoffReadOnlyThread(): Promise<HandoffReceipt> {
    return { accepted: true, threadId: "demo-thread-crc" };
  }

  override async setArchived(threadId: string, archived: boolean) {
    const snap = this.snapshots.get(threadId);
    if (snap) {
      snap.archived = archived;
      snap.revision = `demo-rev-${++this.revSeq}`;
    }
    this.emit({ method: archived ? "thread/archived" : "thread/unarchived", params: { threadId } });
    return { threadId, archived };
  }

  override async listModels(harnessId?: string) {
    if (harnessId === "antigravity-cli") {
      return {
        defaultModel: "gemini-4-neon",
        defaultReasoningEffort: "high",
        data: [
          { id: "gemini-4-neon", displayName: "Gemini 4 Neon", isDefault: true, defaultReasoningEffort: "high", supportedReasoningEfforts: ["low", "medium", "high", "xhigh"] },
          { id: "gemini-4-carbon", displayName: "Gemini 4 Carbon", defaultReasoningEffort: "high", supportedReasoningEfforts: ["low", "medium", "high"] },
          { id: "claude-opus-5-5", displayName: "Claude Opus 5.5", defaultReasoningEffort: "high", supportedReasoningEfforts: ["low", "medium", "high"] },
          { id: "claude-sonnet-5-5", displayName: "Claude Sonnet 5.5", defaultReasoningEffort: "high", supportedReasoningEfforts: ["low", "medium", "high"] },
        ],
      };
    }
    return {
      data: [
        { id: "gpt-5.3-codex", displayName: "GPT-5.3 Codex", defaultReasoningEffort: "medium", supportedReasoningEfforts: ["low", "medium", "high"] },
        { id: "o4-mini", displayName: "o4-mini", defaultReasoningEffort: "medium", supportedReasoningEfforts: ["low", "medium"] },
      ],
    };
  }

  override async listWorkspace(threadId: string, relativePath = ""): Promise<WorkspaceListing> {
    const entries: WorkspaceEntry[] = Object.entries(this.files).map(([name, info]) => ({
      name,
      relativePath: name,
      kind: "file",
      sizeBytes: new TextEncoder().encode(info.content).byteLength,
    }));
    return { schema: "opl_thread_workspace_listing.v1", threadId, relativePath, entries, truncated: false };
  }

  override async readWorkspaceFile(threadId: string, relativePath: string): Promise<WorkspaceFile> {
    const clean = relativePath.replace(/^\/+/, "");
    const entry = this.files[clean] ?? { content: "# 示例文件\n\n这是一个 OPL Link 演示工作区文件。" };
    const sizeBytes = new TextEncoder().encode(entry.content).byteLength;
    return {
      schema: "opl_thread_workspace_file.v1",
      threadId,
      relativePath: clean,
      name: clean.split("/").pop() || clean,
      sizeBytes,
      content: entry.content,
      encoding: "utf-8",
      binary: false,
      truncated: false,
    };
  }

  override async readWorkspaceGit(threadId: string): Promise<GitSummary> {
    return {
      threadId,
      status: "available",
      branch: "main",
      stagedDiff: "",
      unstagedDiff: [
        "diff --git a/analysis.py b/analysis.py",
        "index 1a2b3c4..5d6e7f8 100644",
        "--- a/analysis.py",
        "+++ b/analysis.py",
        "@@ -1,4 +1,6 @@",
        " import pandas as pd",
        "+# Updated median overall survival aggregation",
        " def summarize_cohort(df: pd.DataFrame) -> pd.DataFrame:",
        "-    return df.groupby(\"subtype\").count()",
        "+    return df.groupby(\"subtype\", as_index=False).agg(samples=(\"patient_id\", \"nunique\"), median_os=(\"os_months\", \"median\"))",
      ].join("\n"),
      files: [{ path: "analysis.py", index: " ", workingTree: "M" }],
    };
  }

  override async uploadAttachment(file: Blob, options: { name: string }): Promise<UploadedAttachment> {
    return { uploadId: `demo-up-${++this.revSeq}`, name: options.name, sizeBytes: file.size };
  }

  override async deleteUpload(uploadId: string) {
    return { id: uploadId, removed: true };
  }

  override async downloadWorkspaceFile(_threadId: string, relativePath: string): Promise<DownloadedWorkspaceFile> {
    const clean = relativePath.replace(/^\/+/, "");
    const entry = this.files[clean] ?? { content: "OPL Link Demo File" };
    const bytes = new TextEncoder().encode(entry.content);
    return { bytes, sizeBytes: bytes.byteLength };
  }

  override async openEvents(
    onEvent: (event: OwnerEvent) => void,
    _onError: (error: unknown) => void,
    signal: AbortSignal,
    options?: EventStreamOptions,
  ): Promise<void> {
    this.eventListeners.add(onEvent);
    options?.onStateChange?.("connected");
    await new Promise<void>(resolve => {
      if (signal.aborted) {
        resolve();
        return;
      }
      signal.addEventListener("abort", () => resolve(), { once: true });
    });
    this.eventListeners.delete(onEvent);
  }

  private emit(event: OwnerEvent) {
    for (const listener of [...this.eventListeners]) {
      try {
        listener(event);
      } catch {
        /* isolate listener error */
      }
    }
  }
}

export function createDemoLinkAPI(host: AccountHostSummary): LinkAPI {
  return new DemoLinkAPI(host);
}
