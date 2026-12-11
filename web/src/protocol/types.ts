export type Fields = Record<string, unknown>;

export interface DeskHostMeta {
  deviceId: string;
  protocol: string;
  alias: string;
  groupName?: string;
  fleetNodeId?: string;
  site?: string;
  wolTarget?: string;
  wolRelayId?: string;
  wolConfigured: boolean;
  hardwareSummary?: string;
  availabilityPolicy?: string;
  managedSource?: string;
  hostname?: string;
  linkHostId?: string;
  rustdeskId?: string;
  online: boolean;
  controlled?: boolean;
}
export interface WakeHostReceipt {
  ok: boolean;
  deviceId?: string;
  fleetNodeId?: string;
  wolTarget?: string;
  wolRelayId?: string;
  relay?: Fields;
}
export interface AccountHostSummary {
  deviceId: string;
  name: string;
  platform?: string;
  identityKey: string;
  online: boolean;
  lastSeenAt: number | null;
  desk?: DeskHostMeta;
}
export interface AccountHosts {
  accountScope: string;
  relayOrigin: string;
  deskOrigin?: string;
  items: AccountHostSummary[];
  deskHosts?: DeskHostMeta[];
}
export interface ClientDevice {
  deviceId: string;
  identityKey: string;
  name: string;
  role: "client";
  platform: "web" | "ios" | "android";
  clientVersion: string;
}
export interface EnrollmentCredentials {
  deviceId: string;
  hostDeviceId: string;
  accountScope: string;
  serverUrl: string;
  accessToken: string;
  refreshToken: string;
  accessTokenExpiresAt: number;
  refreshTokenExpiresAt: number;
}
export interface SessionRevocation {
  accountScope: string;
  clientDeviceId: string;
  accessToken: string;
}
export type LoginResult =
  | { status: "signed_in"; email: string; relayOrigin: string }
  | { status: "verification_required"; tempToken: string };
export interface SignedInSession { signedIn: true; email: string; relayOrigin: string }

export interface AccountSummaryOrigins {
  cloud: string;
  gateway: string;
  link: string;
  status: string;
}

export interface AccountSummaryEntitlements {
  linkRemote: { available: boolean; enabled?: boolean; role?: string; origin?: string };
  linkRelay: { available: boolean; enabled?: boolean; turnEnabled?: boolean };
}

export interface AccountSummaryCloudWorkspaceItem {
  id?: string;
  name?: string;
  status?: string;
  url?: string;
}

export interface AccountSummary {
  account: {
    actorId: string;
    email: string;
    emailVerified?: boolean;
    name?: string;
    preferredUsername?: string;
    role?: string;
    notificationEmail?: string;
    notificationEmailVerified?: boolean;
  };
  oplLimits: Fields;
  origins: AccountSummaryOrigins;
  entitlements: AccountSummaryEntitlements;
  gateway: {
    available: boolean;
    reasonCode?: string;
  };
  cloudWorkspaces: {
    available: boolean;
    reasonCode?: string;
    items: AccountSummaryCloudWorkspaceItem[];
  };
  relayOrigin: string;
}

