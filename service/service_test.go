package service

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"
)

const testHashKey = "01234567890123456789012345678901"
const (
	testDesktopPublicKey = "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA"
	testIOSPublicKey     = "AQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQE"
)

type fakeProvider struct {
	mu                        sync.Mutex
	users                     map[string]bool
	failDeleteFor             map[string]bool
	failProvision             bool
	failProvisionAfterDesktop bool
	afterProvision            func()
	secret                    string
}

func newFakeProvider() *fakeProvider {
	return &fakeProvider{users: map[string]bool{}, failDeleteFor: map[string]bool{}, secret: "fake-tencent-secret"}
}

func (p *fakeProvider) Configured() bool      { return true }
func (p *fakeProvider) SDKAppID() int64       { return 1400000000 }
func (p *fakeProvider) PushBusinessID() int64 { return 24680 }
func (p *fakeProvider) PairIDs(pairingID string) providerPair {
	return providerPair{DesktopUserID: tencentPairUserID(pairingID, "desktop"), IOSUserID: tencentPairUserID(pairingID, "ios")}
}

func (p *fakeProvider) ProvisionPair(_ context.Context, pairingID string) (providerPair, error) {
	p.mu.Lock()
	defer p.mu.Unlock()
	pair := providerPair{DesktopUserID: tencentPairUserID(pairingID, "desktop"), IOSUserID: tencentPairUserID(pairingID, "ios")}
	if p.failProvision {
		return pair, errProviderUnavailable
	}
	p.users[pair.DesktopUserID] = true
	if p.failProvisionAfterDesktop {
		return pair, errProviderUnavailable
	}
	p.users[pair.IOSUserID] = true
	if p.afterProvision != nil {
		p.afterProvision()
	}
	return pair, nil
}

func (p *fakeProvider) KickUser(_ context.Context, _ string) error { return nil }

func (p *fakeProvider) DeleteUser(_ context.Context, userID string) error {
	p.mu.Lock()
	defer p.mu.Unlock()
	if p.failDeleteFor[userID] {
		return errProviderUnavailable
	}
	delete(p.users, userID)
	return nil
}

func (p *fakeProvider) UserAbsent(_ context.Context, userID string) (bool, error) {
	p.mu.Lock()
	defer p.mu.Unlock()
	return !p.users[userID], nil
}

func (p *fakeProvider) SignUserSig(_ context.Context, userID string, now time.Time, ttl time.Duration) (string, time.Time, error) {
	if userID == "" || ttl <= 0 {
		return "", time.Time{}, errProviderUnavailable
	}
	sig, err := tencentUserSig(p.secret, p.SDKAppID(), userID, now, ttl)
	if err != nil {
		return "", time.Time{}, err
	}
	return sig, now.UTC().Add(ttl), nil
}

type testApp struct {
	db       interface{ Close() error }
	cfg      Config
	provider *fakeProvider
	broker   *Broker
	server   *HTTPServer
	handler  http.Handler
}

func newTestApp(t *testing.T) *testApp {
	t.Helper()
	cfg := Config{DBPath: t.TempDir() + "/opl-link.sqlite", BrokerURL: "https://link.example.test", TokenHashKey: []byte(testHashKey), OperatorToken: "operator-test-token", Tencent: TencentConfig{SDKAppID: 1400000000, PushBusinessID: 24680, AdminIdentifier: "admin", Secret: "fake", BaseURL: "https://tencent.example.test"}}
	db, err := OpenDB(context.Background(), cfg.DBPath)
	if err != nil {
		t.Fatal(err)
	}
	provider := newFakeProvider()
	broker, err := NewBroker(db, cfg, provider)
	if err != nil {
		t.Fatal(err)
	}
	server, err := NewHTTPServer(broker, cfg.OperatorToken)
	if err != nil {
		t.Fatal(err)
	}
	return &testApp{db: db, cfg: cfg, provider: provider, broker: broker, server: server, handler: server.Handler()}
}

func (a *testApp) close() { _ = a.db.Close() }

func jsonRequest(t *testing.T, handler http.Handler, method, path string, body any, headers map[string]string) *httptest.ResponseRecorder {
	t.Helper()
	var reader io.Reader
	if body != nil {
		encoded, err := json.Marshal(body)
		if err != nil {
			t.Fatal(err)
		}
		reader = strings.NewReader(string(encoded))
	}
	request := httptest.NewRequest(method, path, reader)
	if body != nil {
		request.Header.Set("Content-Type", "application/json")
	}
	for key, value := range headers {
		request.Header.Set(key, value)
	}
	recorder := httptest.NewRecorder()
	handler.ServeHTTP(recorder, request)
	return recorder
}

func wireBody(t *testing.T, recorder *httptest.ResponseRecorder) map[string]any {
	t.Helper()
	var body map[string]any
	if err := json.Unmarshal(recorder.Body.Bytes(), &body); err != nil {
		t.Fatalf("decode %d response %q: %v", recorder.Code, recorder.Body.String(), err)
	}
	return body
}

func protocolBody(values map[string]any) map[string]any {
	result := map[string]any{"protocol_version": ProtocolVersion}
	for key, value := range values {
		result[key] = value
	}
	return result
}

