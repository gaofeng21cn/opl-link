package service

import (
	"context"
	"crypto/subtle"
	"database/sql"
	"errors"
	"strings"
	"sync"
	"time"
)

type Broker struct {
	db                *sql.DB
	provider          Provider
	cfg               Config
	now               func() time.Time
	providerLifecycle sync.Mutex
}

func NewBroker(db *sql.DB, cfg Config, provider Provider) (*Broker, error) {
	if db == nil {
		return nil, errors.New("database is nil")
	}
	if len(cfg.TokenHashKey) < 32 {
		return nil, errors.New("token hash key must be at least 32 bytes")
	}
	if provider == nil {
		return nil, errors.New("provider is nil")
	}
	return &Broker{db: db, provider: provider, cfg: cfg, now: func() time.Time { return time.Now().UTC() }}, nil
}

func (b *Broker) Database() *sql.DB { return b.db }

func (b *Broker) ProviderReady() bool { return b.provider.Configured() }

func (b *Broker) createInvite(ctx context.Context, label, requestedExpiry, idempotencyKey string) (invitationResponse, error) {
	idempotencyKey = strings.TrimSpace(idempotencyKey)
	if idempotencyKey == "" {
		return invitationResponse{}, errInvalidRequest
	}
	label = strings.TrimSpace(label)
	if len(label) > 256 {
		return invitationResponse{}, errInvalidRequest
	}
	now := b.now().UTC()
	requestHash := requestHash(ProtocolVersion, label, requestedExpiry)
	id := stableID("inv", idempotencyKey)
	code := stableToken(b.cfg.TokenHashKey, "invitation", idempotencyKey)
	if existing, err := loadInvitation(ctx, b.db, id); err == nil {
		if existing.IdempotencyKey != idempotencyKey || existing.RequestHash != requestHash {
			return invitationResponse{}, errInvalidRequest
		}
		return invitationResponse{Code: code, ExpiresAt: existing.ExpiresAt}, nil
	} else if !isNotFound(err) {
		return invitationResponse{}, err
	}
	expiresAt := formatTimestamp(now.Add(invitationTTL))
	if strings.TrimSpace(requestedExpiry) != "" {
		deadline, err := parseTimestamp(requestedExpiry)
		if err != nil || !deadline.After(now) {
			return invitationResponse{}, errInvalidRequest
		}
		expiresAt = formatTimestamp(deadline)
	}
	digest, err := makeTokenDigest(b.cfg.TokenHashKey, code)
	if err != nil {
		return invitationResponse{}, err
	}
	_, err = b.db.ExecContext(ctx, `INSERT INTO invitations(id, created_at, updated_at, label, secret_hash, secret_salt, expires_at, status, consumed_at, created_by, idempotency_key, request_hash) VALUES (?, ?, ?, ?, ?, ?, ?, 'active', '', 'operator', ?, ?)`, id, formatTimestamp(now), formatTimestamp(now), label, digest.Hash, digest.Salt, expiresAt, idempotencyKey, requestHash)
	if err != nil {
		if isConstraint(err) {
			existing, loadErr := loadInvitation(ctx, b.db, id)
			if loadErr == nil && existing.IdempotencyKey == idempotencyKey && existing.RequestHash == requestHash {
				return invitationResponse{Code: code, ExpiresAt: existing.ExpiresAt}, nil
			}
		}
		return invitationResponse{}, err
	}
	return invitationResponse{Code: code, ExpiresAt: expiresAt}, nil
}

