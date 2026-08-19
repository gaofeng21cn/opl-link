CREATE TABLE IF NOT EXISTS schema_migrations (
  version TEXT PRIMARY KEY,
  applied_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS service_capacity (
  id TEXT PRIMARY KEY,
  active_pair_count INTEGER NOT NULL CHECK (active_pair_count >= 0),
  active_pair_limit INTEGER NOT NULL CHECK (active_pair_limit > 0),
  warning_threshold INTEGER NOT NULL CHECK (warning_threshold > 0 AND warning_threshold <= active_pair_limit),
  updated_at TEXT NOT NULL
);

INSERT INTO service_capacity (id, active_pair_count, active_pair_limit, warning_threshold, updated_at)
VALUES ('remote-companion', 0, 20, 15, '1970-01-01T00:00:00.000Z')
ON CONFLICT(id) DO NOTHING;

CREATE TABLE IF NOT EXISTS invitations (
  id TEXT PRIMARY KEY,
  code_hash TEXT NOT NULL UNIQUE,
  label TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'consumed', 'expired')),
  expires_at TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  consumed_at TEXT NOT NULL DEFAULT '',
  created_by TEXT NOT NULL DEFAULT 'operator'
);

CREATE INDEX IF NOT EXISTS invitations_status_expiry_idx ON invitations(status, expires_at);

CREATE TABLE IF NOT EXISTS pairings (
  id TEXT PRIMARY KEY,
  invitation_id TEXT NOT NULL REFERENCES invitations(id),
  state TEXT NOT NULL DEFAULT 'reserved' CHECK (state IN ('reserved', 'awaiting_desktop_confirmation', 'activating', 'active', 'revoking', 'revoked', 'expired')),
  desktop_pair_token_hash TEXT NOT NULL,
  claim_secret_hash TEXT NOT NULL,
  manual_code_hash TEXT NOT NULL,
  manual_attempts INTEGER NOT NULL DEFAULT 0 CHECK (manual_attempts >= 0 AND manual_attempts <= 5),
  expires_at TEXT NOT NULL,
  reservation_expires_at TEXT NOT NULL,
  desktop_device_id TEXT NOT NULL,
  desktop_device_label TEXT NOT NULL DEFAULT '',
  ios_device_id TEXT NOT NULL DEFAULT '',
  ios_device_label TEXT NOT NULL DEFAULT '',
  desktop_public_key TEXT NOT NULL,
  ios_public_key TEXT NOT NULL DEFAULT '',
  authentication_string TEXT NOT NULL DEFAULT '',
  channel_epoch INTEGER NOT NULL DEFAULT 1 CHECK (channel_epoch > 0),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  confirmed_at TEXT NOT NULL DEFAULT '',
  revoked_at TEXT NOT NULL DEFAULT '',
  seat_released INTEGER NOT NULL DEFAULT 0 CHECK (seat_released IN (0, 1)),
  UNIQUE(invitation_id)
);

CREATE INDEX IF NOT EXISTS pairings_pending_expiry_idx ON pairings(state, reservation_expires_at, seat_released);
CREATE INDEX IF NOT EXISTS pairings_manual_code_idx ON pairings(manual_code_hash, state);

CREATE TABLE IF NOT EXISTS device_authorizations (
  id TEXT PRIMARY KEY,
  pairing_id TEXT NOT NULL REFERENCES pairings(id),
  device_id TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('desktop', 'ios')),
  bearer_hash TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'revoked')),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  revoked_at TEXT NOT NULL DEFAULT '',
  latest_jwt_expires_at TEXT NOT NULL DEFAULT '',
  UNIQUE(pairing_id, device_id),
  UNIQUE(bearer_hash)
);

CREATE INDEX IF NOT EXISTS device_authorizations_pair_status_idx ON device_authorizations(pairing_id, status);

CREATE TABLE IF NOT EXISTS push_registrations (
  pairing_id TEXT NOT NULL REFERENCES pairings(id),
  device_id TEXT NOT NULL,
  push_recipient_id TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY(pairing_id, device_id)
);

CREATE TABLE IF NOT EXISTS revocations (
  id TEXT PRIMARY KEY,
  pairing_id TEXT NOT NULL UNIQUE REFERENCES pairings(id),
  receipt_token_hash TEXT NOT NULL UNIQUE,
  state TEXT NOT NULL DEFAULT 'revoking' CHECK (state IN ('revoking', 'revoked')),
  device_authorization_revoked INTEGER NOT NULL DEFAULT 1 CHECK (device_authorization_revoked IN (0, 1)),
  token_renewal_denied INTEGER NOT NULL DEFAULT 1 CHECK (token_renewal_denied IN (0, 1)),
  desktop_connector_detached INTEGER NOT NULL DEFAULT 0 CHECK (desktop_connector_detached IN (0, 1)),
  push_registration_removed INTEGER NOT NULL DEFAULT 0 CHECK (push_registration_removed IN (0, 1)),
  channel_epoch_retired INTEGER NOT NULL DEFAULT 0 CHECK (channel_epoch_retired IN (0, 1)),
  pair_admission_released INTEGER NOT NULL DEFAULT 0 CHECK (pair_admission_released IN (0, 1)),
  detachment_basis TEXT NOT NULL DEFAULT '',
  revocation_requested_at TEXT NOT NULL,
  offline_terminal_at TEXT NOT NULL,
  completed_at TEXT NOT NULL DEFAULT '',
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS revocations_receipt_idx ON revocations(id, receipt_token_hash);

CREATE TABLE IF NOT EXISTS idempotency_responses (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  route TEXT NOT NULL,
  actor TEXT NOT NULL,
  idempotency_key TEXT NOT NULL,
  request_digest TEXT NOT NULL,
  response_status INTEGER NOT NULL DEFAULT 0,
  response_headers TEXT NOT NULL DEFAULT '{}',
  response_ciphertext TEXT NOT NULL DEFAULT '',
  response_iv TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  UNIQUE(route, actor, idempotency_key)
);

CREATE INDEX IF NOT EXISTS idempotency_expiry_idx ON idempotency_responses(expires_at);

INSERT INTO schema_migrations(version, applied_at)
VALUES ('0001_initial.sql', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
ON CONFLICT(version) DO NOTHING;
