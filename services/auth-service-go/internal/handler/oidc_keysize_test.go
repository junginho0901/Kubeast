package handler

import (
	"context"
	"crypto/rand"
	"crypto/rsa"
	"encoding/base64"
	"encoding/json"
	"math/big"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"github.com/coreos/go-oidc/v3/oidc"
	"github.com/golang-jwt/jwt/v5"

	"github.com/junginho0901/kubeast/services/auth-service-go/internal/config"
)

// fakeIdP publishes discovery and a key set of the given keys by kid.
func fakeIdP(t *testing.T, keys map[string]*rsa.PrivateKey) *httptest.Server {
	t.Helper()
	var srv *httptest.Server
	srv = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/.well-known/openid-configuration":
			_ = json.NewEncoder(w).Encode(map[string]any{
				"issuer": srv.URL, "jwks_uri": srv.URL + "/keys",
				"authorization_endpoint": srv.URL + "/auth", "token_endpoint": srv.URL + "/token",
				"id_token_signing_alg_values_supported": []string{"RS256"},
			})
		case "/keys":
			var list []map[string]string
			for kid, k := range keys {
				list = append(list, map[string]string{
					"kty": "RSA", "kid": kid, "use": "sig", "alg": "RS256",
					"n": base64.RawURLEncoding.EncodeToString(k.N.Bytes()),
					"e": base64.RawURLEncoding.EncodeToString(big.NewInt(int64(k.E)).Bytes()),
				})
			}
			_ = json.NewEncoder(w).Encode(map[string]any{"keys": list})
		default:
			http.NotFound(w, r)
		}
	}))
	t.Cleanup(srv.Close)
	return srv
}

func idToken(t *testing.T, issuer, kid string, key *rsa.PrivateKey) string {
	t.Helper()
	tok := jwt.NewWithClaims(jwt.SigningMethodRS256, jwt.MapClaims{
		"iss": issuer, "aud": "kubeast", "sub": "u1", "email": "u1@example.com",
		"iat": time.Now().Unix(), "exp": time.Now().Add(time.Minute).Unix(),
	})
	tok.Header["kid"] = kid
	s, err := tok.SignedString(key)
	if err != nil {
		t.Fatal(err)
	}
	return s
}

func TestOIDCLoginRefusesAnIDTokenSignedWithAProviderKeyUnder2048Bits(t *testing.T) {
	keys := map[string]*rsa.PrivateKey{}
	for kid, bits := range map[string]int{"k1024": 1024, "k2048": 2048} {
		k, err := rsa.GenerateKey(rand.Reader, bits)
		if err != nil {
			t.Fatal(err)
		}
		keys[kid] = k
	}
	idp := fakeIdP(t, keys)
	ctx := context.Background()
	provider, _, err := newOIDCClient(config.OIDCConfig{IssuerURL: idp.URL, ClientID: "kubeast"}).get(ctx)
	if err != nil {
		t.Fatal(err)
	}
	// The callback's verifier (OIDCCallback).
	verifier := provider.Verifier(&oidc.Config{ClientID: "kubeast"})
	if _, err := verifier.Verify(ctx, idToken(t, idp.URL, "k1024", keys["k1024"])); err == nil {
		t.Error("an ID token signed with a 1024-bit key was taken")
	}
	got, err := verifier.Verify(ctx, idToken(t, idp.URL, "k2048", keys["k2048"]))
	if err != nil || got.Subject != "u1" {
		t.Errorf("an ID token signed with a 2048-bit key: %v", err)
	}
}