func (b *Broker) createPairing(ctx context.Context, inviteCode, desktopDeviceID, desktopDeviceLabel, desktopPublicKey, idempotencyKey string) (pairingCreateResponse, error) {
	idempotencyKey = strings.TrimSpace(idempotencyKey)
	if idempotencyKey == "" || strings.TrimSpace(inviteCode) == "" {
		return pairingCreateResponse{}, errInvalidRequest
	}
	if err := validatePublicKey(desktopPublicKey); err != nil {
		return pairingCreateResponse{}, err
	}
	desktopDeviceID = strings.TrimSpace(desktopDeviceID)
	desktopDeviceLabel = strings.TrimSpace(desktopDeviceLabel)
	if len(desktopDeviceID) > 256 || len(desktopDeviceLabel) > 256 {
		return pairingCreateResponse{}, errInvalidRequest
	}
	requestHash := requestHash(ProtocolVersion, inviteCode, desktopDeviceID, desktopDeviceLabel, desktopPublicKey)
	pairingID := stableID("pair", idempotencyKey)
	if existing, err := loadPairing(ctx, b.db, pairingID); err == nil {
		if existing.CreateIdempotencyKey != idempotencyKey || existing.CreateRequestHash != requestHash {
			return pairingCreateResponse{}, errInvalidRequest
		}
		return b.replayPairingCreate(ctx, existing, idempotencyKey)
	} else if !isNotFound(err) {
		return pairingCreateResponse{}, err
	}
	claimSecret := stableToken(b.cfg.TokenHashKey, "claim:"+pairingID, idempotencyKey)
	manualCode := stableManualCode(b.cfg.TokenHashKey, pairingID, idempotencyKey)
	desktopCredential := stableToken(b.cfg.TokenHashKey, "desktop_pair_token:"+pairingID, idempotencyKey)
	claimDigest, err := makeTokenDigest(b.cfg.TokenHashKey, claimSecret)
	if err != nil {
		return pairingCreateResponse{}, err
	}
	manualDigest, err := makeTokenDigest(b.cfg.TokenHashKey, manualCode)
	if err != nil {
		return pairingCreateResponse{}, err
	}
	if desktopDeviceID == "" {
		desktopDeviceID = stableID("dev", pairingID+":desktop")
	}
	desktopCredentialID, err := randomID("cred")
	if err != nil {
		return pairingCreateResponse{}, err
	}
	deviceID := desktopDeviceID
	now := b.now().UTC()
	expiresAt := formatTimestamp(now.Add(reservationTTL))
	var created pairing
	err = b.withTx(ctx, func(tx *sql.Tx) error {
		if err := b.reclaimExpiredReservationsTx(ctx, tx, now); err != nil {
			return err
		}
		rows, err := tx.QueryContext(ctx, `SELECT id, label, secret_hash, secret_salt, expires_at, status, consumed_at, created_by, idempotency_key, request_hash FROM invitations WHERE status = 'active'`)
		if err != nil {
			return err
		}
		var matched invitation
		expired := false
		for rows.Next() {
			var candidate invitation
			if err := rows.Scan(&candidate.ID, &candidate.Label, &candidate.SecretHash, &candidate.SecretSalt, &candidate.ExpiresAt, &candidate.Status, &candidate.ConsumedAt, &candidate.CreatedBy, &candidate.IdempotencyKey, &candidate.RequestHash); err != nil {
				_ = rows.Close()
				return err
			}
			if !tokenMatches(b.cfg.TokenHashKey, candidate.SecretHash, candidate.SecretSalt, inviteCode) {
				continue
			}
			deadline, parseErr := parseTimestamp(candidate.ExpiresAt)
			if parseErr != nil || !deadline.After(now) {
				expired = true
				continue
			}
			matched = candidate
		}
		if err := rows.Err(); err != nil {
			_ = rows.Close()
			return err
		}
		_ = rows.Close()
		if matched.ID == "" {
			if expired {
				return errExpiredInvite
			}
			return errInvalidInvite
		}
		result, err := tx.ExecContext(ctx, `UPDATE seat_capacity SET seat_count = seat_count + 1, updated_at = ? WHERE id = ? AND seat_count < seat_limit`, formatTimestamp(now), seatCapacityID)
		if err := ensureRowsAffected(result, 1, err); err != nil {
			if strings.HasPrefix(err.Error(), "unexpected_rows_affected") {
				return errCapacityUnavailable
			}
			return err
		}
		result, err = tx.ExecContext(ctx, `UPDATE invitations SET status = 'consumed', consumed_at = ?, updated_at = ? WHERE id = ? AND status = 'active' AND expires_at > ?`, formatTimestamp(now), formatTimestamp(now), matched.ID, formatTimestamp(now))
		if err := ensureRowsAffected(result, 1, err); err != nil {
			if strings.HasPrefix(err.Error(), "unexpected_rows_affected") {
				return errInvalidInvite
			}
			return err
		}
		_, err = tx.ExecContext(ctx, `INSERT INTO pairings(id, created_at, updated_at, invitation_id, claim_secret_hash, claim_secret_salt, manual_code_hash, manual_code_salt, manual_attempts, state, expires_at, reservation_expires_at, desktop_device_id, desktop_device_label, ios_device_id, ios_device_label, desktop_public_key, ios_public_key, authentication_string, desktop_provider_user_id, ios_provider_user_id, desktop_provider_absent, ios_provider_absent, confirmed_at, revoked_at, seat_released, create_idempotency_key, create_request_hash) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, 'reserved', ?, ?, ?, ?, '', '', ?, '', '', '', '', 0, 0, '', '', 0, ?, ?)`, pairingID, formatTimestamp(now), formatTimestamp(now), matched.ID, claimDigest.Hash, claimDigest.Salt, manualDigest.Hash, manualDigest.Salt, expiresAt, expiresAt, deviceID, desktopDeviceLabel, desktopPublicKey, idempotencyKey, requestHash)
		if err != nil {
			return err
		}
		_, err = tx.ExecContext(ctx, `INSERT INTO device_credentials(id, created_at, updated_at, pairing_id, device_id, role, credential_hash, status, provider_user_id, issued_at, revoked_at, issued_idempotency_key) VALUES (?, ?, ?, ?, ?, 'desktop', ?, 'active', '', ?, '', ?)`, desktopCredentialID, formatTimestamp(now), formatTimestamp(now), pairingID, deviceID, credentialHash(desktopCredential), formatTimestamp(now), idempotencyKey)
		if err != nil {
			return err
		}
		created, err = loadPairing(ctx, tx, pairingID)
		return err
	})
	if err != nil {
		return pairingCreateResponse{}, err
	}
	result, err := b.pairingResponse(ctx, created)
	if err != nil {
		return pairingCreateResponse{}, err
	}
	return pairingCreateResponse{PairingResponse: result, ClaimSecret: claimSecret, ManualCode: manualCode, DesktopCredential: desktopCredential, BrokerURL: b.cfg.BrokerURL}, nil
}

func (b *Broker) replayPairingCreate(ctx context.Context, item pairing, idempotencyKey string) (pairingCreateResponse, error) {
	result, err := b.pairingResponse(ctx, item)
	if err != nil {
		return pairingCreateResponse{}, err
	}
	return pairingCreateResponse{
		PairingResponse:   result,
		ClaimSecret:       stableToken(b.cfg.TokenHashKey, "claim:"+item.ID, idempotencyKey),
		ManualCode:        stableManualCode(b.cfg.TokenHashKey, item.ID, idempotencyKey),
		DesktopCredential: stableToken(b.cfg.TokenHashKey, "desktop_pair_token:"+item.ID, idempotencyKey),
		BrokerURL:         b.cfg.BrokerURL,
	}, nil
}

type pairingResolutionResponse struct {
	PairingResponse pairingResponse
	BrokerURL       string
}

