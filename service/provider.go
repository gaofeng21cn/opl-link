package service

import (
	"bytes"
	"compress/zlib"
	"context"
	"crypto/hmac"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"time"
)

type Provider interface {
	Configured() bool
	SDKAppID() int64
	PushBusinessID() int64
	PairIDs(string) providerPair
	ProvisionPair(context.Context, string) (providerPair, error)
	KickUser(context.Context, string) error
	DeleteUser(context.Context, string) error
	UserAbsent(context.Context, string) (bool, error)
	SignUserSig(context.Context, string, time.Time, time.Duration) (string, time.Time, error)
}

type TencentProvider struct {
	config TencentConfig
	client *http.Client
}

func NewTencentProvider(config TencentConfig) *TencentProvider {
	return &TencentProvider{config: config, client: &http.Client{Timeout: 5 * time.Second}}
}

func (p *TencentProvider) Configured() bool {
	return p.config.SDKAppID > 0 && p.config.AdminIdentifier != "" && p.config.Secret != "" && p.config.BaseURL != ""
}

func (p *TencentProvider) SDKAppID() int64 { return p.config.SDKAppID }

func (p *TencentProvider) PushBusinessID() int64 { return p.config.PushBusinessID }

func (p *TencentProvider) PairIDs(pairingID string) providerPair {
	return providerPair{DesktopUserID: tencentPairUserID(pairingID, "desktop"), IOSUserID: tencentPairUserID(pairingID, "ios")}
}

func (p *TencentProvider) ProvisionPair(ctx context.Context, pairingID string) (providerPair, error) {
	pair := p.PairIDs(pairingID)
	if !p.Configured() {
		return pair, errProviderNotConfig
	}
	if err := p.importUser(ctx, pair.DesktopUserID); err != nil {
		return pair, err
	}
	if err := p.importUser(ctx, pair.IOSUserID); err != nil {
		return pair, err
	}
	for _, userID := range []string{pair.DesktopUserID, pair.IOSUserID} {
		absent, err := p.UserAbsent(ctx, userID)
		if err != nil || absent {
			return pair, errProviderUnavailable
		}
	}
	return pair, nil
}

func (p *TencentProvider) KickUser(ctx context.Context, userID string) error {
	if !p.Configured() {
		return errProviderNotConfig
	}
	_, err := p.post(ctx, "/v4/im_open_login_svc/kick", map[string]any{"UserID": userID})
	return err
}

func (p *TencentProvider) DeleteUser(ctx context.Context, userID string) error {
	if !p.Configured() {
		return errProviderNotConfig
	}
	_, err := p.post(ctx, "/v4/im_open_login_svc/account_delete", map[string]any{"DeleteItem": []map[string]string{{"UserID": userID}}})
	return err
}

func (p *TencentProvider) UserAbsent(ctx context.Context, userID string) (bool, error) {
	if !p.Configured() {
		return false, errProviderNotConfig
	}
	payload, err := p.post(ctx, "/v4/im_open_login_svc/account_check", map[string]any{"CheckItem": []map[string]string{{"UserID": userID}}})
	if err != nil {
		return false, err
	}
	items, ok := payload["CheckItem"].([]any)
	if !ok || len(items) != 1 {
		return false, errProviderUnavailable
	}
	item, ok := items[0].(map[string]any)
	if !ok {
		return false, errProviderUnavailable
	}
	switch strings.ToLower(strings.TrimSpace(stringValue(item["AccountStatus"]))) {
	case "notimported":
		return true, nil
	case "imported":
		return false, nil
	default:
		return false, errProviderUnavailable
	}
}

func (p *TencentProvider) SignUserSig(_ context.Context, userID string, now time.Time, ttl time.Duration) (string, time.Time, error) {
	if !p.Configured() {
		return "", time.Time{}, errProviderNotConfig
	}
	if strings.TrimSpace(userID) == "" || ttl <= 0 {
		return "", time.Time{}, errProviderUnavailable
	}
	expires := now.UTC().Add(ttl)
	sig, err := tencentUserSig(p.config.Secret, p.config.SDKAppID, userID, now.UTC(), ttl)
	if err != nil {
		return "", time.Time{}, errProviderUnavailable
	}
	return sig, expires, nil
}

func (p *TencentProvider) importUser(ctx context.Context, userID string) error {
	_, err := p.post(ctx, "/v4/im_open_login_svc/account_import", map[string]any{"UserID": userID})
	return err
}

