package service

import (
	"bytes"
	"compress/zlib"
	"context"
	"crypto/hmac"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"
)

func TestTencentProviderProvisionReclaimAndUserSigWire(t *testing.T) {
	var mu sync.Mutex
	paths := make([]string, 0, 8)
	deleted := false
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		mu.Lock()
		paths = append(paths, r.URL.Path)
		mu.Unlock()
		if r.URL.Query().Get("sdkappid") != "1400000000" || r.URL.Query().Get("identifier") != "admin" || r.URL.Query().Get("usersig") == "" || r.URL.Query().Get("contenttype") != "json" {
			t.Errorf("Tencent query = %s", r.URL.RawQuery)
		}
		w.Header().Set("Content-Type", "application/json")
		switch r.URL.Path {
		case "/v4/im_open_login_svc/account_check":
			mu.Lock()
			status := "Imported"
			if deleted {
				status = "NotImported"
			}
			mu.Unlock()
			_, _ = io.WriteString(w, `{"ActionStatus":"OK","ErrorCode":0,"CheckItem":[{"AccountStatus":"`+status+`"}]}`)
		case "/v4/im_open_login_svc/account_delete":
			mu.Lock()
			deleted = true
			mu.Unlock()
			_, _ = io.WriteString(w, `{"ActionStatus":"OK","ErrorCode":0}`)
		default:
			_, _ = io.WriteString(w, `{"ActionStatus":"OK","ErrorCode":0}`)
		}
	}))
	defer server.Close()
	provider := NewTencentProvider(TencentConfig{SDKAppID: 1400000000, AdminIdentifier: "admin", Secret: "test-secret", BaseURL: server.URL, PushBusinessID: 24680})
	pair, err := provider.ProvisionPair(context.Background(), "pair-test-001")
	if err != nil {
		t.Fatal(err)
	}
	if pair.DesktopUserID == "" || pair.IOSUserID == "" || provider.PushBusinessID() != 24680 {
		t.Fatalf("provider pair=%#v business_id=%d", pair, provider.PushBusinessID())
	}
	if err := provider.KickUser(context.Background(), pair.DesktopUserID); err != nil {
		t.Fatal(err)
	}
	if err := provider.DeleteUser(context.Background(), pair.DesktopUserID); err != nil {
		t.Fatal(err)
	}
	absent, err := provider.UserAbsent(context.Background(), pair.DesktopUserID)
	if err != nil || !absent {
		t.Fatalf("absence=%v err=%v", absent, err)
	}
	mu.Lock()
	callCount := len(paths)
	mu.Unlock()
	if callCount != 7 {
		t.Fatalf("Tencent calls=%d want 7", callCount)
	}

	now := time.Unix(1700000000, 0).UTC()
	sig, expires, err := provider.SignUserSig(context.Background(), "opl-link-user", now, time.Hour)
	if err != nil || !expires.Equal(now.Add(time.Hour)) {
		t.Fatalf("sig=%q expires=%s err=%v", sig, expires, err)
	}
	compressed, err := base64.StdEncoding.DecodeString(strings.NewReplacer("*", "+", "-", "/", "_", "=").Replace(sig))
	if err != nil {
		t.Fatal(err)
	}
	reader, err := zlib.NewReader(bytes.NewReader(compressed))
	if err != nil {
		t.Fatal(err)
	}
	plain, err := io.ReadAll(reader)
	if err != nil {
		t.Fatal(err)
	}
	_ = reader.Close()
	var doc map[string]any
	if err := json.Unmarshal(plain, &doc); err != nil {
		t.Fatal(err)
	}
	if doc["TLS.identifier"] != "opl-link-user" || doc["TLS.sdkappid"] != float64(1400000000) || doc["TLS.expire"] != float64(3600) {
		t.Fatalf("UserSig document=%#v", doc)
	}
	message := "TLS.identifier:opl-link-user\nTLS.sdkappid:1400000000\nTLS.time:1700000000\nTLS.expire:3600\n"
	mac := hmac.New(sha256.New, []byte("test-secret"))
	_, _ = mac.Write([]byte(message))
	if doc["TLS.sig"] != base64.StdEncoding.EncodeToString(mac.Sum(nil)) {
		t.Fatalf("UserSig signature=%v", doc["TLS.sig"])
	}
}

func TestTencentProviderNotImportedStateAndUnconfiguredNoSyntheticSignature(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		_, _ = io.WriteString(w, `{"ActionStatus":"OK","ErrorCode":0,"CheckItem":[{"AccountStatus":"NotImported"}]}`)
	}))
	defer server.Close()
	provider := NewTencentProvider(TencentConfig{SDKAppID: 1400000000, AdminIdentifier: "admin", Secret: "secret", BaseURL: server.URL})
	absent, err := provider.UserAbsent(context.Background(), "user")
	if err != nil || !absent {
		t.Fatalf("NotImported absent=%v err=%v", absent, err)
	}
	unconfigured := NewTencentProvider(TencentConfig{})
	if _, _, err := unconfigured.SignUserSig(context.Background(), "user", time.Now(), time.Hour); err == nil {
		t.Fatal("unconfigured provider produced a synthetic UserSig")
	}
}