func (b *Broker) resolveManualCode(ctx context.Context, manualCode string) (pairingResolutionResponse, error) {
	item, err := loadPendingPairingByManualCode(ctx, b.db, b.cfg.TokenHashKey, manualCode)
	if err != nil {
		return pairingResolutionResponse{}, err
	}
	if err := b.expirePendingPairing(ctx, item); err != nil {
		return pairingResolutionResponse{}, err
	}
	result, err := b.pairingResponse(ctx, item)
	if err != nil {
		return pairingResolutionResponse{}, err
	}
	return pairingResolutionResponse{PairingResponse: result, BrokerURL: b.cfg.BrokerURL}, nil
}

func (b *Broker) claimPairing(ctx context.Context, pairingID, claimValue, iosDeviceID, iosDeviceLabel, iosPublicKey, idempotencyKey string) (claimResponse, error) {
	if !validID(pairingID, "pair-") || strings.TrimSpace(idempotencyKey) == "" {
		return claimResponse{}, errClaimMismatch
	}
	claimValue = strings.TrimSpace(claimValue)
	if claimValue == "" {
		return claimResponse{}, errClaimMismatch
	}
	claimSecret, manualCode := claimValue, ""
	compactCode := compactManualCode(claimValue)
	if len(compactCode) == 12 {
		claimSecret, manualCode = "", compactCode
	}
	if err := validatePublicKey(iosPublicKey); err != nil {
		return claimResponse{}, err
	}
	iosDeviceID = strings.TrimSpace(iosDeviceID)
	iosDeviceLabel = strings.TrimSpace(iosDeviceLabel)
	if len(iosDeviceID) > 256 || len(iosDeviceLabel) > 256 {
		return claimResponse{}, errInvalidRequest
	}
	requestHash := requestHash(ProtocolVersion, pairingID, claimSecret, manualCode, iosDeviceID, iosDeviceLabel, iosPublicKey)
	if existing, err := loadPairing(ctx, b.db, pairingID); err == nil {
		if err := b.expirePendingPairing(ctx, existing); err != nil {
			return claimResponse{}, err
		}
		if existing.State == "expired" || existing.SeatReleased {
			return claimResponse{}, errClaimExpired
		}
		if existing.ClaimIdempotencyKey != "" {
			if existing.ClaimIdempotencyKey != idempotencyKey || existing.ClaimRequestHash != requestHash || existing.IOSPublicKey != iosPublicKey {
				return claimResponse{}, errInvalidRequest
			}
			result, pairErr := b.pairingResponse(ctx, existing)
			if pairErr != nil {
				return claimResponse{}, pairErr
			}
			return claimResponse{PairingResponse: result, IOSCredential: stableToken(b.cfg.TokenHashKey, "ios_claim_token:"+pairingID, idempotencyKey)}, nil
		}
	} else if !isNotFound(err) {
		return claimResponse{}, err
	}
	now := b.now().UTC()
	iosCredential := stableToken(b.cfg.TokenHashKey, "ios_claim_token:"+pairingID, idempotencyKey)
	iosCredentialID, err := randomID("cred")
	if err != nil {
		return claimResponse{}, err
	}
	if iosDeviceID == "" {
		iosDeviceID = stableID("dev", pairingID+":"+idempotencyKey)
	}
	var updated pairing
	var claimErr error
	err = b.withTx(ctx, func(tx *sql.Tx) error {
		if err := b.reclaimExpiredReservationsTx(ctx, tx, now); err != nil {
			return err
		}
		item, err := loadPairing(ctx, tx, pairingID)
		if isNotFound(err) {
			claimErr = errClaimMismatch
			return nil
		}
		if err != nil {
			return err
		}
		if item.State == "revoked" || item.SeatReleased {
			claimErr = errRevoked
			return nil
		}
		deadline, parseErr := parseTimestamp(item.ReservationExpiresAt)
		if parseErr != nil || !deadline.After(now) {
			if err := b.releaseSeatTx(ctx, tx, item, now); err != nil {
				return err
			}
			claimErr = errClaimExpired
			return nil
		}
		if manualCode != "" {
			if item.ManualAttempts >= manualAttempts {
				if err := b.releaseSeatTx(ctx, tx, item, now); err != nil {
					return err
				}
				claimErr = errClaimAttempts
				return nil
			}
			if !tokenMatches(b.cfg.TokenHashKey, item.ManualCodeHash, item.ManualCodeSalt, manualCode) {
				attempts := item.ManualAttempts + 1
				if _, err := tx.ExecContext(ctx, `UPDATE pairings SET manual_attempts = ?, updated_at = ? WHERE id = ?`, attempts, formatTimestamp(now), item.ID); err != nil {
					return err
				}
				if attempts >= manualAttempts {
					if err := b.releaseSeatTx(ctx, tx, item, now); err != nil {
						return err
					}
					claimErr = errClaimAttempts
				} else {
					claimErr = errClaimMismatch
				}
				return nil
			}
		} else if !tokenMatches(b.cfg.TokenHashKey, item.ClaimSecretHash, item.ClaimSecretSalt, claimSecret) {
			claimErr = errClaimMismatch
			return nil
		}
		if item.IOSPublicKey != "" {
			claimErr = errClaimMismatch
			return nil
		}
		sas := authenticationString(item.ID, item.DesktopPublicKey, iosPublicKey)
		if _, err := tx.ExecContext(ctx, `UPDATE pairings SET state = 'awaiting_desktop_confirmation', ios_device_id = ?, ios_device_label = ?, ios_public_key = ?, authentication_string = ?, claim_idempotency_key = ?, claim_request_hash = ?, updated_at = ? WHERE id = ?`, iosDeviceID, iosDeviceLabel, iosPublicKey, sas, idempotencyKey, requestHash, formatTimestamp(now), item.ID); err != nil {
			return err
		}
		if _, err := tx.ExecContext(ctx, `INSERT INTO device_credentials(id, created_at, updated_at, pairing_id, device_id, role, credential_hash, status, provider_user_id, issued_at, revoked_at, issued_idempotency_key) VALUES (?, ?, ?, ?, ?, 'ios', ?, 'active', '', ?, '', ?)`, iosCredentialID, formatTimestamp(now), formatTimestamp(now), item.ID, iosDeviceID, credentialHash(iosCredential), formatTimestamp(now), idempotencyKey); err != nil {
			return err
		}
		updated, err = loadPairing(ctx, tx, item.ID)
		return err
	})
	if err != nil {
		return claimResponse{}, err
	}
	if claimErr != nil {
		return claimResponse{}, claimErr
	}
	result, err := b.pairingResponse(ctx, updated)
	if err != nil {
		return claimResponse{}, err
	}
	return claimResponse{PairingResponse: result, IOSCredential: iosCredential}, nil
}

