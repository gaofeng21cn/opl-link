package service

import "testing"

func setValidConfigEnv(t *testing.T, brokerURL string) {
	t.Helper()
	t.Setenv("OPL_LINK_TOKEN_HASH_KEY", "01234567890123456789012345678901")
	t.Setenv("OPL_LINK_OPERATOR_TOKEN", "operator-test-token")
	t.Setenv("OPL_REMOTE_COMPANION_BROKER_URL", brokerURL)
	t.Setenv("OPL_TENCENT_IM_SDK_APP_ID", "1400000000")
	t.Setenv("OPL_TENCENT_IM_APNS_BUSINESS_ID", "")
	t.Setenv("OPL_TENCENT_IM_ADMIN_IDENTIFIER", "admin")
	t.Setenv("OPL_TENCENT_IM_SECRET", "test-secret")
	t.Setenv("OPL_TENCENT_IM_BASE_URL", "https://tencent.example.test")
}

func TestLoadConfigRequiresHTTPSOrigin(t *testing.T) {
	for _, brokerURL := range []string{
		"http://link.example.test",
		"https://link.example.test/path",
		"https://link.example.test?query=1",
		"https://link.example.test#fragment",
	} {
		setValidConfigEnv(t, brokerURL)
		if _, err := LoadConfigFromEnv(); err == nil {
			t.Fatalf("accepted non-origin broker URL %q", brokerURL)
		}
	}

	setValidConfigEnv(t, "https://link.example.test/")
	config, err := LoadConfigFromEnv()
	if err != nil {
		t.Fatal(err)
	}
	if config.BrokerURL != "https://link.example.test" {
		t.Fatalf("broker URL = %q", config.BrokerURL)
	}
}

func TestLoadConfigRequiresHTTPSOriginForTencentAPI(t *testing.T) {
	for _, baseURL := range []string{
		"http://tencent.example.test",
		"https://tencent.example.test/path",
		"https://user@tencent.example.test",
		"https://tencent.example.test?query=1",
	} {
		setValidConfigEnv(t, "https://link.example.test")
		t.Setenv("OPL_TENCENT_IM_BASE_URL", baseURL)
		if _, err := LoadConfigFromEnv(); err == nil {
			t.Fatalf("accepted non-origin Tencent API URL %q", baseURL)
		}
	}

	setValidConfigEnv(t, "https://link.example.test")
	t.Setenv("OPL_TENCENT_IM_BASE_URL", "")
	if _, err := LoadConfigFromEnv(); err != nil {
		t.Fatalf("empty Tencent API URL should keep the provider unconfigured: %v", err)
	}
}
