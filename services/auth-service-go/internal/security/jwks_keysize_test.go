package security

import (
	"bytes"
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/rsa"
	"encoding/base64"
	"encoding/json"
	"io"
	"log/slog"
	"math/big"
	"net/http"
	"net/http/httptest"
	"sort"
	"strings"
	"testing"
)

func rsaJWK(t *testing.T, kid string, bits int) map[string]string {
	t.Helper()
	k, err := rsa.GenerateKey(rand.Reader, bits)
	if err != nil {
		t.Fatal(err)
	}
	return map[string]string{
		"kty": "RSA", "kid": kid, "use": "sig", "alg": "RS256",
		"n": base64.RawURLEncoding.EncodeToString(k.N.Bytes()),
		"e": base64.RawURLEncoding.EncodeToString(big.NewInt(int64(k.E)).Bytes()),
	}
}

func ecJWK(t *testing.T, kid string) map[string]string {
	t.Helper()
	k, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	pub, err := k.PublicKey.Bytes()
	if err != nil {
		t.Fatal(err)
	}
	return map[string]string{
		"kty": "EC", "kid": kid, "crv": "P-256", "alg": "ES256",
		"x": base64.RawURLEncoding.EncodeToString(pub[1:33]),
		"y": base64.RawURLEncoding.EncodeToString(pub[33:]),
	}
}

// through serves body with status and reads it back through DropSmallRSAKeys.
func through(t *testing.T, status int, body []byte) []byte {
	t.Helper()
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.WriteHeader(status)
		_, _ = w.Write(body)
	}))
	defer srv.Close()
	resp, err := (&http.Client{Transport: DropSmallRSAKeys(http.DefaultTransport)}).Get(srv.URL + "/keys")
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()
	out, err := io.ReadAll(resp.Body)
	if err != nil {
		t.Fatal(err)
	}
	if resp.ContentLength != int64(len(out)) {
		t.Errorf("ContentLength %d, body %d bytes", resp.ContentLength, len(out))
	}
	return out
}

func kidsOf(t *testing.T, body []byte) []string {
	t.Helper()
	var set struct {
		Keys []struct {
			Kid string `json:"kid"`
		} `json:"keys"`
	}
	if err := json.Unmarshal(body, &set); err != nil {
		t.Fatal(err)
	}
	var kids []string
	for _, k := range set.Keys {
		kids = append(kids, k.Kid)
	}
	sort.Strings(kids)
	return kids
}

func TestDropSmallRSAKeysLeavesOutRSAKeysUnder2048BitsAndLogsThem(t *testing.T) {
	var logs bytes.Buffer
	before := slog.Default()
	slog.SetDefault(slog.New(slog.NewTextHandler(&logs, nil)))
	t.Cleanup(func() { slog.SetDefault(before) })

	set, _ := json.Marshal(map[string]any{"keys": []map[string]string{
		rsaJWK(t, "k1024", 1024), rsaJWK(t, "k2047", 2047), rsaJWK(t, "k2048", 2048), rsaJWK(t, "k3072", 3072), ecJWK(t, "p256"),
	}})
	if got := strings.Join(kidsOf(t, through(t, http.StatusOK, set)), " "); got != "k2048 k3072 p256" {
		t.Fatalf("kept %q, want k2048 k3072 p256", got)
	}
	out := logs.String()
	for _, want := range []string{"kid=k1024 bits=1024", "kid=k2047 bits=2047", "under 2048 bits is not used", "/keys"} {
		if !strings.Contains(out, want) {
			t.Errorf("log does not say %q:\n%s", want, out)
		}
	}
	if strings.Contains(out, "kid=k2048") || strings.Contains(out, "kid=k3072") || strings.Contains(out, "kid=p256") {
		t.Errorf("a key that is kept was logged:\n%s", out)
	}
}

func TestDropSmallRSAKeysPassesOtherAnswersAsTheyCame(t *testing.T) {
	fine, _ := json.Marshal(map[string]any{"keys": []map[string]string{rsaJWK(t, "k2048", 2048)}, "other": 1})
	small, _ := json.Marshal(map[string]any{"keys": []map[string]string{rsaJWK(t, "k1024", 1024)}})
	for name, c := range map[string]struct {
		status int
		body   []byte
	}{
		"a key set with nothing to leave out": {http.StatusOK, fine},
		"a discovery document":                {http.StatusOK, []byte(`{"issuer":"https://idp.example","jwks_uri":"https://idp.example/keys"}`)},
		"not JSON":                            {http.StatusOK, []byte("not json")},
		"keys that are not a list":            {http.StatusOK, []byte(`{"keys":"x"}`)},
		"an error answer":                     {http.StatusInternalServerError, small},
	} {
		if got := through(t, c.status, c.body); !bytes.Equal(got, c.body) {
			t.Errorf("%s: changed to %s", name, got)
		}
	}
}