func (b *Broker) authenticateDevice(ctx context.Context, pairingID, bearer, deviceID string) (pairing, deviceCredential, error) {
	if !validID(pairingID, "pair-") || strings.TrimSpace(bearer) == "" {
		return pairing{}, deviceCredential{}, errCredentialDenied
	}
	item, err := loadPairing(ctx, b.db, pairingID)
	if isNotFound(err) {
		return pairing{}, deviceCredential{}, errCredentialDenied
	}
	if err != nil {
		return pairing{}, deviceCredential{}, err
	}
	if err := b.expirePendingPairing(ctx, item); err != nil {
		return pairing{}, deviceCredential{}, err
	}
	if item.State == "expired" || item.SeatReleased && item.RevocationReceiptID == "" {
		return pairing{}, deviceCredential{}, errClaimExpired
	}
	if item.State == "revoked" || item.SeatReleased {
		return pairing{}, deviceCredential{}, errRevoked
	}
	return b.findCredential(ctx, item, bearer, deviceID, true)
}

func (b *Broker) authenticateForRevoke(ctx context.Context, pairingID, bearer string) (pairing, deviceCredential, error) {
	if !validID(pairingID, "pair-") || strings.TrimSpace(bearer) == "" {
		return pairing{}, deviceCredential{}, errCredentialDenied
	}
	item, err := loadPairing(ctx, b.db, pairingID)
	if isNotFound(err) {
		return pairing{}, deviceCredential{}, errCredentialDenied
	}
	if err != nil {
		return pairing{}, deviceCredential{}, err
	}
	if err := b.expirePendingPairing(ctx, item); err != nil {
		return pairing{}, deviceCredential{}, err
	}
	if item.State == "expired" || item.SeatReleased && item.RevocationReceiptID == "" {
		return pairing{}, deviceCredential{}, errClaimExpired
	}
	if item.State != "revoked" && !item.SeatReleased {
		return b.findCredential(ctx, item, bearer, "", true)
	}
	return b.findCredential(ctx, item, bearer, "", false)
}

func (b *Broker) expirePendingPairing(ctx context.Context, item pairing) error {
	if item.State == "expired" || item.SeatReleased && item.RevocationReceiptID == "" {
		return errClaimExpired
	}
	if item.State != "reserved" && item.State != "awaiting_desktop_confirmation" {
		return nil
	}
	deadline, err := parseTimestamp(item.ReservationExpiresAt)
	if err == nil && deadline.After(b.now().UTC()) {
		return nil
	}
	now := b.now().UTC()
	err = b.withTx(ctx, func(tx *sql.Tx) error {
		current, loadErr := loadPairing(ctx, tx, item.ID)
		if loadErr != nil {
			return loadErr
		}
		if current.SeatReleased || current.State != "reserved" && current.State != "awaiting_desktop_confirmation" {
			return nil
		}
		currentDeadline, parseErr := parseTimestamp(current.ReservationExpiresAt)
		if parseErr == nil && currentDeadline.After(now) {
			return nil
		}
		return b.releaseSeatTx(ctx, tx, current, now)
	})
	if err != nil {
		return err
	}
	return errClaimExpired
}

func (b *Broker) findCredential(ctx context.Context, item pairing, bearer, deviceID string, activeOnly bool) (pairing, deviceCredential, error) {
	rows, err := b.db.QueryContext(ctx, `SELECT id, pairing_id, device_id, role, credential_hash, status, provider_user_id, issued_at, revoked_at FROM device_credentials WHERE pairing_id = ?`, item.ID)
	if err != nil {
		return pairing{}, deviceCredential{}, err
	}
	defer rows.Close()
	want := credentialHash(bearer)
	var match deviceCredential
	found := false
	for rows.Next() {
		var candidate deviceCredential
		if err := rows.Scan(&candidate.ID, &candidate.PairingID, &candidate.DeviceID, &candidate.Role, &candidate.CredentialHash, &candidate.Status, &candidate.ProviderUserID, &candidate.IssuedAt, &candidate.RevokedAt); err != nil {
			return pairing{}, deviceCredential{}, err
		}
		if (activeOnly && candidate.Status != "active") || (deviceID != "" && candidate.DeviceID != deviceID) || !constantTimeEqual(candidate.CredentialHash, want) || found {
			continue
		}
		match = candidate
		found = true
	}
	if err := rows.Err(); err != nil {
		return pairing{}, deviceCredential{}, err
	}
	if !found {
		return pairing{}, deviceCredential{}, errCredentialDenied
	}
	return item, match, nil
}

