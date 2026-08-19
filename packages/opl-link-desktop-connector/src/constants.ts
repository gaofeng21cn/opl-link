export const PACKAGE_ID = 'opl-link-desktop-connector' as const;
export const PACKAGE_VERSION = '0.1.0' as const;
export const FRAMEWORK_ABI = 'opl.link.remote-companion.framework.v1' as const;
export const PROTOCOL_VERSION = 'opl_remote_transport.v1' as const;
export const PROVIDER = 'ably' as const;
export const MAX_ENVELOPE_BYTES = 65_536;
export const MAX_DELTA_BATCH_BYTES = 4 * 1024;
export const DELTA_BATCH_MIN_DELAY_MS = 100;
export const DELTA_BATCH_MAX_DELAY_MS = 250;
export const DEFAULT_DELTA_BATCH_DELAY_MS = 150;
export const JWT_MAX_TTL_MS = 60 * 60 * 1000;
export const HEARTBEAT_INTERVAL_MS = 30_000;
export const HEARTBEAT_TIMEOUT_MS = 90_000;

export const WIRE_ACTIONS = [
  'canonical_task.list',
  'canonical_task.read',
  'canonical_task.refresh',
  'canonical_task.start',
  'canonical_task.send_text',
  'canonical_turn.stop',
  'canonical_approval.respond',
  'pair.revoke',
] as const;

export type WireActionId = (typeof WIRE_ACTIONS)[number];

export const PRODUCT_ACTION_TO_WIRE: Readonly<Record<string, WireActionId>> = {
  'conversation.list': 'canonical_task.list',
  'conversation.open': 'canonical_task.read',
  'conversation.history': 'canonical_task.read',
  'conversation.refresh': 'canonical_task.refresh',
  'conversation.start': 'canonical_task.start',
  'conversation.send_text': 'canonical_task.send_text',
  'conversation.stream': 'canonical_task.refresh',
  'conversation.turn.stop': 'canonical_turn.stop',
  'conversation.approval.respond': 'canonical_approval.respond',
  'pair.revoke': 'pair.revoke',
};

export const WIRE_EVENT_TYPES = [
  'task.snapshot',
  'task.list_snapshot',
  'thread.snapshot',
  'turn.delta',
  'turn.completed',
  'turn.stopped',
  'approval.requested',
  'approval.resolved',
  'action.accepted',
  'action.rejected',
  'desktop.heartbeat',
  'pair.revoked',
] as const;

export type WireEventType = (typeof WIRE_EVENT_TYPES)[number];

export type ChannelDirection = 'ios_to_desktop' | 'desktop_to_ios';

export type PairingWireState =
  | 'reserved'
  | 'claimed'
  | 'awaiting_desktop_confirmation'
  | 'activating'
  | 'active'
  | 'revoking'
  | 'revoked'
  | 'expired';

export type AccessStatus =
  | 'unavailable'
  | 'unpaired'
  | 'reserving'
  | 'qr_ready'
  | 'awaiting_confirmation'
  | 'active'
  | 'revoking'
  | 'attention';

export const SAFE_ACCESS_ACTIONS = [
  'pair.start',
  'pair.poll',
  'pair.confirm',
  'pair.cancel',
  'pair.revoke',
  'pair.refresh',
  'device.rename',
  'conversation.list',
  'conversation.open',
  'conversation.refresh',
  'conversation.start',
  'conversation.send_text',
  'conversation.turn.stop',
  'conversation.approval.respond',
] as const;

export type AccessActionId = (typeof SAFE_ACCESS_ACTIONS)[number];

export const SECRET_FIELD_NAMES = new Set([
  'invitation_code',
  'claim_secret',
  'manual_code',
  'desktop_pair_token',
  'ios_claim_token',
  'device_credential',
  'private_key',
  'pair_master_key',
  'capability_token',
  'ably_api_key',
  'qr_payload',
]);
