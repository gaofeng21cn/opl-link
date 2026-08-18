CREATE TABLE IF NOT EXISTS schema_migrations (
  version TEXT PRIMARY KEY,
  applied_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS seat_capacity (
  id TEXT PRIMARY KEY,
  seat_count INTEGER NOT NULL CHECK (seat_count >= 0),
  seat_limit INTEGER NOT NULL CHECK (seat_limit > 0),
  warning_threshold INTEGER NOT NULL CHECK (warning_threshold > 0 AND warning_threshold <= seat_limit),
  updated_at TEXT NOT NULL
);

INSERT INTO seat_capacity (id, seat_count, seat_limit, warning_threshold, updated_at)
VALUES ('remote-companion', 0, 40, 35, '1970-01-01T00:00:00Z')
ON CONFLICT(id) DO NOTHING;

CREATE TABLE IF NOT EXISTS invitations (
  id TEXT PRIMARY KEY,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  label TEXT NOT NULL DEFAULT '',
  secret_hash TEXT NOT NULL,
  secret_salt TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'active',
  consumed_at TEXT NOT NULL DEFAULT '',
  created_by TEXT NOT NULL DEFAULT '',
  idempotency_key TEXT NOT NULL DEFAULT '',
  request_hash TEXT NOT NULL DEFAULT ''
);

CREATE INDEX IF NOT EXISTS invitations_status_expiry_idx ON invitations(status, expires_at, id);

CREATE TABLE IF NOT EXISTS pairings (
  id TEXT PRIMARY KEY,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  invitation_id TEXT NOT NULL,
  claim_secret_hash TEXT NOT NULL,
  claim_secret_salt TEXT NOT NULL,
  manual_code_hash TEXT NOT NULL,
  manual_code_salt TEXT NOT NULL,
  manual_attempts INTEGER NOT NULL DEFAULT 0 CHECK (manual_attempts >= 0),
  state TEXT NOT NULL DEFAULT 'reserved',
  expires_at TEXT NOT NULL,
  reservation_expires_at TEXT NOT NULL,
  desktop_device_id TEXT NOT NULL DEFAULT '',
  desktop_device_label TEXT NOT NULL DEFAULT '',
  ios_device_id TEXT NOT NULL DEFAULT '',
  ios_device_label TEXT NOT NULL DEFAULT '',
  desktop_public_key TEXT NOT NULL,
  ios_public_key TEXT NOT NULL DEFAULT '',
  authentication_string TEXT NOT NULL DEFAULT '',
  desktop_provider_user_id TEXT NOT NULL DEFAULT '',
  ios_provider_user_id TEXT NOT NULL DEFAULT '',
  desktop_provider_absent INTEGER NOT NULL DEFAULT 0 CHECK (desktop_provider_absent IN (0, 1)),
  ios_provider_absent INTEGER NOT NULL DEFAULT 0 CHECK (ios_provider_absent IN (0, 1)),
  confirmed_at TEXT NOT NULL DEFAULT '',
  revoked_at TEXT NOT NULL DEFAULT '',
  seat_released INTEGER NOT NULL DEFAULT 0 CHECK (seat_released IN (0, 1)),
  create_idempotency_key TEXT NOT NULL DEFAULT '',
  create_request_hash TEXT NOT NULL DEFAULT '',
  claim_idempotency_key TEXT NOT NULL DEFAULT '',
  claim_request_hash TEXT NOT NULL DEFAULT '',
  confirm_idempotency_key TEXT NOT NULL DEFAULT '',
  confirm_request_hash TEXT NOT NULL DEFAULT '',
  revoke_idempotency_key TEXT NOT NULL DEFAULT '',
  revoke_request_hash TEXT NOT NULL DEFAULT '',
  revocation_receipt_id TEXT NOT NULL DEFAULT '',
  revocation_receipt_hash TEXT NOT NULL DEFAULT '',
  revocation_receipt_salt TEXT NOT NULL DEFAULT ''
);

CREATE INDEX IF NOT EXISTS pairings_reservation_idx ON pairings(state, reservation_expires_at, seat_released, id);
CREATE INDEX IF NOT EXISTS pairings_revocation_idx ON pairings(revocation_receipt_id);

CREATE TABLE IF NOT EXISTS device_credentials (
  id TEXT PRIMARY KEY,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  pairing_id TEXT NOT NULL,
  device_id TEXT NOT NULL,
  role TEXT NOT NULL,
  credential_hash TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'active',
  provider_user_id TEXT NOT NULL DEFAULT '',
  issued_at TEXT NOT NULL,
  revoked_at TEXT NOT NULL DEFAULT '',
  issued_idempotency_key TEXT NOT NULL DEFAULT '',
  UNIQUE(pairing_id, device_id)
);

CREATE INDEX IF NOT EXISTS device_credentials_pair_status_idx ON device_credentials(pairing_id, status);

CREATE TABLE IF NOT EXISTS credential_operations (
  operation_id TEXT PRIMARY KEY,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  pairing_id TEXT NOT NULL,
  device_id TEXT NOT NULL,
  role TEXT NOT NULL,
  request_hash TEXT NOT NULL,
  idempotency_key_hash TEXT NOT NULL,
  provider_user_id TEXT NOT NULL,
  peer_provider_user_id TEXT NOT NULL,
  sdk_app_id INTEGER NOT NULL,
  issued_at TEXT NOT NULL,
  usersig_expires_at TEXT NOT NULL
);
