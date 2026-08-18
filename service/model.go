package service

import "time"

const (
	seatCapacityID   = "remote-companion"
	seatLimit        = 40
	seatWarning      = 35
	reservationTTL   = 5 * time.Minute
	invitationTTL    = 24 * time.Hour
	userSigTTL       = time.Hour
	manualAttempts   = 5
	tokenBytes       = 32
	maxJSONBodyBytes = 1 << 20
)

type providerPair struct {
	DesktopUserID string
	IOSUserID     string
}

type invitation struct {
	ID, Label, SecretHash, SecretSalt, ExpiresAt, Status, ConsumedAt string
	CreatedBy, IdempotencyKey, RequestHash                           string
}

type pairing struct {
	ID, InvitationID, ClaimSecretHash, ClaimSecretSalt string
	ManualCodeHash, ManualCodeSalt                     string
	ManualAttempts                                     int
	State, ExpiresAt, ReservationExpiresAt             string
	DesktopDeviceID, DesktopDeviceLabel                string
	IOSDeviceID, IOSDeviceLabel                        string
	DesktopPublicKey, IOSPublicKey                     string
	AuthenticationString                               string
	DesktopProviderUserID, IOSProviderUserID           string
	DesktopProviderAbsent, IOSProviderAbsent           bool
	ConfirmedAt, RevokedAt                             string
	SeatReleased                                       bool
	CreateIdempotencyKey, CreateRequestHash            string
	ClaimIdempotencyKey, ClaimRequestHash              string
	ConfirmIdempotencyKey, ConfirmRequestHash          string
	RevokeIdempotencyKey, RevokeRequestHash            string
	RevocationReceiptID, RevocationReceiptHash         string
	RevocationReceiptSalt                              string
}

type deviceCredential struct {
	ID, PairingID, DeviceID, Role, CredentialHash string
	Status, ProviderUserID, IssuedAt, RevokedAt   string
}

type credentialIssue struct {
	PairingID, DeviceID, Role          string
	RequestHash, IdempotencyKeyHash    string
	ProviderUserID, PeerProviderUserID string
	SDKAppID                           int64
	IssuedAt, UserSigExpiresAt         string
}

type seatState struct {
	Count, Limit, WarningThreshold int
}

type invitationResponse struct {
	Code, ExpiresAt string
}

type pairingResponse struct {
	PairingID, State, DesktopPublicKey, IOSPublicKey      string
	AuthenticationString, ExpiresAt, ReservationExpiresAt string
	DesktopProviderUserID, IOSProviderUserID              string
	Seat                                                  seatState
}

type pairingCreateResponse struct {
	PairingResponse                                       pairingResponse
	ClaimSecret, ManualCode, DesktopCredential, BrokerURL string
}

type claimResponse struct {
	PairingResponse pairingResponse
	IOSCredential   string
}

type credentialResponse struct {
	Provider, ProviderUserID, PeerProviderUserID, UserSig, UserSigExpiresAt string
	SDKAppID, PushBusinessID                                                int64
}

type activationResponse struct {
	DeviceID, DeviceLabel, PeerDeviceID, PeerDeviceLabel string
	ProviderUserID, PeerProviderUserID, PeerPublicKey    string
	SDKAppID, PushBusinessID                             int64
	UserSig, UserSigExpiresAt                            string
}

type revokeResponse struct {
	PairingID, State, ReceiptID, ReceiptToken string
}

type revocationReadResponse struct {
	PairingID, State                       string
	DesktopAbsent, IOSAbsent, SeatReleased bool
}
