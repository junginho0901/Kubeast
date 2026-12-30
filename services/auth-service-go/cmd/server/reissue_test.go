package main

import (
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"github.com/junginho0901/kubeast/services/auth-service-go/internal/config"
	"github.com/junginho0901/kubeast/services/auth-service-go/internal/security"
	"github.com/junginho0901/kubeast/services/pkg/auth"
)

const changesPassword = `{"current_password":"` + testPassword + `","new_password":"Another-long-phrase-77"}`

// ownerAt is the account "owner" by id, holding testPassword, at token_version version.
func ownerAt(t *testing.T, version int) pgRule {
	t.Helper()
	hash, err := security.HashPassword(testPassword, 1000)
	if err != nil {
		t.Fatal(err)
	}
	return pgRule{match: "FROM auth_users u JOIN roles r ON r.id = u.role_id",
		oids: []uint32{textOID, textOID, textOID, textOID, integerOID, textOID, textOID, integerOID, textOID, stampOID, stampOID, stampOID, stampOID, stampOID, booleanOID, stampOID},
		rows: [][]any{{"owner", "Owner", "owner@example.com", nil, 1, "Member", hash, version, "password", pgNow(), pgNow(), nil, nil, nil, "f", nil}}}
}

// signedIn is a session of userID that began ago, at token_version version.
func signedIn(t *testing.T, api *authAPI, userID string, perms auth.PermissionMatrix, version int, ago time.Duration) string {
	t.Helper()
	tok, err := api.mgr.CreateTokenAt(userID, userID+"@example.com", "Member", perms, nil, nil, version, time.Now().Add(-ago))
	if err != nil {
		t.Fatal(err)
	}
	return tok
}

// remade are the places a session's token is made again.
var remade = []struct{ name, user, path, body string }{
	{"a refresh", "owner", "/refresh", ""},
	{"a password change", "owner", "/change-password", changesPassword},
	{"one's own reset", "actor", "/admin/users/actor/reset-password", ""},
}

func remadeAPI(t *testing.T, user string, version int, extra ...pgRule) *authAPI {
	t.Helper()
	rules := []pgRule{ownerAt(t, version), sessionState(0)}
	if user == "actor" {
		account := accountRules("actor", roleMember, "Member")
		account[0].rows[0][7] = version
		rules = append(append(account, accountFixture()...), sessionState(0))
	}
	return newAuthAPIWith(t, pendingRequest{owner: "requester"},
		func(c *config.Config) { c.SessionAbsoluteHours = 8 }, append(extra, rules...)...)
}

func wroteNothing(t *testing.T, api *authAPI, w *httptest.ResponseRecorder) {
	t.Helper()
	if api.db.ran("SET password_hash") || api.db.ran("f.first_at <= NOW()") {
		t.Errorf("%d %s: a password was written or counted", w.Code, w.Body.String())
	}
}

// The middleware does not look at the absolute lifetime, so each place does, before a password is counted or made.
func TestASessionPastItsLifetimeGetsNoNewToken(t *testing.T) {
	for _, c := range remade {
		t.Run(c.name, func(t *testing.T) {
			api := remadeAPI(t, c.user, 0)
			w := api.call(signedIn(t, api, c.user, globalAdmin, 0, 9*time.Hour), http.MethodPost, c.path, c.body)
			if w.Code != http.StatusUnauthorized || setsASession(w) {
				t.Fatalf("%d %s", w.Code, w.Body.String())
			}
			wroteNothing(t, api, w)
		})
	}
}

// An account whose token_version moved after the middleware looked gets the middleware's answer, and no cookie is
// removed: another tab may hold the newer one.
func TestAnAccountChangedAfterTheMiddlewareGetsNoNewTokenAndKeepsItsCookie(t *testing.T) {
	for _, c := range remade {
		t.Run(c.name, func(t *testing.T) {
			api := remadeAPI(t, c.user, 1)
			w := api.call(signedIn(t, api, c.user, globalAdmin, 0, time.Minute), http.MethodPost, c.path, c.body)
			if w.Code != http.StatusUnauthorized || len(w.Header().Values("Set-Cookie")) != 0 {
				t.Fatalf("%d %s %v", w.Code, w.Body.String(), w.Header().Values("Set-Cookie"))
			}
			wroteNothing(t, api, w)
		})
	}
}

// The middleware gives the handlers the token's token_version: one that is not 0 matches the account's.
func TestARefreshOfAnAccountAtAHigherTokenVersion(t *testing.T) {
	api := newAuthAPIWith(t, pendingRequest{owner: "requester"}, func(*config.Config) {}, sessionState(3), ownerAt(t, 3))
	if w := api.call(signedIn(t, api, "owner", globalAdmin, 3, time.Minute), http.MethodPost, "/refresh", ""); w.Code != http.StatusOK {
		t.Fatalf("%d %s", w.Code, w.Body.String())
	}
}
