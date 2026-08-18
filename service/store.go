package service

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"strings"
	"time"
)

type queryer interface {
	ExecContext(context.Context, string, ...any) (sql.Result, error)
	QueryContext(context.Context, string, ...any) (*sql.Rows, error)
	QueryRowContext(context.Context, string, ...any) *sql.Row
}

const pairingColumns = `id, invitation_id, claim_secret_hash, claim_secret_salt,
manual_code_hash, manual_code_salt, manual_attempts, state, expires_at,
reservation_expires_at, desktop_device_id, desktop_device_label, ios_device_id,
ios_device_label, desktop_public_key, ios_public_key, authentication_string,
desktop_provider_user_id, ios_provider_user_id, desktop_provider_absent,
ios_provider_absent, confirmed_at, revoked_at, seat_released,
create_idempotency_key, create_request_hash, claim_idempotency_key, claim_request_hash,
confirm_idempotency_key, confirm_request_hash, revoke_idempotency_key, revoke_request_hash,
revocation_receipt_id, revocation_receipt_hash, revocation_receipt_salt`

func scanPairing(row *sql.Row) (pairing, error) {
	var result pairing
	var desktopAbsent, iosAbsent, seatReleased int
	err := row.Scan(
		&result.ID, &result.InvitationID, &result.ClaimSecretHash, &result.ClaimSecretSalt,
		&result.ManualCodeHash, &result.ManualCodeSalt, &result.ManualAttempts, &result.State,
		&result.ExpiresAt, &result.ReservationExpiresAt, &result.DesktopDeviceID,
		&result.DesktopDeviceLabel, &result.IOSDeviceID, &result.IOSDeviceLabel,
		&result.DesktopPublicKey, &result.IOSPublicKey, &result.AuthenticationString,
		&result.DesktopProviderUserID, &result.IOSProviderUserID, &desktopAbsent,
		&iosAbsent, &result.ConfirmedAt, &result.RevokedAt, &seatReleased,
		&result.CreateIdempotencyKey, &result.CreateRequestHash, &result.ClaimIdempotencyKey,
		&result.ClaimRequestHash, &result.ConfirmIdempotencyKey, &result.ConfirmRequestHash,
		&result.RevokeIdempotencyKey, &result.RevokeRequestHash, &result.RevocationReceiptID,
		&result.RevocationReceiptHash, &result.RevocationReceiptSalt,
	)
	result.DesktopProviderAbsent = desktopAbsent != 0
	result.IOSProviderAbsent = iosAbsent != 0
	result.SeatReleased = seatReleased != 0
	return result, err
}

func loadPairing(ctx context.Context, q queryer, id string) (pairing, error) {
	return scanPairing(q.QueryRowContext(ctx, "SELECT "+pairingColumns+" FROM pairings WHERE id = ?", id))
}

func loadPendingPairingByManualCode(ctx context.Context, q queryer, tokenHashKey []byte, manualCode string) (pairing, error) {
	manualCode, valid := normalizeManualCode(manualCode)
	if !valid {
		return pairing{}, errClaimMismatch
	}
	rows, err := q.QueryContext(ctx, `SELECT id, manual_code_hash, manual_code_salt FROM pairings WHERE state = 'reserved' AND seat_released = 0`)
	if err != nil {
		return pairing{}, err
	}
	defer rows.Close()
	matchedID := ""
	for rows.Next() {
		var id, hash, salt string
		if err := rows.Scan(&id, &hash, &salt); err != nil {
			return pairing{}, err
		}
		if tokenMatches(tokenHashKey, hash, salt, manualCode) {
			if matchedID != "" {
				return pairing{}, errClaimMismatch
			}
			matchedID = id
		}
	}
	if err := rows.Err(); err != nil {
		return pairing{}, err
	}
	if matchedID == "" {
		return pairing{}, errClaimMismatch
	}
	return loadPairing(ctx, q, matchedID)
}

func scanCredential(row *sql.Row) (deviceCredential, error) {
	var result deviceCredential
	return result, row.Scan(&result.ID, &result.PairingID, &result.DeviceID, &result.Role, &result.CredentialHash, &result.Status, &result.ProviderUserID, &result.IssuedAt, &result.RevokedAt)
}

func loadCredential(ctx context.Context, q queryer, id string) (deviceCredential, error) {
	return scanCredential(q.QueryRowContext(ctx, `SELECT id, pairing_id, device_id, role, credential_hash, status, provider_user_id, issued_at, revoked_at FROM device_credentials WHERE id = ?`, id))
}

func loadSeat(ctx context.Context, q queryer) (seatState, error) {
	var result seatState
	err := q.QueryRowContext(ctx, `SELECT seat_count, seat_limit, warning_threshold FROM seat_capacity WHERE id = ?`, seatCapacityID).Scan(&result.Count, &result.Limit, &result.WarningThreshold)
	return result, err
}

func loadInvitation(ctx context.Context, q queryer, id string) (invitation, error) {
	var result invitation
	err := q.QueryRowContext(ctx, `SELECT id, label, secret_hash, secret_salt, expires_at, status, consumed_at, created_by, idempotency_key, request_hash FROM invitations WHERE id = ?`, id).Scan(
		&result.ID, &result.Label, &result.SecretHash, &result.SecretSalt, &result.ExpiresAt, &result.Status, &result.ConsumedAt, &result.CreatedBy, &result.IdempotencyKey, &result.RequestHash,
	)
	return result, err
}