func (b *Broker) readPairing(ctx context.Context, pairingID, bearer string) (pairingResponse, *activationResponse, error) {
	b.providerLifecycle.Lock()
	defer b.providerLifecycle.Unlock()

	item, device, err := b.authenticateDevice(ctx, pairingID, bearer, "")
	if err != nil {
		return pairingResponse{}, nil, err
	}
	activation, err := b.deviceActivation(ctx, item, device)
	if err != nil {
		return pairingResponse{}, nil, err
	}
	response, err := b.pairingResponse(ctx, item)
	return response, activation, err
}

func (b *Broker) deviceActivation(ctx context.Context, item pairing, device deviceCredential) (*activationResponse, error) {
	providerUserID, peerProviderUserID, peerPublicKey, err := providerIdentity(item, device)
	if err != nil {
		return nil, err
	}
	activation := activationResponse{
		DeviceID:           device.DeviceID,
		ProviderUserID:     providerUserID,
		PeerProviderUserID: peerProviderUserID,
		PeerPublicKey:      peerPublicKey,
		SDKAppID:           b.provider.SDKAppID(),
		PushBusinessID:     b.provider.PushBusinessID(),
	}
	if device.Role == "desktop" {
		activation.DeviceLabel = item.DesktopDeviceLabel
		activation.PeerDeviceID = item.IOSDeviceID
		activation.PeerDeviceLabel = item.IOSDeviceLabel
	} else {
		activation.DeviceLabel = item.IOSDeviceLabel
		activation.PeerDeviceID = item.DesktopDeviceID
		activation.PeerDeviceLabel = item.DesktopDeviceLabel
	}
	if item.State != "active" {
		return nil, nil
	}
	if providerUserID == "" {
		return nil, errNotConfirmed
	}
	sig, expires, err := b.provider.SignUserSig(ctx, providerUserID, b.now().UTC(), userSigTTL)
	if err != nil {
		return nil, err
	}
	activation.UserSig = sig
	activation.UserSigExpiresAt = formatTimestamp(expires)
	return &activation, nil
}

func providerIdentity(item pairing, device deviceCredential) (providerUserID, peerProviderUserID, peerPublicKey string, err error) {
	switch device.Role {
	case "desktop":
		return item.DesktopProviderUserID, item.IOSProviderUserID, item.IOSPublicKey, nil
	case "ios":
		return item.IOSProviderUserID, item.DesktopProviderUserID, item.DesktopPublicKey, nil
	default:
		return "", "", "", errCredentialDenied
	}
}

func (b *Broker) confirmPairing(ctx context.Context, pairingID, bearer, authString, idempotencyKey string) (pairingResponse, error) {
	b.providerLifecycle.Lock()
	defer b.providerLifecycle.Unlock()

	item, device, err := b.authenticateDevice(ctx, pairingID, bearer, "")
	if err != nil {
		return pairingResponse{}, err
	}
	if device.Role != "desktop" {
		return pairingResponse{}, errCredentialDenied
	}
	authString = strings.TrimSpace(authString)
	if item.AuthenticationString == "" || len(item.AuthenticationString) != len(authString) || subtle.ConstantTimeCompare([]byte(item.AuthenticationString), []byte(authString)) != 1 {
		return pairingResponse{}, errAuthentication
	}
	requestHash := requestHash(ProtocolVersion, pairingID, authString)
	if item.ConfirmIdempotencyKey != "" && (item.ConfirmIdempotencyKey != idempotencyKey || item.ConfirmRequestHash != requestHash) {
		return pairingResponse{}, errInvalidRequest
	}
	if item.State == "active" {
		return b.pairingResponse(ctx, item)
	}
	if item.IOSPublicKey == "" {
		return pairingResponse{}, errNotConfirmed
	}
	if item.State == "revoking" || item.State == "provider_reclaim_pending" || item.State == "revoked" {
		return pairingResponse{}, errRevoked
	}
	now := b.now().UTC()
	plannedPair := b.provider.PairIDs(pairingID)
	err = b.withTx(ctx, func(tx *sql.Tx) error {
		current, err := loadPairing(ctx, tx, pairingID)
		if err != nil {
			return err
		}
		if current.State == "revoked" || current.SeatReleased {
			return errRevoked
		}
		if current.IOSPublicKey == "" {
			return errNotConfirmed
		}
		if current.State == "reserved" || current.State == "awaiting_desktop_confirmation" {
			deadline, parseErr := parseTimestamp(current.ReservationExpiresAt)
			if parseErr != nil || !deadline.After(now) {
				if err := b.releaseSeatTx(ctx, tx, current, now); err != nil {
					return err
				}
				return errClaimExpired
			}
		}
		if _, err := tx.ExecContext(ctx, `UPDATE pairings SET state = 'provisioning', desktop_provider_user_id = ?, ios_provider_user_id = ?, desktop_provider_absent = 0, ios_provider_absent = 0, confirm_idempotency_key = ?, confirm_request_hash = ?, updated_at = ? WHERE id = ?`, plannedPair.DesktopUserID, plannedPair.IOSUserID, idempotencyKey, requestHash, formatTimestamp(now), pairingID); err != nil {
			return err
		}
		_, err = tx.ExecContext(ctx, `UPDATE device_credentials SET provider_user_id = CASE role WHEN 'desktop' THEN ? WHEN 'ios' THEN ? ELSE provider_user_id END, updated_at = ? WHERE pairing_id = ?`, plannedPair.DesktopUserID, plannedPair.IOSUserID, formatTimestamp(now), pairingID)
		return err
	})
	if err != nil {
		return pairingResponse{}, err
	}
	providerPair, err := b.provider.ProvisionPair(ctx, pairingID)
	if err != nil {
		if persistErr := b.persistProviderReclaimPending(ctx, pairingID, providerPair); persistErr != nil {
			return pairingResponse{}, errors.Join(err, persistErr)
		}
		return pairingResponse{}, err
	}
	now = b.now().UTC()
	var active pairing
	err = b.withTx(ctx, func(tx *sql.Tx) error {
		current, err := loadPairing(ctx, tx, pairingID)
		if err != nil {
			return err
		}
		if current.State == "revoked" || current.SeatReleased {
			return errRevoked
		}
		_, err = tx.ExecContext(ctx, `UPDATE pairings SET state = 'active', desktop_provider_user_id = ?, ios_provider_user_id = ?, desktop_provider_absent = 0, ios_provider_absent = 0, confirmed_at = ?, updated_at = ? WHERE id = ?`, providerPair.DesktopUserID, providerPair.IOSUserID, formatTimestamp(now), formatTimestamp(now), pairingID)
		if err != nil {
			return err
		}
		if _, err := tx.ExecContext(ctx, `UPDATE device_credentials SET provider_user_id = ?, updated_at = ? WHERE pairing_id = ? AND role = 'desktop'`, providerPair.DesktopUserID, formatTimestamp(now), pairingID); err != nil {
			return err
		}
		if _, err := tx.ExecContext(ctx, `UPDATE device_credentials SET provider_user_id = ?, updated_at = ? WHERE pairing_id = ? AND role = 'ios'`, providerPair.IOSUserID, formatTimestamp(now), pairingID); err != nil {
			return err
		}
		active, err = loadPairing(ctx, tx, pairingID)
		return err
	})
	if err != nil {
		if persistErr := b.persistProviderReclaimPending(ctx, pairingID, providerPair); persistErr != nil {
			return pairingResponse{}, errors.Join(err, persistErr)
		}
		return pairingResponse{}, err
	}
	return b.pairingResponse(ctx, active)
}