func TestHTTPWireLifecycleRestartAndExactCredentialReplay(t *testing.T) {
	app := newTestApp(t)
	defer app.close()
	operatorHeaders := map[string]string{"Authorization": "Bearer " + app.cfg.OperatorToken, "Idempotency-Key": "invite-1"}
	invite := jsonRequest(t, app.handler, http.MethodPost, "/v1/remote-companion/invitations", protocolBody(map[string]any{"label": "test"}), operatorHeaders)
	if invite.Code != http.StatusCreated {
		t.Fatalf("invite status = %d, body = %s", invite.Code, invite.Body.String())
	}
	if got := len(wireBody(t, invite)); got != 2 {
		t.Fatalf("invite response has %d fields, want narrow response", got)
	}
	inviteReplay := jsonRequest(t, app.handler, http.MethodPost, "/v1/remote-companion/invitations", protocolBody(map[string]any{"label": "test"}), operatorHeaders)
	if inviteReplay.Code != http.StatusCreated || inviteReplay.Body.String() != invite.Body.String() {
		t.Fatalf("invite replay changed response: first=%s replay=%s", invite.Body.String(), inviteReplay.Body.String())
	}
	inviteCode := wireBody(t, invite)["invitation_code"].(string)

	createHeaders := map[string]string{"Idempotency-Key": "pair-1"}
	created := jsonRequest(t, app.handler, http.MethodPost, "/v1/remote-companion/pairings", protocolBody(map[string]any{"invitation_code": inviteCode, "desktop_device_id": "desktop-1", "desktop_device_label": "Desktop", "desktop_public_key": testDesktopPublicKey}), createHeaders)
	if created.Code != http.StatusCreated {
		t.Fatalf("create status = %d, body = %s", created.Code, created.Body.String())
	}
	createReplay := jsonRequest(t, app.handler, http.MethodPost, "/v1/remote-companion/pairings", protocolBody(map[string]any{"invitation_code": inviteCode, "desktop_device_id": "desktop-1", "desktop_device_label": "Desktop", "desktop_public_key": testDesktopPublicKey}), createHeaders)
	if createReplay.Code != http.StatusCreated || createReplay.Body.String() != created.Body.String() {
		t.Fatalf("pair replay changed response: first=%s replay=%s", created.Body.String(), createReplay.Body.String())
	}
	createdBody := wireBody(t, created)
	pairingID := createdBody["pairing_id"].(string)
	desktopToken := createdBody["desktop_pair_token"].(string)
	claimHeaders := map[string]string{"Idempotency-Key": "claim-1"}
	claimed := jsonRequest(t, app.handler, http.MethodPost, "/v1/remote-companion/pairings/claim", protocolBody(map[string]any{"pairing_id": pairingID, "claim_secret_or_manual_code": createdBody["claim_secret"], "ios_device_id": "ios-1", "ios_device_label": "iPhone", "ios_public_key": testIOSPublicKey}), claimHeaders)
	if claimed.Code != http.StatusOK {
		t.Fatalf("claim status = %d, body = %s", claimed.Code, claimed.Body.String())
	}
	claimReplay := jsonRequest(t, app.handler, http.MethodPost, "/v1/remote-companion/pairings/claim", protocolBody(map[string]any{"pairing_id": pairingID, "claim_secret_or_manual_code": createdBody["claim_secret"], "ios_device_id": "ios-1", "ios_device_label": "iPhone", "ios_public_key": testIOSPublicKey}), claimHeaders)
	if claimReplay.Code != http.StatusOK || claimReplay.Body.String() != claimed.Body.String() {
		t.Fatalf("claim replay changed response: first=%s replay=%s", claimed.Body.String(), claimReplay.Body.String())
	}
	claimedBody := wireBody(t, claimed)
	confirm := jsonRequest(t, app.handler, http.MethodPost, "/v1/remote-companion/pairings/"+pairingID+"/confirm", protocolBody(map[string]any{"authentication_string": claimedBody["authentication_string"]}), map[string]string{"Authorization": "Bearer " + desktopToken, "Idempotency-Key": "confirm-1"})
	if confirm.Code != http.StatusOK || wireBody(t, confirm)["state"] != "active" {
		t.Fatalf("confirm response = %d %s", confirm.Code, confirm.Body.String())
	}
	read := jsonRequest(t, app.handler, http.MethodGet, "/v1/remote-companion/pairings/"+pairingID, nil, map[string]string{"Authorization": "Bearer " + desktopToken})
	if read.Code != http.StatusOK || wireBody(t, read)["state"] != "active" {
		t.Fatalf("read response = %d %s", read.Code, read.Body.String())
	}
	activation := wireBody(t, read)["device_activation"].(map[string]any)
	if activation["push_business_id"] != float64(24680) || activation["provider_user_id"] == "" || activation["usersig"] == "" {
		t.Fatalf("activation = %#v", activation)
	}
	credentialHeaders := map[string]string{"Authorization": "Bearer " + desktopToken, "Idempotency-Key": "credential-1"}
	credentialBody := protocolBody(map[string]any{"device_id": "desktop-1"})
	credential := jsonRequest(t, app.handler, http.MethodPost, "/v1/remote-companion/pairings/"+pairingID+"/credentials", credentialBody, credentialHeaders)
	if credential.Code != http.StatusOK {
		t.Fatalf("credential status = %d, body = %s", credential.Code, credential.Body.String())
	}
	credentialReplay := jsonRequest(t, app.handler, http.MethodPost, "/v1/remote-companion/pairings/"+pairingID+"/credentials", credentialBody, credentialHeaders)
	if credentialReplay.Code != http.StatusOK || credentialReplay.Body.String() != credential.Body.String() {
		t.Fatalf("credential replay changed response: first=%s replay=%s", credential.Body.String(), credentialReplay.Body.String())
	}

	_ = app.db.Close()
	restartedDB, err := OpenDB(context.Background(), app.cfg.DBPath)
	if err != nil {
		t.Fatal(err)
	}
	defer restartedDB.Close()
	restartedProvider := newFakeProvider()
	restartedBroker, err := NewBroker(restartedDB, app.cfg, restartedProvider)
	if err != nil {
		t.Fatal(err)
	}
	restartedHTTP, err := NewHTTPServer(restartedBroker, app.cfg.OperatorToken)
	if err != nil {
		t.Fatal(err)
	}
	restartedCredential := jsonRequest(t, restartedHTTP.Handler(), http.MethodPost, "/v1/remote-companion/pairings/"+pairingID+"/credentials", credentialBody, credentialHeaders)
	if restartedCredential.Code != http.StatusOK || restartedCredential.Body.String() != credential.Body.String() {
		t.Fatalf("restart credential replay changed response: first=%s replay=%s", credential.Body.String(), restartedCredential.Body.String())
	}
}

