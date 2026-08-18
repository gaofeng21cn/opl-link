package service

import (
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"strings"
)

type HTTPServer struct {
	broker        *Broker
	operatorToken string
}

func NewHTTPServer(broker *Broker, operatorToken string) (*HTTPServer, error) {
	if broker == nil {
		return nil, errors.New("broker is nil")
	}
	operatorToken = strings.TrimSpace(operatorToken)
	if operatorToken == "" {
		return nil, errors.New("operator token is empty")
	}
	return &HTTPServer{broker: broker, operatorToken: operatorToken}, nil
}

func (s *HTTPServer) Handler() http.Handler {
	mux := http.NewServeMux()
	mux.HandleFunc("GET /healthz", s.health)
	mux.HandleFunc("GET /readyz", s.ready)
	mux.HandleFunc("POST /v1/remote-companion/invitations", s.createInvitation)
	mux.HandleFunc("GET /v1/remote-companion/capacity", s.readCapacity)
	mux.HandleFunc("POST /v1/remote-companion/pairings", s.createPairing)
	mux.HandleFunc("POST /v1/remote-companion/pairings/resolve", s.resolvePairing)
	mux.HandleFunc("POST /v1/remote-companion/pairings/claim", s.claimPairing)
	mux.HandleFunc("GET /v1/remote-companion/pairings/{pairingID}", s.readPairing)
	mux.HandleFunc("POST /v1/remote-companion/pairings/{pairingID}/confirm", s.confirmPairing)
	mux.HandleFunc("POST /v1/remote-companion/pairings/{pairingID}/credentials", s.refreshCredentials)
	mux.HandleFunc("DELETE /v1/remote-companion/pairings/{pairingID}", s.revokePairing)
	mux.HandleFunc("GET /v1/remote-companion/revocations/{receiptID}", s.readRevocation)
	return mux
}

func (s *HTTPServer) health(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet {
		writeError(w, errInvalidRequest)
		return
	}
	writeJSON(w, http.StatusOK, map[string]string{"status": "ok"})
}

func (s *HTTPServer) ready(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet {
		writeError(w, errInvalidRequest)
		return
	}
	if err := s.broker.db.PingContext(r.Context()); err != nil {
		writeJSON(w, http.StatusServiceUnavailable, map[string]string{"status": "not_ready", "reason": "database_unavailable"})
		return
	}
	if !s.broker.ProviderReady() {
		writeJSON(w, http.StatusServiceUnavailable, map[string]string{"status": "not_ready", "reason": "provider_not_configured"})
		return
	}
	writeJSON(w, http.StatusOK, map[string]string{"status": "ready", "provider": ProviderName})
}

type invitationRequest struct {
	ProtocolVersion string `json:"protocol_version"`
	Label           string `json:"label"`
	ExpiresAt       string `json:"expires_at"`
}

type pairingRequest struct {
	ProtocolVersion    string `json:"protocol_version"`
	InvitationCode     string `json:"invitation_code"`
	DesktopDeviceID    string `json:"desktop_device_id"`
	DesktopDeviceLabel string `json:"desktop_device_label"`
	DesktopPublicKey   string `json:"desktop_public_key"`
}

type claimRequest struct {
	ProtocolVersion         string `json:"protocol_version"`
	PairingID               string `json:"pairing_id"`
	ClaimSecretOrManualCode string `json:"claim_secret_or_manual_code"`
	IOSDeviceID             string `json:"ios_device_id"`
	IOSDeviceLabel          string `json:"ios_device_label"`
	IOSPublicKey            string `json:"ios_public_key"`
}

type resolvePairingRequest struct {
	ProtocolVersion string `json:"protocol_version"`
	ManualCode      string `json:"manual_code"`
}

type confirmRequest struct {
	ProtocolVersion      string `json:"protocol_version"`
	AuthenticationString string `json:"authentication_string"`
}

type credentialRequest struct {
	ProtocolVersion string `json:"protocol_version"`
	DeviceID        string `json:"device_id"`
}

type invitationHTTPResponse struct {
	InvitationCode string `json:"invitation_code"`
	ExpiresAt      string `json:"expires_at"`
}

