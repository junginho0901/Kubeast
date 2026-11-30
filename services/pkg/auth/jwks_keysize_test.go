package auth

import (
	"bytes"
	"crypto/rand"
	"crypto/rsa"
	"encoding/base64"
	"encoding/json"
	"errors"
	"log/slog"
	"math/big"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

// keysServer serves a JWKS of the given keys by kid.
func keysServer(t *testing.T, keys map[string]*rsa.PrivateKey) *httptest.Server {
	t.Helper()
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var list []map[string]string
		for kid, k := range keys {
			list = append(list, map[string]string{
				"kty": "RSA", "kid": kid, "use": "sig", "alg": "RS256",
				"n": base64.RawURLEncoding.EncodeToString(k.N.Bytes()),
				"e": base64.RawURLEncoding.EncodeToString(big.NewInt(int64(k.E)).Bytes()),
			})
		}
		_ = json.NewEncoder(w).Encode(map[string]any{"keys": list})
	}))
	t.Cleanup(srv.Close)
	return srv
}

func keyOf(t *testing.T, bits int) *rsa.PrivateKey {
	t.Helper()
	k, err := rsa.GenerateKey(rand.Reader, bits)
	if err != nil {
		t.Fatal(err)
	}
	return k
}

func logsTo(t *testing.T) *bytes.Buffer {
	t.Helper()
	var buf bytes.Buffer
	before := slog.Default()
	slog.SetDefault(slog.New(slog.NewTextHandler(&buf, nil)))
	t.Cleanup(func() { slog.SetDefault(before) })
	return &buf
}

func TestJWKSKeysUnder2048BitsAreNotUsedAndLogged(t *testing.T) {
	logs := logsTo(t)
	keys := map[string]*rsa.PrivateKey{"k1024": keyOf(t, 1024), "k2047": keyOf(t, 2047), "k2048": keyOf(t, 2048), "k3072": keyOf(t, 3072)}
	srv := keysServer(t, keys)
	v := NewJWTValidator(JWKSConfig{JWKSURL: srv.URL, Issuer: "iss", Audience: "aud"})
	for _, kid := range []string{"k1024", "k2047"} {
		_, err := v.Validate(sign(t, keys[kid], kid))
		if !errors.Is(err, ErrUnknownKid) {
			t.Errorf("%s: want ErrUnknownKid, got %v", kid, err)
		}
	}
	for _, kid := range []string{"k2048", "k3072"} {
		if _, err := v.Validate(sign(t, keys[kid], kid)); err != nil {
			t.Errorf("%s: %v", kid, err)
		}
	}
	out := logs.String()
	for _, want := range []string{"kid=k1024 bits=1024", "kid=k2047 bits=2047", "under 2048 bits is not used"} {
		if !strings.Contains(out, want) {
			t.Errorf("log does not say %q:\n%s", want, out)
		}
	}
	if strings.Contains(out, "kid=k2048") || strings.Contains(out, "kid=k3072") {
		t.Errorf("a key of 2048 bits or more was logged:\n%s", out)
	}
}