func (b *Broker) persistProviderReclaimPending(ctx context.Context, pairingID string, providerPair providerPair) error {
	if providerPair.DesktopUserID == "" || providerPair.IOSUserID == "" {
		providerPair = b.provider.PairIDs(pairingID)
	}
	now := b.now().UTC()
	_, err := b.db.ExecContext(ctx, `UPDATE pairings SET state = 'provider_reclaim_pending', desktop_provider_user_id = ?, ios_provider_user_id = ?, desktop_provider_absent = 0, ios_provider_absent = 0, updated_at = ? WHERE id = ? AND seat_released = 0`, providerPair.DesktopUserID, providerPair.IOSUserID, formatTimestamp(now), pairingID)
	return err
}

func credentialOperationID(pairingID, deviceID, idempotencyKey string) string {
	return stableID("remote-credential", pairingID+"\x00"+deviceID+"\x00"+idempotencyKey)
}

func credentialRequestHash(pairingID, deviceID, role string) string {
	return requestHash(ProtocolVersion, pairingID, deviceID, role)
}

func validateCredentialIssue(issue credentialIssue, item pairing, device deviceCredential, reqHash, idempotencyKey, providerUserID, peerProviderUserID string, sdkAppID int64) error {
	issuedAt, issuedErr := parseTimestamp(issue.IssuedAt)
	expiresAt, expiresErr := parseTimestamp(issue.UserSigExpiresAt)
	if issuedErr != nil || expiresErr != nil || !expiresAt.Equal(issuedAt.Add(userSigTTL)) {
		return errInvalidRequest
	}
	if issue.PairingID != item.ID || issue.DeviceID != device.DeviceID || issue.Role != device.Role || issue.RequestHash != reqHash || issue.IdempotencyKeyHash != credentialHash(idempotencyKey) || issue.ProviderUserID != providerUserID || issue.PeerProviderUserID != peerProviderUserID || issue.SDKAppID != sdkAppID {
		return errInvalidRequest
	}
	return nil
}

func (b *Broker) prepareCredentialIssue(ctx context.Context, item pairing, device deviceCredential, idempotencyKey string) (credentialIssue, error) {
	idempotencyKey = strings.TrimSpace(idempotencyKey)
	if idempotencyKey == "" {
		return credentialIssue{}, errInvalidRequest
	}
	providerUserID, peerProviderUserID, _, err := providerIdentity(item, device)
	if err != nil {
		return credentialIssue{}, err
	}
	if providerUserID == "" {
		return credentialIssue{}, errNotConfirmed
	}
	requestHashValue := credentialRequestHash(item.ID, device.DeviceID, device.Role)
	operationID := credentialOperationID(item.ID, device.DeviceID, idempotencyKey)
	now := b.now().UTC().Truncate(time.Second)
	var issue credentialIssue
	err = b.withTx(ctx, func(tx *sql.Tx) error {
		currentPairing, err := loadPairing(ctx, tx, item.ID)
		if err != nil {
			return err
		}
		if currentPairing.State == "revoked" || currentPairing.SeatReleased {
			return errRevoked
		}
		if currentPairing.State != "active" {
			return errNotConfirmed
		}
		currentDevice, err := loadCredential(ctx, tx, device.ID)
		if err != nil {
			return err
		}
		if currentDevice.PairingID != item.ID || currentDevice.DeviceID != device.DeviceID || currentDevice.Role != device.Role || currentDevice.Status != "active" {
			return errCredentialDenied
		}
		currentProviderUserID, currentPeerProviderUserID, _, identityErr := providerIdentity(currentPairing, currentDevice)
		if identityErr != nil || currentProviderUserID != providerUserID || currentPeerProviderUserID != peerProviderUserID {
			return errInvalidRequest
		}
		if existing, getErr := loadCredentialIssue(ctx, tx, operationID); getErr == nil {
			issue = existing
			return validateCredentialIssue(issue, item, currentDevice, requestHashValue, idempotencyKey, providerUserID, peerProviderUserID, b.provider.SDKAppID())
		} else if !isNotFound(getErr) {
			return getErr
		}
		issue = credentialIssue{
			PairingID:          item.ID,
			DeviceID:           device.DeviceID,
			Role:               device.Role,
			RequestHash:        requestHashValue,
			IdempotencyKeyHash: credentialHash(idempotencyKey),
			ProviderUserID:     providerUserID,
			PeerProviderUserID: peerProviderUserID,
			SDKAppID:           b.provider.SDKAppID(),
			IssuedAt:           formatTimestamp(now),
			UserSigExpiresAt:   formatTimestamp(now.Add(userSigTTL)),
		}
		_, err = tx.ExecContext(ctx, `INSERT INTO credential_operations(operation_id, created_at, updated_at, pairing_id, device_id, role, request_hash, idempotency_key_hash, provider_user_id, peer_provider_user_id, sdk_app_id, issued_at, usersig_expires_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`, operationID, formatTimestamp(now), formatTimestamp(now), issue.PairingID, issue.DeviceID, issue.Role, issue.RequestHash, issue.IdempotencyKeyHash, issue.ProviderUserID, issue.PeerProviderUserID, issue.SDKAppID, issue.IssuedAt, issue.UserSigExpiresAt)
		return err
	})
	if err == nil {
		return issue, nil
	}
	if isConstraint(err) {
		if existing, getErr := loadCredentialIssue(ctx, b.db, operationID); getErr == nil {
			if validateErr := validateCredentialIssue(existing, item, device, requestHashValue, idempotencyKey, providerUserID, peerProviderUserID, b.provider.SDKAppID()); validateErr != nil {
				return credentialIssue{}, validateErr
			}
			return existing, nil
		}
	}
	return credentialIssue{}, err
}

