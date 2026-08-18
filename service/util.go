package service

import (
	"crypto/hmac"
	"crypto/rand"
	"crypto/sha256"
	"crypto/subtle"
	"encoding/base64"
	"encoding/binary"
	"encoding/hex"
	"fmt"
	"strings"
	"time"
)

func randomBytes(size int) ([]byte, error) {
	value := make([]byte, size)
	if _, err := rand.Read(value); err != nil {
		return nil, err
	}
	return value, nil
}

func randomToken() (string, error) {
	raw, err := randomBytes(tokenBytes)
	if err != nil {
		return "", err
	}
	return base64.RawURLEncoding.EncodeToString(raw), nil
}

func randomID(prefix string) (string, error) {
	token, err := randomToken()
	if err != nil {
		return "", err
	}
	return prefix + "-" + token, nil
}

func stableID(prefix, key string) string {
	sum := sha256.Sum256([]byte(prefix + "\x00" + key))
	return prefix + "-" + hex.EncodeToString(sum[:16])
}

func requestHash(parts ...string) string {
	hash := sha256.New()
	for _, part := range parts {
		_, _ = hash.Write([]byte(fmt.Sprintf("%d:%s|", len([]byte(part)), part)))
	}
	return hex.EncodeToString(hash.Sum(nil))
}

func credentialHash(token string) string {
	sum := sha256.Sum256([]byte(token))
	return hex.EncodeToString(sum[:])
}

func hmacDigest(key, salt, value []byte) []byte {
	mac := hmac.New(sha256.New, key)
	_, _ = mac.Write(salt)
	_, _ = mac.Write(value)
	return mac.Sum(nil)
}

func stableToken(key []byte, label, value string) string {
	return base64.RawURLEncoding.EncodeToString(hmacDigest(key, []byte(label), []byte(value)))
}

type tokenDigest struct{ Hash, Salt string }

func makeTokenDigest(key []byte, token string) (tokenDigest, error) {
	salt, err := randomBytes(16)
	if err != nil {
		return tokenDigest{}, err
	}
	return tokenDigest{Hash: hex.EncodeToString(hmacDigest(key, salt, []byte(token))), Salt: hex.EncodeToString(salt)}, nil
}

func tokenMatches(key []byte, hash, salt, token string) bool {
	saltBytes, saltErr := hex.DecodeString(salt)
	expected, hashErr := hex.DecodeString(hash)
	if saltErr != nil {
		saltBytes = nil
	}
	if hashErr != nil || len(expected) != sha256.Size {
		expected = make([]byte, sha256.Size)
	}
	return subtle.ConstantTimeCompare(hmacDigest(key, saltBytes, []byte(token)), expected) == 1
}

func constantTimeEqual(left, right string) bool {
	if len(left) != len(right) {
		return false
	}
	return subtle.ConstantTimeCompare([]byte(left), []byte(right)) == 1
}

func parseTimestamp(value string) (time.Time, error) {
	parsed, err := time.Parse(time.RFC3339Nano, strings.TrimSpace(value))
	if err != nil {
		return time.Time{}, err
	}
	return parsed.UTC(), nil
}

func formatTimestamp(value time.Time) string { return value.UTC().Format(time.RFC3339Nano) }

func manualCodeFromBytes(raw []byte) string {
	const alphabet = "0123456789ABCDEFGHJKMNPQRSTVWXYZ"
	var result strings.Builder
	result.Grow(12)
	for _, value := range raw[:12] {
		result.WriteByte(alphabet[int(value)&31])
	}
	return result.String()
}

func stableManualCode(key []byte, pairingID, idempotencyKey string) string {
	return manualCodeFromBytes(hmacDigest(key, []byte("manual-code:"+pairingID), []byte(idempotencyKey)))
}

func compactManualCode(value string) string {
	value = strings.ToUpper(strings.TrimSpace(value))
	return strings.Map(func(char rune) rune {
		switch char {
		case ' ', '-', '\t', '\r', '\n':
			return -1
		default:
			return char
		}
	}, value)
}

func normalizeManualCode(value string) (string, bool) {
	value = compactManualCode(value)
	if len(value) != 12 {
		return value, false
	}
	const alphabet = "0123456789ABCDEFGHJKMNPQRSTVWXYZ"
	for _, char := range value {
		if !strings.ContainsRune(alphabet, char) {
			return value, false
		}
	}
	return value, true
}

func authenticationString(pairingID, desktopPublicKey, iosPublicKey string) string {
	serialize := func(name, value string) string {
		return fmt.Sprintf("%s=%d:%s", name, len([]byte(value)), value)
	}
	input := strings.Join([]string{
		serialize("pair_id", pairingID),
		serialize("desktop_public_key", desktopPublicKey),
		serialize("ios_public_key", iosPublicKey),
	}, "|")
	sum := sha256.Sum256([]byte(input))
	value := binary.BigEndian.Uint32(sum[:4]) % 1_000_000
	return fmt.Sprintf("%03d %03d", value/1_000, value%1_000)
}

func validID(value, prefix string) bool {
	if !strings.HasPrefix(value, prefix) || len(value) > 160 {
		return false
	}
	for _, char := range value {
		if !(char == '-' || char == '_' || char >= '0' && char <= '9' || char >= 'A' && char <= 'Z' || char >= 'a' && char <= 'z') {
			return false
		}
	}
	return true
}

func validatePublicKey(value string) error {
	decoded, err := base64.RawURLEncoding.DecodeString(value)
	if err != nil || len(decoded) != 32 {
		return errInvalidPublicKey
	}
	return nil
}