func TestManualCodeResolutionClaimAndAttemptLimit(t *testing.T) {
	app := newTestApp(t)
	defer app.close()

	createPending := func(suffix string) map[string]any {
		t.Helper()
		invite := jsonRequest(t, app.handler, http.MethodPost, "/v1/remote-companion/invitations", protocolBody(nil), map[string]string{
			"Authorization":   "Bearer " + app.cfg.OperatorToken,
			"Idempotency-Key": "manual-invite-" + suffix,
		})
		if invite.Code != http.StatusCreated {
			t.Fatalf("manual invite status=%d body=%s", invite.Code, invite.Body.String())
		}
		created := jsonRequest(t, app.handler, http.MethodPost, "/v1/remote-companion/pairings", protocolBody(map[string]any{
			"invitation_code":    wireBody(t, invite)["invitation_code"],
			"desktop_device_id":  "desktop-" + suffix,
			"desktop_public_key": testDesktopPublicKey,
		}), map[string]string{"Idempotency-Key": "manual-pair-" + suffix})
		if created.Code != http.StatusCreated {
			t.Fatalf("manual pairing status=%d body=%s", created.Code, created.Body.String())
		}
		return wireBody(t, created)
	}

	created := createPending("resolve")
	manualCode := created["manual_code"].(string)
	formattedCode := strings.ToLower(manualCode[:4] + "-" + manualCode[4:8] + "-" + manualCode[8:])
	resolved := jsonRequest(t, app.handler, http.MethodPost, "/v1/remote-companion/pairings/resolve", protocolBody(map[string]any{
		"manual_code": formattedCode,
	}), nil)
	if resolved.Code != http.StatusOK {
		t.Fatalf("manual resolve status=%d body=%s", resolved.Code, resolved.Body.String())
	}
	resolvedBody := wireBody(t, resolved)
	if len(resolvedBody) != 5 ||
		resolvedBody["pairing_id"] != created["pairing_id"] ||
		resolvedBody["broker_url"] != app.cfg.BrokerURL ||
		resolvedBody["desktop_public_key"] != testDesktopPublicKey ||
		resolvedBody["expires_at"] != created["expires_at"] {
		t.Fatalf("manual resolve body=%#v", resolvedBody)
	}
	for _, forbidden := range []string{"manual_code", "claim_secret", "desktop_pair_token", "ios_claim_token"} {
		if _, found := resolvedBody[forbidden]; found {
			t.Fatalf("manual resolve exposed %s", forbidden)
		}
	}

	claimed := jsonRequest(t, app.handler, http.MethodPost, "/v1/remote-companion/pairings/claim", protocolBody(map[string]any{
		"pairing_id":                  resolvedBody["pairing_id"],
		"claim_secret_or_manual_code": formattedCode,
		"ios_device_id":               "ios-manual",
		"ios_public_key":              testIOSPublicKey,
	}), map[string]string{"Idempotency-Key": "manual-claim"})
	if claimed.Code != http.StatusOK || wireBody(t, claimed)["state"] != "awaiting_desktop_confirmation" {
		t.Fatalf("manual claim status=%d body=%s", claimed.Code, claimed.Body.String())
	}
	resolvedAfterClaim := jsonRequest(t, app.handler, http.MethodPost, "/v1/remote-companion/pairings/resolve", protocolBody(map[string]any{
		"manual_code": manualCode,
	}), nil)
	if resolvedAfterClaim.Code != http.StatusConflict || wireBody(t, resolvedAfterClaim)["error_code"] != "claim_invalid" {
		t.Fatalf("manual resolve after claim=%d body=%s", resolvedAfterClaim.Code, resolvedAfterClaim.Body.String())
	}

	invalidResolve := jsonRequest(t, app.handler, http.MethodPost, "/v1/remote-companion/pairings/resolve", protocolBody(map[string]any{
		"manual_code": "IIII-IIII-IIII",
	}), nil)
	if invalidResolve.Code != http.StatusConflict || wireBody(t, invalidResolve)["error_code"] != "claim_invalid" {
		t.Fatalf("invalid manual resolve=%d body=%s", invalidResolve.Code, invalidResolve.Body.String())
	}

	attempted := createPending("attempts")
	for attempt := 1; attempt <= manualAttempts; attempt++ {
		response := jsonRequest(t, app.handler, http.MethodPost, "/v1/remote-companion/pairings/claim", protocolBody(map[string]any{
			"pairing_id":                  attempted["pairing_id"],
			"claim_secret_or_manual_code": "0000-0000-0000",
			"ios_device_id":               "ios-attempt",
			"ios_public_key":              testIOSPublicKey,
		}), map[string]string{"Idempotency-Key": fmt.Sprintf("manual-attempt-%d", attempt)})
		wantCode := "claim_invalid"
		if attempt == manualAttempts {
			wantCode = "claim_attempts_exhausted"
		}
		if response.Code != http.StatusConflict || wireBody(t, response)["error_code"] != wantCode {
			t.Fatalf("manual attempt %d=%d body=%s", attempt, response.Code, response.Body.String())
		}
	}
	var state string
	var seatReleased int
	if err := app.broker.db.QueryRow(`SELECT state, seat_released FROM pairings WHERE id = ?`, attempted["pairing_id"]).Scan(&state, &seatReleased); err != nil {
		t.Fatal(err)
	}
	if state != "expired" || seatReleased != 1 {
		t.Fatalf("attempt exhausted state=%s released=%d", state, seatReleased)
	}
}