type capacityHTTPResponse struct {
	ProtocolVersion  string `json:"protocol_version"`
	SeatCount        int    `json:"seat_count"`
	SeatLimit        int    `json:"seat_limit"`
	WarningThreshold int    `json:"warning_threshold"`
	Warning          bool   `json:"warning"`
}

type createPairingHTTPResponse struct {
	ProtocolVersion  string `json:"protocol_version"`
	PairingID        string `json:"pairing_id"`
	DesktopPairToken string `json:"desktop_pair_token"`
	ClaimSecret      string `json:"claim_secret"`
	ManualCode       string `json:"manual_code"`
	ExpiresAt        string `json:"expires_at"`
	BrokerURL        string `json:"broker_url"`
}

type claimHTTPResponse struct {
	ProtocolVersion      string `json:"protocol_version"`
	PairingID            string `json:"pairing_id"`
	IOSClaimToken        string `json:"ios_claim_token"`
	State                string `json:"state"`
	AuthenticationString string `json:"authentication_string"`
	ExpiresAt            string `json:"expires_at"`
}

type resolvePairingHTTPResponse struct {
	ProtocolVersion  string `json:"protocol_version"`
	PairingID        string `json:"pairing_id"`
	BrokerURL        string `json:"broker_url"`
	DesktopPublicKey string `json:"desktop_public_key"`
	ExpiresAt        string `json:"expires_at"`
}

type confirmHTTPResponse struct {
	ProtocolVersion string `json:"protocol_version"`
	PairingID       string `json:"pairing_id"`
	State           string `json:"state"`
}

type credentialHTTPResponse struct {
	ProtocolVersion    string `json:"protocol_version"`
	Provider           string `json:"provider"`
	SDKAppID           int64  `json:"sdk_app_id"`
	PushBusinessID     int64  `json:"push_business_id,omitempty"`
	ProviderUserID     string `json:"provider_user_id"`
	PeerProviderUserID string `json:"peer_provider_user_id"`
	UserSig            string `json:"usersig"`
	UserSigExpiresAt   string `json:"usersig_expires_at"`
}

type activationHTTPResponse struct {
	DeviceID           string `json:"device_id"`
	DeviceLabel        string `json:"device_label"`
	PeerDeviceID       string `json:"peer_device_id"`
	PeerDeviceLabel    string `json:"peer_device_label"`
	ProviderUserID     string `json:"provider_user_id"`
	PeerProviderUserID string `json:"peer_provider_user_id"`
	PeerPublicKey      string `json:"peer_public_key"`
	SDKAppID           int64  `json:"sdk_app_id"`
	PushBusinessID     int64  `json:"push_business_id,omitempty"`
	UserSig            string `json:"usersig"`
	UserSigExpiresAt   string `json:"usersig_expires_at"`
}

type readPairingHTTPResponse struct {
	ProtocolVersion      string                  `json:"protocol_version"`
	PairingID            string                  `json:"pairing_id"`
	State                string                  `json:"state"`
	AuthenticationString string                  `json:"authentication_string"`
	ExpiresAt            string                  `json:"expires_at"`
	DeviceActivation     *activationHTTPResponse `json:"device_activation"`
}

type revokeHTTPResponse struct {
	ProtocolVersion        string `json:"protocol_version"`
	PairingID              string `json:"pairing_id"`
	State                  string `json:"state"`
	RevocationReceiptID    string `json:"revocation_receipt_id"`
	RevocationReceiptToken string `json:"revocation_receipt_token"`
}

type revocationReadHTTPResponse struct {
	ProtocolVersion               string `json:"protocol_version"`
	PairingID                     string `json:"pairing_id"`
	State                         string `json:"state"`
	DesktopProviderIdentityAbsent bool   `json:"desktop_provider_identity_absent"`
	IOSProviderIdentityAbsent     bool   `json:"ios_provider_identity_absent"`
	SeatReleased                  bool   `json:"seat_released"`
}