func (p *TencentProvider) post(ctx context.Context, path string, payload any) (map[string]any, error) {
	if !p.Configured() {
		return nil, errProviderNotConfig
	}
	endpoint, err := url.Parse(p.config.BaseURL + path)
	if err != nil {
		return nil, errProviderUnavailable
	}
	now := time.Now().UTC()
	query := endpoint.Query()
	query.Set("sdkappid", strconv.FormatInt(p.config.SDKAppID, 10))
	query.Set("identifier", p.config.AdminIdentifier)
	userSig, err := tencentUserSig(p.config.Secret, p.config.SDKAppID, p.config.AdminIdentifier, now, 5*time.Minute)
	if err != nil {
		return nil, errProviderUnavailable
	}
	query.Set("usersig", userSig)
	query.Set("random", strconv.FormatInt(now.UnixNano()&0x7fffffff, 10))
	query.Set("contenttype", "json")
	endpoint.RawQuery = query.Encode()
	body, err := json.Marshal(payload)
	if err != nil {
		return nil, errProviderUnavailable
	}
	request, err := http.NewRequestWithContext(ctx, http.MethodPost, endpoint.String(), bytes.NewReader(body))
	if err != nil {
		return nil, errProviderUnavailable
	}
	request.Header.Set("Content-Type", "application/json")
	response, err := p.client.Do(request)
	if err != nil {
		return nil, errProviderUnavailable
	}
	defer response.Body.Close()
	if response.StatusCode < 200 || response.StatusCode >= 300 {
		_, _ = io.Copy(io.Discard, io.LimitReader(response.Body, 1024))
		return nil, errProviderUnavailable
	}
	var result map[string]any
	if err := json.NewDecoder(io.LimitReader(response.Body, maxJSONBodyBytes)).Decode(&result); err != nil {
		return nil, errProviderUnavailable
	}
	if code, ok := result["ErrorCode"]; ok && !providerSuccessCode(code) {
		return nil, errProviderUnavailable
	}
	if status, ok := result["ActionStatus"].(string); ok && status != "OK" && status != "" {
		return nil, errProviderUnavailable
	}
	return result, nil
}

func providerSuccessCode(value any) bool {
	switch code := value.(type) {
	case float64:
		return code == 0
	case int:
		return code == 0
	case string:
		return code == "0"
	default:
		return false
	}
}

func tencentPairUserID(pairingID, role string) string {
	sum := sha256.Sum256([]byte("opl-link:" + pairingID + ":" + role))
	return "opl-link-" + role + "-" + hex.EncodeToString(sum[:12])
}

func tencentUserSig(secret string, sdkAppID int64, userID string, now time.Time, ttl time.Duration) (string, error) {
	expire := int64(ttl / time.Second)
	if strings.TrimSpace(secret) == "" || sdkAppID <= 0 || strings.TrimSpace(userID) == "" || expire <= 0 {
		return "", errProviderNotConfig
	}
	now = now.UTC()
	message := fmt.Sprintf("TLS.identifier:%s\nTLS.sdkappid:%d\nTLS.time:%d\nTLS.expire:%d\n", userID, sdkAppID, now.Unix(), expire)
	mac := hmac.New(sha256.New, []byte(secret))
	if _, err := mac.Write([]byte(message)); err != nil {
		return "", err
	}
	doc := map[string]any{
		"TLS.ver":        "2.0",
		"TLS.identifier": userID,
		"TLS.sdkappid":   sdkAppID,
		"TLS.expire":     expire,
		"TLS.time":       now.Unix(),
		"TLS.sig":        base64.StdEncoding.EncodeToString(mac.Sum(nil)),
	}
	plain, err := json.Marshal(doc)
	if err != nil {
		return "", err
	}
	var compressed bytes.Buffer
	writer := zlib.NewWriter(&compressed)
	if _, err := writer.Write(plain); err != nil {
		_ = writer.Close()
		return "", err
	}
	if err := writer.Close(); err != nil {
		return "", err
	}
	encoded := base64.StdEncoding.EncodeToString(compressed.Bytes())
	return strings.NewReplacer("+", "*", "/", "-", "=", "_").Replace(encoded), nil
}

func stringValue(value any) string {
	result, _ := value.(string)
	return result
}