func TestPreActivePairingReturnsNullActivationAndNoStore(t *testing.T) {
	app := newTestApp(t)
	defer app.close()
	invite := jsonRequest(t, app.handler, http.MethodPost, "/v1/remote-companion/invitations", protocolBody(nil), map[string]string{"Authorization": "Bearer " + app.cfg.OperatorToken, "Idempotency-Key": "pre-active-invite"})
	created := jsonRequest(t, app.handler, http.MethodPost, "/v1/remote-companion/pairings", protocolBody(map[string]any{"invitation_code": wireBody(t, invite)["invitation_code"], "desktop_public_key": testDesktopPublicKey}), map[string]string{"Idempotency-Key": "pre-active-pair"})
	createdBody := wireBody(t, created)
	read := jsonRequest(t, app.handler, http.MethodGet, "/v1/remote-companion/pairings/"+createdBody["pairing_id"].(string), nil, map[string]string{"Authorization": "Bearer " + createdBody["desktop_pair_token"].(string)})
	if read.Code != http.StatusOK || read.Header().Get("Cache-Control") != "no-store" {
		t.Fatalf("pre-active read=%d cache=%q body=%s", read.Code, read.Header().Get("Cache-Control"), read.Body.String())
	}
	body := wireBody(t, read)
	if body["state"] != "reserved" || body["device_activation"] != nil {
		t.Fatalf("pre-active body=%#v", body)
	}
}

func TestInvalidPublicKeyIsRejectedBeforeSeatReservation(t *testing.T) {
	app := newTestApp(t)
	defer app.close()
	invite := jsonRequest(t, app.handler, http.MethodPost, "/v1/remote-companion/invitations", protocolBody(nil), map[string]string{"Authorization": "Bearer " + app.cfg.OperatorToken, "Idempotency-Key": "invalid-key-invite"})
	created := jsonRequest(t, app.handler, http.MethodPost, "/v1/remote-companion/pairings", protocolBody(map[string]any{"invitation_code": wireBody(t, invite)["invitation_code"], "desktop_public_key": "desktop-key"}), map[string]string{"Idempotency-Key": "invalid-key-pair"})
	if created.Code != http.StatusBadRequest || wireBody(t, created)["error_code"] != "invalid_request" {
		t.Fatalf("invalid key response=%d body=%s", created.Code, created.Body.String())
	}
	var count int
	if err := app.broker.db.QueryRow(`SELECT seat_count FROM seat_capacity WHERE id = ?`, seatCapacityID).Scan(&count); err != nil {
		t.Fatal(err)
	}
	if count != 0 {
		t.Fatalf("invalid key consumed seat=%d", count)
	}
}