func (s *HTTPServer) createInvitation(w http.ResponseWriter, r *http.Request) {
	if !s.requireOperator(w, r) {
		return
	}
	key, ok := requireIdempotency(w, r)
	if !ok {
		return
	}
	var input invitationRequest
	if !decodeJSON(w, r, &input) || !requireProtocol(w, input.ProtocolVersion) {
		return
	}
	created, err := s.broker.createInvite(r.Context(), input.Label, input.ExpiresAt, key)
	if err != nil {
		writeError(w, err)
		return
	}
	writeJSON(w, http.StatusCreated, invitationHTTPResponse{InvitationCode: created.Code, ExpiresAt: created.ExpiresAt})
}

func (s *HTTPServer) readCapacity(w http.ResponseWriter, r *http.Request) {
	if !s.requireOperator(w, r) {
		return
	}
	seat, err := loadSeat(r.Context(), s.broker.db)
	if err != nil {
		writeError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, capacityHTTPResponse{
		ProtocolVersion:  ProtocolVersion,
		SeatCount:        seat.Count,
		SeatLimit:        seat.Limit,
		WarningThreshold: seat.WarningThreshold,
		Warning:          seat.Count >= seat.WarningThreshold,
	})
}

func (s *HTTPServer) createPairing(w http.ResponseWriter, r *http.Request) {
	key, ok := requireIdempotency(w, r)
	if !ok {
		return
	}
	var input pairingRequest
	if !decodeJSON(w, r, &input) || !requireProtocol(w, input.ProtocolVersion) {
		return
	}
	created, err := s.broker.createPairing(r.Context(), input.InvitationCode, input.DesktopDeviceID, input.DesktopDeviceLabel, input.DesktopPublicKey, key)
	if err != nil {
		writeError(w, err)
		return
	}
	writeJSON(w, http.StatusCreated, createPairingHTTPResponse{ProtocolVersion: ProtocolVersion, PairingID: created.PairingResponse.PairingID, DesktopPairToken: created.DesktopCredential, ClaimSecret: created.ClaimSecret, ManualCode: created.ManualCode, ExpiresAt: created.PairingResponse.ExpiresAt, BrokerURL: created.BrokerURL})
}

func (s *HTTPServer) claimPairing(w http.ResponseWriter, r *http.Request) {
	key, ok := requireIdempotency(w, r)
	if !ok {
		return
	}
	var input claimRequest
	if !decodeJSON(w, r, &input) || !requireProtocol(w, input.ProtocolVersion) {
		return
	}
	claimed, err := s.broker.claimPairing(r.Context(), input.PairingID, input.ClaimSecretOrManualCode, input.IOSDeviceID, input.IOSDeviceLabel, input.IOSPublicKey, key)
	if err != nil {
		writeError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, claimHTTPResponse{ProtocolVersion: ProtocolVersion, PairingID: claimed.PairingResponse.PairingID, IOSClaimToken: claimed.IOSCredential, State: claimed.PairingResponse.State, AuthenticationString: claimed.PairingResponse.AuthenticationString, ExpiresAt: claimed.PairingResponse.ExpiresAt})
}

func (s *HTTPServer) resolvePairing(w http.ResponseWriter, r *http.Request) {
	var input resolvePairingRequest
	if !decodeJSON(w, r, &input) || !requireProtocol(w, input.ProtocolVersion) {
		return
	}
	resolved, err := s.broker.resolveManualCode(r.Context(), input.ManualCode)
	if err != nil {
		writeError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, resolvePairingHTTPResponse{
		ProtocolVersion:  ProtocolVersion,
		PairingID:        resolved.PairingResponse.PairingID,
		BrokerURL:        resolved.BrokerURL,
		DesktopPublicKey: resolved.PairingResponse.DesktopPublicKey,
		ExpiresAt:        resolved.PairingResponse.ExpiresAt,
	})
}

