package handler

import (
	"encoding/base64"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

// The cookie goes on to k8s-service as a Bearer token, so it is held to the same rules first: there the header takes it.
func TestForwardCallerCredentialReadsTheCookieByItsRules(t *testing.T) {
	marked := base64.RawURLEncoding.EncodeToString([]byte(`{"Kubeast-Token-Use":"host-cookie","alg":"RS256"}`)) + ".p.s"
	for cookie, want := range map[string]string{
		"__Host-kubeast.token=" + marked: "Bearer " + marked,
		"kubeast.token=" + marked:        "",
		"kubeast.token=before":           "Bearer before",
	} {
		r := httptest.NewRequest(http.MethodPost, "/", nil)
		r.Header.Set("Cookie", cookie)
		out := httptest.NewRequest(http.MethodGet, "/", nil)
		forwardCallerCredential(r, out, "kubeast.token")
		if got := out.Header.Get("Authorization"); got != want {
			name, _, _ := strings.Cut(cookie, "=")
			t.Errorf("cookie %s: forwarded %v, want %v", name, got != "", want != "")
		}
	}
}
