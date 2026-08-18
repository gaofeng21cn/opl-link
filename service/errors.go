package service

import "errors"

var (
	errInvalidInvite       = errors.New("invalid_invite")
	errExpiredInvite       = errors.New("expired_invite")
	errCapacityUnavailable = errors.New("capacity_unavailable")
	errClaimMismatch       = errors.New("claim_mismatch")
	errClaimExpired        = errors.New("claim_expired")
	errClaimAttempts       = errors.New("claim_attempt_limit")
	errNotConfirmed        = errors.New("not_confirmed")
	errAuthentication      = errors.New("authentication_string_mismatch")
	errRevoked             = errors.New("revoked")
	errCredentialDenied    = errors.New("credential_denied")
	errProviderUnavailable = errors.New("provider_unavailable")
	errProviderNotConfig   = errors.New("provider_not_configured")
	errInvalidPublicKey    = errors.New("invalid_public_key")
	errProtocolVersion     = errors.New("protocol_version_unsupported")
	errInvalidJSON         = errors.New("invalid_json_body")
	errInvalidRequest      = errors.New("invalid_request")
)