func (s *HTTPServer) readPairing(w http.ResponseWriter, r *http.Request) {
	bearer, ok := bearerCredential(r)
	if !ok {
		writeError(w, errCredentialDenied)
		return
	}
	result, activation, err := s.broker.readPairing(r.Context(), r.PathValue("pairingID"), bearer)
	if err != nil {
		writeError(w, err)
		return
	}
	var deviceActivation *activationHTTPResponse
	if activation != nil {
		deviceActivation = &activationHTTPResponse{DeviceID: activation.DeviceID, DeviceLabel: activation.DeviceLabel, PeerDeviceID: activation.PeerDeviceID, PeerDeviceLabel: activation.PeerDeviceLabel, ProviderUserID: activation.ProviderUserID, PeerProviderUserID: activation.PeerProviderUserID, PeerPublicKey: activation.PeerPublicKey, SDKAppID: activation.SDKAppID, PushBusinessID: activation.PushBusinessID, UserSig: activation.UserSig, UserSigExpiresAt: activation.UserSigExpiresAt}
	}
	writeJSON(w, http.StatusOK, readPairingHTTPResponse{ProtocolVersion: ProtocolVersion, PairingID: result.PairingID, State: result.State, AuthenticationString: result.AuthenticationString, ExpiresAt: result.ExpiresAt, DeviceActivation: deviceActivation})
}

func (s *HTTPServer) confirmPairing(w http.ResponseWriter, r *http.Request) {
	bearer, ok := bearerCredential(r)
	if !ok {
		writeError(w, errCredentialDenied)
		return
	}
	key, ok := requireIdempotency(w, r)
	if !ok {
		return
	}
	var input confirmRequest
	if !decodeJSON(w, r, &input) || !requireProtocol(w, input.ProtocolVersion) {
		return
	}
	confirmed, err := s.broker.confirmPairing(r.Context(), r.PathValue("pairingID"), bearer, input.AuthenticationString, key)
	if err != nil {
		writeError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, confirmHTTPResponse{ProtocolVersion: ProtocolVersion, PairingID: confirmed.PairingID, State: confirmed.State})
}

func (s *HTTPServer) refreshCredentials(w http.ResponseWriter, r *http.Request) {
	bearer, ok := bearerCredential(r)
	if !ok {
		writeError(w, errCredentialDenied)
		return
	}
	key, ok := requireIdempotency(w, r)
	if !ok {
		return
	}
	var input credentialRequest
	if !decodeJSON(w, r, &input) || !requireProtocol(w, input.ProtocolVersion) {
		return
	}
	credentials, err := s.broker.refreshCredentials(r.Context(), r.PathValue("pairingID"), bearer, input.DeviceID, key)
	if err != nil {
		writeError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, credentialHTTPResponse{ProtocolVersion: ProtocolVersion, Provider: credentials.Provider, SDKAppID: credentials.SDKAppID, PushBusinessID: credentials.PushBusinessID, ProviderUserID: credentials.ProviderUserID, PeerProviderUserID: credentials.PeerProviderUserID, UserSig: credentials.UserSig, UserSigExpiresAt: credentials.UserSigExpiresAt})
}

func (s *HTTPServer) revokePairing(w http.ResponseWriter, r *http.Request) {
	bearer, ok := bearerCredential(r)
	if !ok {
		writeError(w, errCredentialDenied)
		return
	}
	key, ok := requireIdempotency(w, r)
	if !ok {
		return
	}
	revoked, status, err := s.broker.revokePairing(r.Context(), r.PathValue("pairingID"), bearer, key)
	if err != nil {
		writeError(w, err)
		return
	}
	writeJSON(w, status, revokeHTTPResponse{ProtocolVersion: ProtocolVersion, PairingID: revoked.PairingID, State: revoked.State, RevocationReceiptID: revoked.ReceiptID, RevocationReceiptToken: revoked.ReceiptToken})
}

func (s *HTTPServer) readRevocation(w http.ResponseWriter, r *http.Request) {
	bearer, ok := bearerCredential(r)
	if !ok {
		writeError(w, errCredentialDenied)
		return
	}
	readback, err := s.broker.readRevocation(r.Context(), r.PathValue("receiptID"), bearer)
	if err != nil {
		writeError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, revocationReadHTTPResponse{ProtocolVersion: ProtocolVersion, PairingID: readback.PairingID, State: readback.State, DesktopProviderIdentityAbsent: readback.DesktopAbsent, IOSProviderIdentityAbsent: readback.IOSAbsent, SeatReleased: readback.SeatReleased})
}