func TestSeatLimitAndInvitationSingleUseAreAtomicUnderHTTPConcurrency(t *testing.T) {
	app := newTestApp(t)
	defer app.close()
	handler := app.handler
	invites := make([]string, seatLimit+8)
	for i := range invites {
		invite := jsonRequest(t, handler, http.MethodPost, "/v1/remote-companion/invitations", protocolBody(map[string]any{"label": "seat"}), map[string]string{"Authorization": "Bearer " + app.cfg.OperatorToken, "Idempotency-Key": "seat-invite-" + string(rune('a'+i))})
		if invite.Code != http.StatusCreated {
			t.Fatalf("invite %d status = %d, body = %s", i, invite.Code, invite.Body.String())
		}
		invites[i] = wireBody(t, invite)["invitation_code"].(string)
	}
	results := make(chan int, len(invites))
	var wg sync.WaitGroup
	for i, code := range invites {
		wg.Add(1)
		go func(index int, invitationCode string) {
			defer wg.Done()
			response := jsonRequest(t, handler, http.MethodPost, "/v1/remote-companion/pairings", protocolBody(map[string]any{"invitation_code": invitationCode, "desktop_device_id": "desktop-" + string(rune('a'+index)), "desktop_public_key": testDesktopPublicKey}), map[string]string{"Idempotency-Key": "seat-pair-" + string(rune('a'+index))})
			results <- response.Code
		}(i, code)
	}
	wg.Wait()
	close(results)
	successes, conflicts := 0, 0
	for status := range results {
		if status == http.StatusCreated {
			successes++
		} else if status == http.StatusConflict {
			conflicts++
		} else {
			t.Fatalf("unexpected concurrent pairing status %d", status)
		}
	}
	if successes != seatLimit || conflicts != len(invites)-seatLimit {
		t.Fatalf("successes=%d conflicts=%d want %d/%d", successes, conflicts, seatLimit, len(invites)-seatLimit)
	}
	var count int
	if err := app.broker.db.QueryRow(`SELECT seat_count FROM seat_capacity WHERE id = ?`, seatCapacityID).Scan(&count); err != nil {
		t.Fatal(err)
	}
	if count != seatLimit {
		t.Fatalf("seat count=%d want %d", count, seatLimit)
	}

	// A consumed invitation cannot create a second pairing even with a new key.
	firstInvite := invites[0]
	second := jsonRequest(t, handler, http.MethodPost, "/v1/remote-companion/pairings", protocolBody(map[string]any{"invitation_code": firstInvite, "desktop_device_id": "other", "desktop_public_key": testDesktopPublicKey}), map[string]string{"Idempotency-Key": "seat-pair-retry"})
	if second.Code != http.StatusConflict && second.Code != http.StatusBadRequest {
		t.Fatalf("single-use invitation status=%d body=%s", second.Code, second.Body.String())
	}
}

func TestExpiredReservationIsReclaimedBeforeNewSeat(t *testing.T) {
	app := newTestApp(t)
	defer app.close()
	invite := jsonRequest(t, app.handler, http.MethodPost, "/v1/remote-companion/invitations", protocolBody(nil), map[string]string{"Authorization": "Bearer " + app.cfg.OperatorToken, "Idempotency-Key": "expire-invite-1"})
	code := wireBody(t, invite)["invitation_code"].(string)
	created := jsonRequest(t, app.handler, http.MethodPost, "/v1/remote-companion/pairings", protocolBody(map[string]any{"invitation_code": code, "desktop_public_key": testDesktopPublicKey}), map[string]string{"Idempotency-Key": "expire-pair-1"})
	if created.Code != http.StatusCreated {
		t.Fatalf("create status=%d body=%s", created.Code, created.Body.String())
	}
	var reservation string
	if err := app.broker.db.QueryRow(`SELECT reservation_expires_at FROM pairings WHERE id = ?`, wireBody(t, created)["pairing_id"]).Scan(&reservation); err != nil {
		t.Fatal(err)
	}
	deadline, err := parseTimestamp(reservation)
	if err != nil {
		t.Fatal(err)
	}
	app.broker.now = func() time.Time { return deadline.Add(time.Second) }
	secondInvite := jsonRequest(t, app.handler, http.MethodPost, "/v1/remote-companion/invitations", protocolBody(nil), map[string]string{"Authorization": "Bearer " + app.cfg.OperatorToken, "Idempotency-Key": "expire-invite-2"})
	secondCode := wireBody(t, secondInvite)["invitation_code"].(string)
	second := jsonRequest(t, app.handler, http.MethodPost, "/v1/remote-companion/pairings", protocolBody(map[string]any{"invitation_code": secondCode, "desktop_public_key": testDesktopPublicKey}), map[string]string{"Idempotency-Key": "expire-pair-2"})
	if second.Code != http.StatusCreated {
		t.Fatalf("reclaim create status=%d body=%s", second.Code, second.Body.String())
	}
	var state string
	var released int
	if err := app.broker.db.QueryRow(`SELECT state, seat_released FROM pairings WHERE id = ?`, wireBody(t, created)["pairing_id"]).Scan(&state, &released); err != nil {
		t.Fatal(err)
	}
	if state != "expired" || released != 1 {
		t.Fatalf("expired pairing state=%s released=%d", state, released)
	}
	var credentialStatus string
	if err := app.broker.db.QueryRow(`SELECT status FROM device_credentials WHERE pairing_id = ? AND role = 'desktop'`, wireBody(t, created)["pairing_id"]).Scan(&credentialStatus); err != nil {
		t.Fatal(err)
	}
	if credentialStatus != "revoked" {
		t.Fatalf("expired pairing credential status=%s", credentialStatus)
	}
	var count int
	if err := app.broker.db.QueryRow(`SELECT seat_count FROM seat_capacity WHERE id = ?`, seatCapacityID).Scan(&count); err != nil {
		t.Fatal(err)
	}
	if count != 1 {
		t.Fatalf("seat count=%d want 1 after reclaim and reserve", count)
	}
}

