package main

import (
	"encoding/base64"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/junginho0901/kubeast/services/auth-service-go/internal/config"
	"github.com/junginho0901/kubeast/services/pkg/auth"
)

// claimsOf are the claims of a token, not checked.
func claimsOf(t *testing.T, token string) map[string]any {
	t.Helper()
	parts := strings.Split(token, ".")
	if len(parts) != 3 {
		t.Fatalf("not a token: %d parts", len(parts))
	}
	raw, err := base64.RawURLEncoding.DecodeString(parts[1])
	if err != nil {
		t.Fatal(err)
	}
	claims := map[string]any{}
	if err := json.Unmarshal(raw, &claims); err != nil {
		t.Fatal(err)
	}
	return claims
}

// cookieClaims are the claims of the session cookie an answer sets.
func cookieClaims(t *testing.T, w *httptest.ResponseRecorder) map[string]any {
	t.Helper()
	for _, c := range w.Result().Cookies() {
		if c.Name == "kubeast.token" && c.Value != "" {
			return claimsOf(t, c.Value)
		}
	}
	t.Fatalf("no session cookie: %d %s", w.Code, w.Body.String())
	return nil
}

// nowClaim says whether claims holds name as a time of the last few seconds.
func nowClaim(claims map[string]any, name string) bool {
	at, ok := claims[name].(float64)
	return ok && time.Since(time.Unix(int64(at), 0)).Abs() < 30*time.Second
}

func TestAPasswordSignInIsProofOfNow(t *testing.T) {
	api := newAuthAPI(t, pendingRequest{owner: "requester"}, signInAccount(t, "owner@example.com", "password"))
	w := api.call("", http.MethodPost, "/login", `{"email":"owner@example.com","password":"`+testPassword+`"}`)
	if claims := cookieClaims(t, w); !nowClaim(claims, auth.ProvedAtClaim) || !nowClaim(claims, "auth_time") {
		t.Fatalf("%v", claims)
	}
}

// A refresh, a password change and a reset of one's own carry both times over; a token without proved_at gets none.
func TestATokenMadeAgainKeepsWhenItsPersonProvedWhoTheyAre(t *testing.T) {
	began := time.Now().Add(-2 * time.Hour)
	for _, c := range remade {
		for name, proved := range map[string]time.Time{"proved an hour ago": time.Now().Add(-time.Hour), "not known": {}} {
			t.Run(c.name+", "+name, func(t *testing.T) {
				api := remadeAPI(t, c.user, 0)
				token, err := api.mgr.CreateSessionToken(c.user, c.user+"@example.com", "Member", globalAdmin, nil, nil, 0, began, proved)
				if err != nil {
					t.Fatal(err)
				}
				claims := cookieClaims(t, api.call(token, http.MethodPost, c.path, c.body))
				if at, _ := claims["auth_time"].(float64); int64(at) != began.Unix() {
					t.Errorf("auth_time %v, want %d", claims["auth_time"], began.Unix())
				}
				at, written := claims[auth.ProvedAtClaim].(float64)
				if written != !proved.IsZero() || (written && int64(at) != proved.Unix()) {
					t.Errorf("proved_at %v, want %v", claims[auth.ProvedAtClaim], proved)
				}
			})
		}
	}
}

func TestATokenThatIsNoSignInHoldsNoProof(t *testing.T) {
	api := newAuthAPIWith(t, pendingRequest{owner: "requester"}, func(*config.Config) {})
	grant, err := api.mgr.CreateAPIKeyToken("owner", "owner@example.com", "Member", nil, nil, nil, 0, "oauth:grant-1")
	if err != nil {
		t.Fatal(err)
	}
	investigator, err := api.mgr.CreateInvestigatorToken("c", "", []string{readPerm}, time.Minute)
	if err != nil {
		t.Fatal(err)
	}
	for name, token := range map[string]string{"an API key": api.keyToken(), "an OAuth grant": grant, "the investigator": investigator} {
		if at, ok := claimsOf(t, token)[auth.ProvedAtClaim]; ok {
			t.Errorf("%s: proved_at %v", name, at)
		}
	}
}

// A provider's auth_time counts from the ID token's iat; a sign-in without one is proof of nothing.
func TestAProviderSignInProvesAsMuchAsItSays(t *testing.T) {
	for name, c := range map[string]struct {
		authTime any // nil = the claim is absent
		null     bool
		ago      time.Duration // how long before now proved_at must be; -1 = not written
	}{
		"ten minutes before the token": {authTime: time.Now().Add(-10 * time.Minute).Unix(), ago: 10 * time.Minute},
		"after the token":              {authTime: time.Now().Add(5 * time.Minute).Unix(), ago: 0},
		"no auth_time":                 {ago: -1},
		"a string":                     {authTime: "1700000000", ago: -1},
		"zero":                         {authTime: 0, ago: -1},
		"null":                         {null: true, ago: -1},
	} {
		t.Run(name, func(t *testing.T) {
			p := startLinkProvider(t, nil, storedLinkAccount("alice@example.com", "oidc", "Member"))
			claims := map[string]any{"email": "alice@example.com"}
			if c.authTime != nil || c.null {
				claims["auth_time"] = c.authTime
			}
			if _, session := p.signIn(claims); !session {
				t.Fatalf("no session: %s", p.answer.Header().Get("Location"))
			}
			got, written := cookieClaims(t, p.answer)[auth.ProvedAtClaim].(float64)
			if written != (c.ago >= 0) {
				t.Fatalf("proved_at written %v", written)
			}
			if written && (time.Since(time.Unix(int64(got), 0))-c.ago).Abs() > 30*time.Second {
				t.Errorf("proved_at is %v ago, want %v", time.Since(time.Unix(int64(got), 0)), c.ago)
			}
		})
	}
}
