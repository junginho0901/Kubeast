package security

import (
	"bytes"
	"encoding/base64"
	"encoding/json"
	"io"
	"log/slog"
	"math/big"
	"net/http"
	"strings"
)

// DropSmallRSAKeys wraps next so that a JWK Set it reads (a JSON object whose "keys" member is an array, RFC 7517 §5)
// comes back without its RSA keys under minRSAKeyBits, each one left out logged with its kid and size; every other
// answer passes as it came. The OIDC login reads its provider's keys through it, so an ID token signed with such a key
// is refused as one signed with a key the provider does not publish.
func DropSmallRSAKeys(next http.RoundTripper) http.RoundTripper {
	if next == nil {
		next = http.DefaultTransport
	}
	return smallRSAKeyFilter{next: next}
}

type smallRSAKeyFilter struct{ next http.RoundTripper }

func (f smallRSAKeyFilter) RoundTrip(req *http.Request) (*http.Response, error) {
	resp, err := f.next.RoundTrip(req)
	if err != nil || resp.StatusCode != http.StatusOK {
		return resp, err
	}
	body, err := io.ReadAll(resp.Body)
	_ = resp.Body.Close()
	if err != nil {
		return nil, err
	}
	if kept, dropped := withoutSmallRSAKeys(body, req.URL.Redacted()); dropped {
		body = kept
		resp.Header.Del("Content-Length")
	}
	resp.Body = io.NopCloser(bytes.NewReader(body))
	resp.ContentLength = int64(len(body))
	return resp, nil
}

// withoutSmallRSAKeys returns body without the RSA keys under minRSAKeyBits, and whether it left one out.
func withoutSmallRSAKeys(body []byte, from string) ([]byte, bool) {
	var set map[string]json.RawMessage
	if json.Unmarshal(body, &set) != nil {
		return nil, false
	}
	var keys []json.RawMessage
	if raw, ok := set["keys"]; !ok || json.Unmarshal(raw, &keys) != nil {
		return nil, false
	}
	kept := make([]json.RawMessage, 0, len(keys))
	for _, k := range keys {
		var jwk struct {
			Kty string `json:"kty"`
			Kid string `json:"kid"`
			N   string `json:"n"`
		}
		if json.Unmarshal(k, &jwk) == nil && jwk.Kty == "RSA" {
			if n, err := base64.RawURLEncoding.DecodeString(strings.TrimRight(jwk.N, "=")); err == nil {
				if bits := new(big.Int).SetBytes(n).BitLen(); bits < minRSAKeyBits {
					slog.Warn("OIDC: an RSA key of the provider under 2048 bits is not used; ID tokens it signed are refused",
						"jwks_url", from, "kid", jwk.Kid, "bits", bits)
					continue
				}
			}
		}
		kept = append(kept, k)
	}
	if len(kept) == len(keys) {
		return nil, false
	}
	set["keys"], _ = json.Marshal(kept)
	out, err := json.Marshal(set)
	if err != nil {
		return []byte(`{"keys":[]}`), true
	}
	return out, true
}