func TestPendingPairExpiresOnReadAndClaimReplay(t *testing.T) {
	app := newTestApp(t)
	defer app.close()
	invite := jsonRequest(t, app.handler, http.MethodPost, "/v1/remote-companion/invitations", protocolBody(nil), map[string]string{"Authorization": "Bearer " + app.cfg.OperatorToken, "Idempotency-Key": "expire-read-invite"})
	created := jsonRequest(t, app.handler, http.MethodPost, "/v1/remote-companion/pairings", protocolBody(map[string]any{"invitation_code": wireBody(t, invite)["invitation_code"], "desktop_device_id": "desktop-expiring", "desktop_public_key": testDesktopPublicKey}), map[string]string{"Idempotency-Key": "expire-read-pair"})
	createdBody := wireBody(t, created)
	pairingID := createdBody["pairing_id"].(string)
	claimBody := protocolBody(map[string]any{"pairing_id": pairingID, "claim_secret_or_manual_code": createdBody["claim_secret"], "ios_device_id": "ios-expiring", "ios_public_key": testIOSPublicKey})
	claimed := jsonRequest(t, app.handler, http.MethodPost, "/v1/remote-companion/pairings/claim", claimBody, map[string]string{"Idempotency-Key": "expire-read-claim"})
	if claimed.Code != http.StatusOK {
		t.Fatalf("claim status=%d body=%s", claimed.Code, claimed.Body.String())
	}
	deadline, err := parseTimestamp(wireBody(t, claimed)["expires_at"].(string))
	if err != nil {
		t.Fatal(err)
	}
	app.broker.now = func() time.Time { return deadline.Add(time.Second) }
	read := jsonRequest(t, app.handler, http.MethodGet, "/v1/remote-companion/pairings/"+pairingID, nil, map[string]string{"Authorization": "Bearer " + createdBody["desktop_pair_token"].(string)})
	if read.Code != http.StatusGone || wireBody(t, read)["error_code"] != "pairing_expired" {
		t.Fatalf("expired read=%d %s", read.Code, read.Body.String())
	}
	replay := jsonRequest(t, app.handler, http.MethodPost, "/v1/remote-companion/pairings/claim", claimBody, map[string]string{"Idempotency-Key": "expire-read-claim"})
	if replay.Code != http.StatusGone || wireBody(t, replay)["error_code"] != "pairing_expired" {
		t.Fatalf("expired claim replay=%d %s", replay.Code, replay.Body.String())
	}
	var count int
	if err := app.broker.db.QueryRow(`SELECT seat_count FROM seat_capacity WHERE id = ?`, seatCapacityID).Scan(&count); err != nil {
		t.Fatal(err)
	}
	if count != 0 {
		t.Fatalf("seat count=%d want 0", count)
	}
}

func TestOperatorCapacityReadback(t *testing.T) {
	app := newTestApp(t)
	defer app.close()
	unauthorized := jsonRequest(t, app.handler, http.MethodGet, "/v1/remote-companion/capacity", nil, nil)
	if unauthorized.Code != http.StatusUnauthorized {
		t.Fatalf("unauthorized capacity status=%d", unauthorized.Code)
	}
	read := jsonRequest(t, app.handler, http.MethodGet, "/v1/remote-companion/capacity", nil, map[string]string{"Authorization": "Bearer " + app.cfg.OperatorToken})
	body := wireBody(t, read)
	if read.Code != http.StatusOK || body["seat_count"] != float64(0) || body["seat_limit"] != float64(40) || body["warning_threshold"] != float64(35) || body["warning"] != false {
		t.Fatalf("capacity readback=%d %#v", read.Code, body)
	}
}

