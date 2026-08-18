package service

import (
	"errors"
	"fmt"
	"net/url"
	"os"
	"strconv"
	"strings"
)

const (
	ProtocolVersion = "opl_remote_transport.v1"
	DefaultListen   = ":8080"
	DefaultDBPath   = "/data/opl-link.sqlite"
	ProviderName    = "tencent_cloud_im"
	maxBusinessID   = int64(1<<31 - 1)
)

type Config struct {
	ListenAddr    string
	DBPath        string
	BrokerURL     string
	TokenHashKey  []byte
	OperatorToken string
	Tencent       TencentConfig
}

type TencentConfig struct {
	SDKAppID        int64
	PushBusinessID  int64
	AdminIdentifier string
	Secret          string
	BaseURL         string
}

func LoadConfigFromEnv() (Config, error) {
	key := strings.TrimSpace(os.Getenv("OPL_LINK_TOKEN_HASH_KEY"))
	operator := strings.TrimSpace(os.Getenv("OPL_LINK_OPERATOR_TOKEN"))
	if len([]byte(key)) < 32 {
		return Config{}, errors.New("OPL_LINK_TOKEN_HASH_KEY must be at least 32 bytes")
	}
	if operator == "" {
		return Config{}, errors.New("OPL_LINK_OPERATOR_TOKEN is required")
	}
	brokerURL := strings.TrimRight(strings.TrimSpace(os.Getenv("OPL_LINK_PUBLIC_BASE_URL")), "/")
	if !isHTTPSOrigin(brokerURL) {
		return Config{}, errors.New("OPL_LINK_PUBLIC_BASE_URL must be an HTTPS origin")
	}
	sdkAppID := int64(0)
	sdkAppIDValue := strings.TrimSpace(os.Getenv("OPL_TENCENT_IM_SDK_APP_ID"))
	var err error
	if sdkAppIDValue != "" {
		sdkAppID, err = parsePositiveInt64(sdkAppIDValue)
		if err != nil || sdkAppID > maxBusinessID {
			return Config{}, fmt.Errorf("invalid OPL_TENCENT_IM_SDK_APP_ID")
		}
	}
	pushBusinessID := int64(0)
	if value := strings.TrimSpace(os.Getenv("OPL_TENCENT_IM_APNS_BUSINESS_ID")); value != "" {
		pushBusinessID, err = strconv.ParseInt(value, 10, 64)
		if err != nil || pushBusinessID <= 0 || pushBusinessID > maxBusinessID {
			return Config{}, errors.New("OPL_TENCENT_IM_APNS_BUSINESS_ID must be a positive int32")
		}
	}
	tencentBaseURL := strings.TrimRight(strings.TrimSpace(os.Getenv("OPL_TENCENT_IM_BASE_URL")), "/")
	if tencentBaseURL != "" && !isHTTPSOrigin(tencentBaseURL) {
		return Config{}, errors.New("OPL_TENCENT_IM_BASE_URL must be an HTTPS origin")
	}
	return Config{
		ListenAddr:    firstEnv("OPL_LINK_LISTEN_ADDR", DefaultListen),
		DBPath:        firstEnv("OPL_LINK_DB_PATH", DefaultDBPath),
		BrokerURL:     brokerURL,
		TokenHashKey:  []byte(key),
		OperatorToken: operator,
		Tencent: TencentConfig{
			SDKAppID:        sdkAppID,
			PushBusinessID:  pushBusinessID,
			AdminIdentifier: strings.TrimSpace(os.Getenv("OPL_TENCENT_IM_ADMIN_IDENTIFIER")),
			Secret:          os.Getenv("OPL_TENCENT_IM_SECRET"),
			BaseURL:         tencentBaseURL,
		},
	}, nil
}

func isHTTPSOrigin(value string) bool {
	parsed, err := url.Parse(value)
	return err == nil && parsed.Scheme == "https" && parsed.Host != "" && parsed.User == nil && parsed.Path == "" && parsed.RawPath == "" && parsed.Opaque == "" && parsed.RawQuery == "" && !parsed.ForceQuery && parsed.Fragment == ""
}

func (c Config) ProviderConfigured() bool {
	return c.Tencent.SDKAppID > 0 && c.Tencent.AdminIdentifier != "" && c.Tencent.Secret != "" && c.Tencent.BaseURL != ""
}

func firstEnv(key, fallback string) string {
	if value := strings.TrimSpace(os.Getenv(key)); value != "" {
		return value
	}
	return fallback
}

func parsePositiveInt64(value string) (int64, error) {
	parsed, err := strconv.ParseInt(strings.TrimSpace(value), 10, 64)
	if err != nil || parsed <= 0 {
		return 0, errors.New("not_positive")
	}
	return parsed, nil
}