func (s *HTTPServer) requireOperator(w http.ResponseWriter, r *http.Request) bool {
	token, ok := bearerCredential(r)
	if !ok || !constantTimeEqual(token, s.operatorToken) {
		writeError(w, errCredentialDenied)
		return false
	}
	return true
}

func bearerCredential(r *http.Request) (string, bool) {
	value := strings.TrimSpace(r.Header.Get("Authorization"))
	if len(value) < 8 || !strings.EqualFold(value[:7], "Bearer ") {
		return "", false
	}
	token := strings.TrimSpace(value[7:])
	if token == "" || len(token) > 256 {
		return "", false
	}
	return token, true
}

func requireIdempotency(w http.ResponseWriter, r *http.Request) (string, bool) {
	key := strings.TrimSpace(r.Header.Get("Idempotency-Key"))
	if key == "" || len(key) > 256 {
		writeError(w, errInvalidRequest)
		return "", false
	}
	return key, true
}

func requireProtocol(w http.ResponseWriter, version string) bool {
	if version != ProtocolVersion {
		writeError(w, errProtocolVersion)
		return false
	}
	return true
}

func decodeJSON(w http.ResponseWriter, r *http.Request, destination any) bool {
	r.Body = http.MaxBytesReader(w, r.Body, maxJSONBodyBytes)
	decoder := json.NewDecoder(r.Body)
	decoder.DisallowUnknownFields()
	if err := decoder.Decode(destination); err != nil {
		writeError(w, errInvalidJSON)
		return false
	}
	var extra any
	if err := decoder.Decode(&extra); err != io.EOF {
		writeError(w, errInvalidJSON)
		return false
	}
	return true
}

type errorHTTPResponse struct {
	ProtocolVersion string `json:"protocol_version"`
	ErrorCode       string `json:"error_code"`
	Retryable       bool   `json:"retryable"`
	RequestID       string `json:"request_id"`
}

func writeError(w http.ResponseWriter, err error) {
	status, code, retryable := errorDetails(err)
	requestID, _ := randomID("req")
	if requestID == "" {
		requestID = "req-unknown"
	}
	w.Header().Set("X-Request-ID", requestID)
	writeJSON(w, status, errorHTTPResponse{ProtocolVersion: ProtocolVersion, ErrorCode: code, Retryable: retryable, RequestID: requestID})
}

func errorDetails(err error) (int, string, bool) {
	switch {
	case errors.Is(err, errCredentialDenied):
		return http.StatusUnauthorized, "credential_invalid", false
	case errors.Is(err, errRevoked):
		return http.StatusGone, "pair_revoked", false
	case errors.Is(err, errExpiredInvite):
		return http.StatusGone, "invitation_expired", false
	case errors.Is(err, errClaimExpired):
		return http.StatusGone, "pairing_expired", false
	case errors.Is(err, errCapacityUnavailable):
		return http.StatusConflict, "capacity_unavailable", false
	case errors.Is(err, errClaimAttempts):
		return http.StatusConflict, "claim_attempts_exhausted", false
	case errors.Is(err, errClaimMismatch):
		return http.StatusConflict, "claim_invalid", false
	case errors.Is(err, errNotConfirmed):
		return http.StatusConflict, "pairing_not_ready", false
	case errors.Is(err, errAuthentication):
		return http.StatusConflict, "authentication_mismatch", false
	case errors.Is(err, errProviderUnavailable), errors.Is(err, errProviderNotConfig):
		return http.StatusServiceUnavailable, "provider_unavailable", true
	case errors.Is(err, errInvalidInvite):
		return http.StatusBadRequest, "invitation_invalid", false
	case errors.Is(err, errInvalidPublicKey), errors.Is(err, errProtocolVersion), errors.Is(err, errInvalidJSON), errors.Is(err, errInvalidRequest):
		code := "invalid_request"
		if errors.Is(err, errProtocolVersion) {
			code = "unsupported_protocol"
		}
		return http.StatusBadRequest, code, false
	default:
		return http.StatusInternalServerError, "internal_error", false
	}
}

func writeJSON(w http.ResponseWriter, status int, value any) {
	w.Header().Set("Content-Type", "application/json")
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(value)
}