func TestPartialRevokeRetryReceiptAndCredentialDenial(t *testing.T) {
	app := newTestApp(t)
	defer app.close()
	created := createConfirmedHTTPPairing(t, app)
	app.provider.mu.Lock()
	app.provider.failDeleteFor[created.iosProviderID] = true
	app.provider.mu.Unlock()
	first := jsonRequest(t, app.handler, http.MethodDelete, "/v1/remote-companion/pairings/"+created.pairingID, nil, map[string]string{"Authorization": "Bearer " + created.desktopToken, "Idempotency-Key": "revoke-1"})
	if first.Code != http.StatusAccepted || wireBody(t, first)["state"] != "provider_reclaim_pending" {
		t.Fatalf("partial revoke=%d %s", first.Code, first.Body.String())
	}
	firstBody := wireBody(t, first)
	app.provider.mu.Lock()
	delete(app.provider.failDeleteFor, created.iosProviderID)
	app.provider.mu.Unlock()
	second := jsonRequest(t, app.handler, http.MethodDelete, "/v1/remote-companion/pairings/"+created.pairingID, nil, map[string]string{"Authorization": "Bearer " + created.desktopToken, "Idempotency-Key": "revoke-2"})
	if second.Code != http.StatusOK || wireBody(t, second)["state"] != "revoked" {
		t.Fatalf("final revoke=%d %s", second.Code, second.Body.String())
	}
	readback := jsonRequest(t, app.handler, http.MethodGet, "/v1/remote-companion/revocations/"+firstBody["revocation_receipt_id"].(string), nil, map[string]string{"Authorization": "Bearer " + firstBody["revocation_receipt_token"].(string)})
	readbackBody := wireBody(t, readback)
	if readback.Code != http.StatusOK || readbackBody["seat_released"] != true || readbackBody["state"] != "revoked" {
		t.Fatalf("receipt readback=%d %s", readback.Code, readback.Body.String())
	}
	after := jsonRequest(t, app.handler, http.MethodGet, "/v1/remote-companion/pairings/"+created.pairingID, nil, map[string]string{"Authorization": "Bearer " + created.desktopToken})
	if after.Code != http.StatusGone || wireBody(t, after)["error_code"] != "pair_revoked" {
		t.Fatalf("revoked credential response=%d %s", after.Code, after.Body.String())
	}
}

type confirmedHTTPPairing struct {
	pairingID, desktopToken, iosToken, iosProviderID string
}

func createConfirmedHTTPPairing(t *testing.T, app *testApp) confirmedHTTPPairing {
	t.Helper()
	invite := jsonRequest(t, app.handler, http.MethodPost, "/v1/remote-companion/invitations", protocolBody(nil), map[string]string{"Authorization": "Bearer " + app.cfg.OperatorToken, "Idempotency-Key": "confirm-invite"})
	inviteCode := wireBody(t, invite)["invitation_code"].(string)
	created := jsonRequest(t, app.handler, http.MethodPost, "/v1/remote-companion/pairings", protocolBody(map[string]any{"invitation_code": inviteCode, "desktop_device_id": "desktop", "desktop_public_key": testDesktopPublicKey}), map[string]string{"Idempotency-Key": "confirm-pair"})
	createdBody := wireBody(t, created)
	claimed := jsonRequest(t, app.handler, http.MethodPost, "/v1/remote-companion/pairings/claim", protocolBody(map[string]any{"pairing_id": createdBody["pairing_id"], "claim_secret_or_manual_code": createdBody["claim_secret"], "ios_device_id": "ios", "ios_public_key": testIOSPublicKey}), map[string]string{"Idempotency-Key": "confirm-claim"})
	claimBody := wireBody(t, claimed)
	jsonRequest(t, app.handler, http.MethodPost, "/v1/remote-companion/pairings/"+createdBody["pairing_id"].(string)+"/confirm", protocolBody(map[string]any{"authentication_string": claimBody["authentication_string"]}), map[string]string{"Authorization": "Bearer " + createdBody["desktop_pair_token"].(string), "Idempotency-Key": "confirm-confirm"})
	var iosProviderID string
	if err := app.broker.db.QueryRow(`SELECT ios_provider_user_id FROM pairings WHERE id = ?`, createdBody["pairing_id"]).Scan(&iosProviderID); err != nil {
		t.Fatal(err)
	}
	return confirmedHTTPPairing{pairingID: createdBody["pairing_id"].(string), desktopToken: createdBody["desktop_pair_token"].(string), iosToken: claimBody["ios_claim_token"].(string), iosProviderID: iosProviderID}
}

func TestStrictProtocolOperatorAndUnknownJSON(t *testing.T) {
	app := newTestApp(t)
	defer app.close()
	for _, authorization := range []string{"Bearer wrong", "Basic " + app.cfg.OperatorToken, app.cfg.OperatorToken} {
		wrongOperator := jsonRequest(t, app.handler, http.MethodPost, "/v1/remote-companion/invitations", protocolBody(nil), map[string]string{"Authorization": authorization, "Idempotency-Key": "strict-1"})
		if wrongOperator.Code != http.StatusUnauthorized {
			t.Fatalf("wrong operator authorization=%q status=%d body=%s", authorization, wrongOperator.Code, wrongOperator.Body.String())
		}
	}
	wrongProtocol := jsonRequest(t, app.handler, http.MethodPost, "/v1/remote-companion/invitations", map[string]any{"protocol_version": "opl_remote_transport.v0"}, map[string]string{"Authorization": "Bearer " + app.cfg.OperatorToken, "Idempotency-Key": "strict-2"})
	if wrongProtocol.Code != http.StatusBadRequest || wireBody(t, wrongProtocol)["error_code"] != "unsupported_protocol" {
		t.Fatalf("wrong protocol status=%d body=%s", wrongProtocol.Code, wrongProtocol.Body.String())
	}
	unknown := jsonRequest(t, app.handler, http.MethodPost, "/v1/remote-companion/invitations", map[string]any{"protocol_version": ProtocolVersion, "unexpected": true}, map[string]string{"Authorization": "Bearer " + app.cfg.OperatorToken, "Idempotency-Key": "strict-3"})
	if unknown.Code != http.StatusBadRequest || wireBody(t, unknown)["error_code"] != "invalid_request" {
		t.Fatalf("unknown field status=%d body=%s", unknown.Code, unknown.Body.String())
	}
}