func (b *Broker) issueCredentials(ctx context.Context, item pairing, device deviceCredential, idempotencyKey string) (credentialResponse, error) {
	issue, err := b.prepareCredentialIssue(ctx, item, device, idempotencyKey)
	if err != nil {
		return credentialResponse{}, err
	}
	issuedAt, err := parseTimestamp(issue.IssuedAt)
	if err != nil {
		return credentialResponse{}, errInvalidRequest
	}
	expiresAt, err := parseTimestamp(issue.UserSigExpiresAt)
	if err != nil {
		return credentialResponse{}, errInvalidRequest
	}
	sig, providerExpires, err := b.provider.SignUserSig(ctx, issue.ProviderUserID, issuedAt, userSigTTL)
	if err != nil {
		return credentialResponse{}, err
	}
	if !providerExpires.UTC().Equal(expiresAt) {
		return credentialResponse{}, errProviderUnavailable
	}
	return credentialResponse{
		Provider:           ProviderName,
		SDKAppID:           issue.SDKAppID,
		PushBusinessID:     b.provider.PushBusinessID(),
		ProviderUserID:     issue.ProviderUserID,
		PeerProviderUserID: issue.PeerProviderUserID,
		UserSig:            sig,
		UserSigExpiresAt:   issue.UserSigExpiresAt,
	}, nil
}

func (b *Broker) refreshCredentials(ctx context.Context, pairingID, bearer, deviceID, idempotencyKey string) (credentialResponse, error) {
	b.providerLifecycle.Lock()
	defer b.providerLifecycle.Unlock()

	item, device, err := b.authenticateDevice(ctx, pairingID, bearer, deviceID)
	if err != nil {
		return credentialResponse{}, err
	}
	return b.issueCredentials(ctx, item, device, idempotencyKey)
}