func loadCredentialIssue(ctx context.Context, q queryer, operationID string) (credentialIssue, error) {
	var result credentialIssue
	err := q.QueryRowContext(ctx, `SELECT pairing_id, device_id, role, request_hash, idempotency_key_hash, provider_user_id, peer_provider_user_id, sdk_app_id, issued_at, usersig_expires_at FROM credential_operations WHERE operation_id = ?`, operationID).Scan(
		&result.PairingID, &result.DeviceID, &result.Role, &result.RequestHash, &result.IdempotencyKeyHash, &result.ProviderUserID, &result.PeerProviderUserID, &result.SDKAppID, &result.IssuedAt, &result.UserSigExpiresAt,
	)
	return result, err
}

func isNotFound(err error) bool { return errors.Is(err, sql.ErrNoRows) }

func isConstraint(err error) bool {
	message := strings.ToLower(errString(err))
	return strings.Contains(message, "constraint") || strings.Contains(message, "unique")
}

func isRetryableDB(err error) bool {
	message := strings.ToLower(errString(err))
	return strings.Contains(message, "locked") || strings.Contains(message, "busy")
}

func errString(err error) string {
	if err == nil {
		return ""
	}
	return err.Error()
}

func (b *Broker) withTx(ctx context.Context, fn func(*sql.Tx) error) error {
	for attempt := 0; attempt < 8; attempt++ {
		tx, err := b.db.BeginTx(ctx, nil)
		if err != nil {
			if !isRetryableDB(err) || attempt == 7 {
				return err
			}
			if err := retryDelay(ctx, attempt); err != nil {
				return err
			}
			continue
		}
		err = fn(tx)
		if err != nil {
			_ = tx.Rollback()
		} else {
			err = tx.Commit()
		}
		if isRetryableDB(err) && attempt < 7 {
			if delayErr := retryDelay(ctx, attempt); delayErr != nil {
				return delayErr
			}
			continue
		}
		return err
	}
	return errors.New("transaction_retry_exhausted")
}

func retryDelay(ctx context.Context, attempt int) error {
	timer := time.NewTimer(time.Duration(attempt+1) * 5 * time.Millisecond)
	defer timer.Stop()
	select {
	case <-timer.C:
		return nil
	case <-ctx.Done():
		return ctx.Err()
	}
}

func (b *Broker) reclaimExpiredReservationsTx(ctx context.Context, tx *sql.Tx, now time.Time) error {
	rows, err := tx.QueryContext(ctx, `SELECT id FROM pairings WHERE state IN ('reserved', 'awaiting_desktop_confirmation') AND reservation_expires_at <= ? AND seat_released = 0`, formatTimestamp(now))
	if err != nil {
		return err
	}
	var ids []string
	for rows.Next() {
		var id string
		if err := rows.Scan(&id); err != nil {
			_ = rows.Close()
			return err
		}
		ids = append(ids, id)
	}
	if err := rows.Err(); err != nil {
		_ = rows.Close()
		return err
	}
	_ = rows.Close()
	for _, id := range ids {
		if _, err := tx.ExecContext(ctx, `UPDATE pairings SET state = 'expired', revoked_at = ?, seat_released = 1, updated_at = ? WHERE id = ? AND seat_released = 0`, formatTimestamp(now), formatTimestamp(now), id); err != nil {
			return err
		}
		if _, err := tx.ExecContext(ctx, `UPDATE device_credentials SET status = 'revoked', revoked_at = ?, updated_at = ? WHERE pairing_id = ?`, formatTimestamp(now), formatTimestamp(now), id); err != nil {
			return err
		}
	}
	if len(ids) == 0 {
		return nil
	}
	_, err = tx.ExecContext(ctx, `UPDATE seat_capacity SET seat_count = CASE WHEN seat_count >= ? THEN seat_count - ? ELSE 0 END, updated_at = ? WHERE id = ?`, len(ids), len(ids), formatTimestamp(now), seatCapacityID)
	return err
}

func (b *Broker) releaseSeatTx(ctx context.Context, tx *sql.Tx, item pairing, now time.Time) error {
	if item.SeatReleased {
		return nil
	}
	if _, err := tx.ExecContext(ctx, `UPDATE pairings SET state = 'expired', revoked_at = ?, seat_released = 1, updated_at = ? WHERE id = ? AND seat_released = 0`, formatTimestamp(now), formatTimestamp(now), item.ID); err != nil {
		return err
	}
	if _, err := tx.ExecContext(ctx, `UPDATE device_credentials SET status = 'revoked', revoked_at = ?, updated_at = ? WHERE pairing_id = ?`, formatTimestamp(now), formatTimestamp(now), item.ID); err != nil {
		return err
	}
	_, err := tx.ExecContext(ctx, `UPDATE seat_capacity SET seat_count = CASE WHEN seat_count > 0 THEN seat_count - 1 ELSE 0 END, updated_at = ? WHERE id = ?`, formatTimestamp(now), seatCapacityID)
	return err
}

func ensureRowsAffected(result sql.Result, expected int64, err error) error {
	if err != nil {
		return err
	}
	count, err := result.RowsAffected()
	if err != nil {
		return err
	}
	if count != expected {
		return fmt.Errorf("unexpected_rows_affected:%d", count)
	}
	return nil
}