export interface HarnessDescriptor {
  id: string;
  kind: "codex" | "antigravity" | "dsh" | "claude" | "acp";
  name: string;
  mode: "readwrite" | "readonly";
  online: boolean;
  statusDetail?: string;
  capabilities: string[];
}
export interface HostDescriptor { id: string; name: string; platform: string }
export interface CrossDeskStatus {
  installed: boolean;
  selfHosted: boolean;
  managed?: boolean;
  running?: boolean;
  connected?: boolean;
  legacyPreserved?: boolean;
  hasManagedPassword?: boolean;
  password?: string;
  permissions?: {
    screenRecording?: boolean;
    accessibility?: boolean;
  };
  serverHost?: string;
  serverPort?: number;
  configPath?: string;
  deviceId?: string;
}
export interface DesktopInfo {
  available: boolean;
  protocol: "rustdesk";
  linkHostId?: string;
  crossdesk?: CrossDeskStatus;
  deviceId?: string;
  hostname: string;
  platform: string;
  serverHost?: string;
  relayHost?: string;
  apiServer?: string;
  serverKey?: string;
  deskUrl: string;
  configString?: string;
  hasManagedPassword: boolean;
  password?: string;
  configApplied?: boolean;
  tomlApplied?: boolean;
  passwordApplied?: boolean;
  autoConfigured?: boolean;
  rustdeskConfigPath?: string;
  reason?: string;
}
export interface DesktopConfigureResult {
  configured: boolean;
  alreadyConfigured?: boolean;
  installed?: boolean;
  protocol: "rustdesk";
  binaryFound?: boolean;
  tomlApplied?: boolean;
  cliApplied?: boolean;
  passwordApplied?: boolean;
  configApplied?: boolean;
  hasManagedPassword?: boolean;
  deviceId?: string;
  serverHost?: string;
  relayHost?: string;
  apiServer?: string;
  serverKey?: string;
  deskUrl?: string;
  configString?: string;
  rustdeskConfigPath?: string;
  warnings?: string[];
  info?: DesktopInfo;
}
export interface CompanionDevice {
  id: string;
  name: string;
  createdAt: string;
  expiresAt: string;
  lastSeenAt?: string;
}
export interface BootstrapResponse {
  schema: "opl_link_studio_wire.v2";
  host: HostDescriptor;
  cwd: string;
  device: CompanionDevice;
  capabilities: string[];
  harnesses: HarnessDescriptor[];
}
export interface ThreadItem extends Fields {
  id: string;
  type: string;
  status?: string;
  text?: string;
}
export interface TurnFailure { kind: string; hint?: string; detail?: string; recoverable?: boolean }
export interface ConversationTurn extends Fields { id: string; status: string; items: ThreadItem[]; failure?: TurnFailure }
export interface ThreadTurn extends ConversationTurn {}
export interface ThreadSummary extends Fields {
  id: string;
  name: string;
  preview: string;
  cwd: string;
  workspace: string;
  createdAt: number;
  updatedAt: number;
  archived: boolean;
  status: { type: string; activeFlags?: string[] };
  harnessId: string;
  harnessKind: HarnessDescriptor["kind"];
  harnessName: string;
  readOnly: boolean;
}
export interface ArtifactSummary { relativePath: string; kind: "changed" | "referenced" }
export interface ThreadSnapshot extends ThreadSummary {
  turns: ThreadTurn[];
  revision: string;
  unchanged?: false;
  totalTurns?: number;
  hasOlderTurns?: boolean;
  oldestTurnId?: string | null;
  artifactsSummary?: ArtifactSummary[];
}
export interface UnchangedThread { id: string; threadId: string; revision: string; unchanged: true; totalTurns: number }
export interface ThreadQuery {
  archived?: boolean;
  limit?: number;
  searchTerm?: string;
  workspace?: string;
  harnessId?: string;
  projectKey?: string;
}
export interface ReadThreadOptions {
  harnessId?: string;
  slim?: boolean;
  tailTurns?: number;
  beforeTurnId?: string;
  afterTurnId?: string;
  ifRevision?: string;
}
export interface ThreadItemResult {
  threadId: string;
  turnId: string;
  item: ThreadItem;
  fullBytes: number;
  truncated: boolean;
}
export interface PendingServerRequest { id: string | number; method: string; params: Fields; harnessId: string }
export type AttachmentInput = { uploadId: string };
export interface TurnParams {
  prompt?: string;
  cwd?: string;
  model?: string;
  reasoningEffort?: string;
  attachments?: AttachmentInput[];
  harnessId?: string;
  forkFromThreadId?: string;
}
export interface ReleaseThreadReceipt { released: string[] }
export interface SteerParams { prompt?: string; attachments?: AttachmentInput[]; harnessId?: string; expectedTurnId: string }
export interface UploadReceipt {
  id: string;
  size: number;
  receivedBytes: number;
  status: "uploading" | "complete" | "ready" | "failed";
  expiresAt: string;
}
export interface UploadedAttachment {
  uploadId: string;
  name: string;
  sizeBytes: number;
}
export interface DownloadedWorkspaceFile {
  bytes: Uint8Array;
  sizeBytes: number;
}
export interface TurnReceipt { accepted: true; threadId: string; turnId: string }
export interface HandoffReceipt { accepted: true; threadId: string; turnId?: string }
export interface OwnerEvent { method: string; params: Fields & { threadId?: string; harnessId?: string }; seq?: number }
export interface WorkspaceEntry { name: string; relativePath: string; kind: "file" | "directory"; sizeBytes?: number }
export interface WorkspaceListing {
  schema: "opl_thread_workspace_listing.v1"; threadId: string; relativePath: string;
  entries: WorkspaceEntry[]; truncated: boolean;
}
export interface WorkspaceFile {
  schema: "opl_thread_workspace_file.v1"; threadId: string; relativePath: string;
  name: string; sizeBytes: number; content: string; encoding: "binary" | "utf-8"; binary: boolean; truncated: boolean;
}
export type GitSummary =
  | { threadId: string; status: "unavailable"; reason: string }
  | { threadId: string; status: "available"; branch: string; stagedDiff: string; unstagedDiff: string;
      files: { path: string; index: string; workingTree: string; originalPath?: string }[] };