func (b *Broker) revokePairing(ctx context.Context, pairingID, bearer, idempotencyKey string) (revokeResponse, int, error) {
	b.providerLifecycle.Lock()
	defer b.providerLifecycle.Unlock()

	item, _, err := b.authenticateForRevoke(ctx, pairingID, bearer)
	if err != nil {
		return revokeResponse{}, 0, err
	}
	requestHashValue := requestHash(ProtocolVersion, pairingID)
	if item.RevokeIdempotencyKey == idempotencyKey && item.RevokeRequestHash != requestHashValue {
		return revokeResponse{}, 0, errInvalidRequest
	}
	if item.State == "revoked" || item.SeatReleased {
		return b.revokeResponse(item), 200, nil
	}
	now := b.now().UTC()
	err = b.withTx(ctx, func(tx *sql.Tx) error {
		current, err := loadPairing(ctx, tx, pairingID)
		if err != nil {
			return err
		}
		if current.State == "revoked" || current.SeatReleased {
			return nil
		}
		receiptID := current.RevocationReceiptID
		receiptHash := current.RevocationReceiptHash
		receiptSalt := current.RevocationReceiptSalt
		if receiptID == "" {
			receiptID = stableID("rev", pairingID)
			receiptToken := stableToken(b.cfg.TokenHashKey, "revocation-receipt:"+receiptID, pairingID)
			digest, err := makeTokenDigest(b.cfg.TokenHashKey, receiptToken)
			if err != nil {
				return err
			}
			receiptHash, receiptSalt = digest.Hash, digest.Salt
		}
		_, err = tx.ExecContext(ctx, `UPDATE pairings SET state = 'revoking', revoke_idempotency_key = ?, revoke_request_hash = ?, revocation_receipt_id = ?, revocation_receipt_hash = ?, revocation_receipt_salt = ?, updated_at = ? WHERE id = ? AND seat_released = 0`, idempotencyKey, requestHashValue, receiptID, receiptHash, receiptSalt, formatTimestamp(now), pairingID)
		return err
	})
	if err != nil {
		return revokeResponse{}, 0, err
	}
	item, err = loadPairing(ctx, b.db, pairingID)
	if err != nil {
		return revokeResponse{}, 0, err
	}
	desktopAbsent, desktopErr := b.reclaimProviderUser(ctx, item.DesktopProviderUserID, item.DesktopProviderAbsent)
	iosAbsent, iosErr := b.reclaimProviderUser(ctx, item.IOSProviderUserID, item.IOSProviderAbsent)
	now = b.now().UTC()
	var final pairing
	err = b.withTx(ctx, func(tx *sql.Tx) error {
		current, err := loadPairing(ctx, tx, pairingID)
		if err != nil {
			return err
		}
		if current.DesktopProviderUserID == "" {
			desktopAbsent = true
		} else {
			desktopAbsent = desktopAbsent || current.DesktopProviderAbsent
		}
		if current.IOSProviderUserID == "" {
			iosAbsent = true
		} else {
			iosAbsent = iosAbsent || current.IOSProviderAbsent
		}
		state := "provider_reclaim_pending"
		revokedAt := current.RevokedAt
		seatReleased := current.SeatReleased
		if desktopAbsent && iosAbsent {
			state = "revoked"
			revokedAt = formatTimestamp(now)
			seatReleased = true
		}
		_, err = tx.ExecContext(ctx, `UPDATE pairings SET state = ?, desktop_provider_absent = ?, ios_provider_absent = ?, revoked_at = ?, seat_released = ?, updated_at = ? WHERE id = ?`, state, boolInt(desktopAbsent), boolInt(iosAbsent), revokedAt, boolInt(seatReleased), formatTimestamp(now), pairingID)
		if err != nil {
			return err
		}
		if seatReleased && !current.SeatReleased {
			if _, err := tx.ExecContext(ctx, `UPDATE seat_capacity SET seat_count = CASE WHEN seat_count > 0 THEN seat_count - 1 ELSE 0 END, updated_at = ? WHERE id = ?`, formatTimestamp(now), seatCapacityID); err != nil {
				return err
			}
			if _, err := tx.ExecContext(ctx, `UPDATE device_credentials SET status = 'revoked', revoked_at = ?, updated_at = ? WHERE pairing_id = ?`, formatTimestamp(now), formatTimestamp(now), pairingID); err != nil {
				return err
			}
		}
		final, err = loadPairing(ctx, tx, pairingID)
		return err
	})
	if err != nil {
		return revokeResponse{}, 0, err
	}
	_ = desktopErr
	_ = iosErr
	status := 202
	if final.SeatReleased {
		status = 200
	}
	return b.revokeResponse(final), status, nil
}

func (b *Broker) reclaimProviderUser(ctx context.Context, providerID string, alreadyAbsent bool) (bool, error) {
	if providerID == "" || alreadyAbsent {
		return true, nil
	}
	var firstErr error
	if err := b.provider.KickUser(ctx, providerID); err != nil {
		firstErr = err
	}
	if err := b.provider.DeleteUser(ctx, providerID); err != nil && firstErr == nil {
		firstErr = err
	}
	absent, err := b.provider.UserAbsent(ctx, providerID)
	if err != nil && firstErr == nil {
		firstErr = err
	}
	if !absent && firstErr == nil {
		firstErr = errProviderUnavailable
	}
	return absent, firstErr
}

func (b *Broker) readRevocation(ctx context.Context, receiptID, receiptToken string) (revocationReadResponse, error) {
	if !validID(receiptID, "rev-") || strings.TrimSpace(receiptToken) == "" {
		return revocationReadResponse{}, errCredentialDenied
	}
	item, err := loadPairingByReceipt(ctx, b.db, receiptID)
	if isNotFound(err) {
		return revocationReadResponse{}, errCredentialDenied
	}
	if err != nil {
		return revocationReadResponse{}, err
	}
	if !tokenMatches(b.cfg.TokenHashKey, item.RevocationReceiptHash, item.RevocationReceiptSalt, receiptToken) {
		return revocationReadResponse{}, errCredentialDenied
	}
	return revocationReadResponse{PairingID: item.ID, State: item.State, DesktopAbsent: item.DesktopProviderAbsent, IOSAbsent: item.IOSProviderAbsent, SeatReleased: item.SeatReleased}, nil
}

func loadPairingByReceipt(ctx context.Context, q queryer, receiptID string) (pairing, error) {
	return scanPairing(q.QueryRowContext(ctx, "SELECT "+pairingColumns+" FROM pairings WHERE revocation_receipt_id = ?", receiptID))
}

func (b *Broker) pairingResponse(ctx context.Context, item pairing) (pairingResponse, error) {
	seat, err := loadSeat(ctx, b.db)
	if err != nil {
		return pairingResponse{}, err
	}
	return pairingResponse{
		PairingID:             item.ID,
		State:                 item.State,
		DesktopPublicKey:      item.DesktopPublicKey,
		IOSPublicKey:          item.IOSPublicKey,
		AuthenticationString:  item.AuthenticationString,
		ExpiresAt:             item.ExpiresAt,
		ReservationExpiresAt:  item.ReservationExpiresAt,
		DesktopProviderUserID: item.DesktopProviderUserID,
		IOSProviderUserID:     item.IOSProviderUserID,
		Seat:                  seat,
	}, nil
}

func (b *Broker) revokeResponse(item pairing) revokeResponse {
	return revokeResponse{PairingID: item.ID, State: item.State, ReceiptID: item.RevocationReceiptID, ReceiptToken: stableToken(b.cfg.TokenHashKey, "revocation-receipt:"+item.RevocationReceiptID, item.ID)}
}

func boolInt(value bool) int {
	if value {
		return 1
	}
	return 0
}