func TestProviderProvisionFailureLeavesReclaimableState(t *testing.T) {
	app := newTestApp(t)
	defer app.close()
	app.provider.failProvisionAfterDesktop = true
	created := createPairingUntilClaimed(t, app)
	confirmed := jsonRequest(t, app.handler, http.MethodPost, "/v1/remote-companion/pairings/"+created.pairingID+"/confirm", protocolBody(map[string]any{"authentication_string": created.authString}), map[string]string{"Authorization": "Bearer " + created.desktopToken, "Idempotency-Key": "provision-fail-confirm"})
	if confirmed.Code != http.StatusServiceUnavailable {
		t.Fatalf("provision failure status=%d body=%s", confirmed.Code, confirmed.Body.String())
	}
	var state, desktopID, iosID string
	if err := app.broker.db.QueryRow(`SELECT state, desktop_provider_user_id, ios_provider_user_id FROM pairings WHERE id = ?`, created.pairingID).Scan(&state, &desktopID, &iosID); err != nil {
		t.Fatal(err)
	}
	if state != "provider_reclaim_pending" || desktopID == "" || iosID == "" {
		t.Fatalf("partial provision state=%s desktop=%s ios=%s", state, desktopID, iosID)
	}
}

func TestProviderSuccessBeforeDatabaseFailureIsReclaimableAfterRestart(t *testing.T) {
	app := newTestApp(t)
	defer app.close()
	created := createPairingUntilClaimed(t, app)
	app.provider.afterProvision = func() { _ = app.db.Close() }
	confirmed := jsonRequest(t, app.handler, http.MethodPost, "/v1/remote-companion/pairings/"+created.pairingID+"/confirm", protocolBody(map[string]any{"authentication_string": created.authString}), map[string]string{"Authorization": "Bearer " + created.desktopToken, "Idempotency-Key": "crash-confirm"})
	if confirmed.Code != http.StatusInternalServerError {
		t.Fatalf("database failure status=%d body=%s", confirmed.Code, confirmed.Body.String())
	}
	restartedDB, err := OpenDB(context.Background(), app.cfg.DBPath)
	if err != nil {
		t.Fatal(err)
	}
	app.db = restartedDB
	restartedBroker, err := NewBroker(restartedDB, app.cfg, app.provider)
	if err != nil {
		t.Fatal(err)
	}
	restartedHTTP, err := NewHTTPServer(restartedBroker, app.cfg.OperatorToken)
	if err != nil {
		t.Fatal(err)
	}
	app.broker = restartedBroker
	app.handler = restartedHTTP.Handler()
	revoke := jsonRequest(t, app.handler, http.MethodDelete, "/v1/remote-companion/pairings/"+created.pairingID, nil, map[string]string{"Authorization": "Bearer " + created.desktopToken, "Idempotency-Key": "crash-revoke"})
	if revoke.Code != http.StatusOK || wireBody(t, revoke)["state"] != "revoked" {
		t.Fatalf("recovery revoke=%d body=%s", revoke.Code, revoke.Body.String())
	}
	app.provider.mu.Lock()
	defer app.provider.mu.Unlock()
	if len(app.provider.users) != 0 {
		t.Fatalf("provider users after recovery=%v", app.provider.users)
	}
}

type claimedHTTPPairing struct {
	pairingID, desktopToken, authString string
}

func createPairingUntilClaimed(t *testing.T, app *testApp) claimedHTTPPairing {
	t.Helper()
	invite := jsonRequest(t, app.handler, http.MethodPost, "/v1/remote-companion/invitations", protocolBody(nil), map[string]string{"Authorization": "Bearer " + app.cfg.OperatorToken, "Idempotency-Key": "fail-invite"})
	inviteCode := wireBody(t, invite)["invitation_code"].(string)
	created := jsonRequest(t, app.handler, http.MethodPost, "/v1/remote-companion/pairings", protocolBody(map[string]any{"invitation_code": inviteCode, "desktop_device_id": "desktop", "desktop_public_key": testDesktopPublicKey}), map[string]string{"Idempotency-Key": "fail-pair"})
	createdBody := wireBody(t, created)
	claimed := jsonRequest(t, app.handler, http.MethodPost, "/v1/remote-companion/pairings/claim", protocolBody(map[string]any{"pairing_id": createdBody["pairing_id"], "claim_secret_or_manual_code": createdBody["claim_secret"], "ios_device_id": "ios", "ios_public_key": testIOSPublicKey}), map[string]string{"Idempotency-Key": "fail-claim"})
	claimBody := wireBody(t, claimed)
	return claimedHTTPPairing{pairingID: createdBody["pairing_id"].(string), desktopToken: createdBody["desktop_pair_token"].(string), authString: claimBody["authentication_string"].(string)}
}
