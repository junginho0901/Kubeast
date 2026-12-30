package main

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/junginho0901/kubeast/services/auth-service-go/internal/config"
	"github.com/junginho0901/kubeast/services/auth-service-go/internal/handler"
	"github.com/junginho0901/kubeast/services/auth-service-go/internal/model"
	"github.com/junginho0901/kubeast/services/auth-service-go/internal/security"
	"github.com/junginho0901/kubeast/services/pkg/auth"
)

const (
	rightPassword = `{"password":"` + testPassword + `"}`
	countsAccount = "f.first_at <= NOW()"
)

// reasonOf is the reason an answer gives.
func reasonOf(w *httptest.ResponseRecorder) string {
	var body struct {
		Reason string `json:"reason"`
	}
	_ = json.Unmarshal(w.Body.Bytes(), &body)
	return body.Reason
}

func confirmAPI(t *testing.T, extra ...pgRule) *authAPI {
	t.Helper()
	return newAuthAPIWith(t, pendingRequest{owner: "requester"}, func(c *config.Config) {
		c.SessionAbsoluteHours, c.RecentSignInMinutes = 8, 15
	}, extra...)
}

// A confirmation changes proved_at and nothing else of the session, however often it is made.
func TestAConfirmationRenewsOnlyProvedAt(t *testing.T) {
	api := confirmAPI(t)
	token := provedToken(t, api, time.Hour)
	began := claimsOf(t, token)["auth_time"]
	for range 2 {
		w := api.call(token, http.MethodPost, "/confirm", rightPassword)
		claims := cookieClaims(t, w)
		if w.Code != http.StatusOK || !nowClaim(claims, auth.ProvedAtClaim) || claims["auth_time"] != began || claims["tv"] != float64(0) {
			t.Fatalf("%d %s %v", w.Code, w.Body.String(), claims)
		}
		for _, c := range w.Result().Cookies() {
			if c.Name == "kubeast.token" {
				token = c.Value
			}
		}
	}
	if rows := api.store.successes("user.session.confirm"); len(rows) != 2 {
		t.Errorf("rows %+v", rows)
	}
	if w := api.call(token, http.MethodPost, "/api-keys", aKey); w.Code != http.StatusCreated {
		t.Errorf("a key after confirming: %d %s", w.Code, w.Body.String())
	}
}

func TestAWrongPasswordConfirmsNothing(t *testing.T) {
	api := confirmAPI(t)
	w := api.call(provedToken(t, api, time.Hour), http.MethodPost, "/confirm", `{"password":"wrong"}`)
	if w.Code != http.StatusForbidden || setsASession(w) || !api.db.ran(countsAccount) {
		t.Fatalf("%d %s", w.Code, w.Body.String())
	}
}

// What is refused is refused before the password is counted or compared.
func TestARefusedConfirmationCountsNothing(t *testing.T) {
	for name, c := range map[string]struct {
		ago     time.Duration // since the sign-in
		version int           // the account's token_version
	}{"past the absolute lifetime": {9 * time.Hour, 0}, "an account changed meanwhile": {time.Minute, 1}} {
		api := confirmAPI(t, ownerAt(t, c.version), sessionState(0))
		w := api.call(signedIn(t, api, "owner", globalAdmin, 0, c.ago), http.MethodPost, "/confirm", rightPassword)
		// another tab may hold the cookie of a newer token, so a changed account's answer sets none
		if w.Code != http.StatusUnauthorized || setsASession(w) || api.db.ran(countsAccount) || (c.version != 0 && len(w.Header().Values("Set-Cookie")) != 0) {
			t.Errorf("%s: %d %s", name, w.Code, w.Body.String())
		}
	}
}

func TestTheBuiltinAdminTurnedOffConfirmsNothing(t *testing.T) {
	api := newAuthAPIWith(t, pendingRequest{owner: "requester"}, func(c *config.Config) {
		c.DefaultAdminEnabled, c.DefaultAdminEmail = "false", "owner@example.com"
	})
	w := api.call(provedToken(t, api, time.Hour), http.MethodPost, "/confirm", rightPassword)
	if w.Code != http.StatusUnauthorized || setsASession(w) || api.db.ran(countsAccount) {
		t.Fatalf("%d %s", w.Code, w.Body.String())
	}
}

// The token is made of the one read of the account: a reset made while the password is compared ends it.
func TestAConfirmationReadsTheAccountOnce(t *testing.T) {
	api := confirmAPI(t)
	if w := api.call(provedToken(t, api, time.Hour), http.MethodPost, "/confirm", rightPassword); w.Code != http.StatusOK {
		t.Fatalf("%d %s", w.Code, w.Body.String())
	}
	if n := api.db.times("FROM auth_users u JOIN roles r ON r.id = u.role_id"); n != 1 {
		t.Errorf("the account was read %d times", n)
	}
}

// An account that cannot prove itself by password is told so, and nothing is counted against it.
func TestAnAccountThatCannotConfirmByPasswordIsNotCounted(t *testing.T) {
	hash, err := security.HashPassword(testPassword, 1000)
	if err != nil {
		t.Fatal(err)
	}
	for name, passwordHash := range map[string]string{"a temporary password": hash, "no password": ""} {
		rule := ownerAt(t, 0)
		rule.rows[0][6] = passwordHash
		if passwordHash != "" {
			rule.temp = []any{pgNow(), model.PasswordMark(passwordHash)}
		}
		api := confirmAPI(t, rule)
		w := api.call(provedToken(t, api, -1), http.MethodPost, "/confirm", rightPassword)
		if w.Code != http.StatusForbidden || reasonOf(w) != "password_confirm_unavailable" || api.db.ran(countsAccount) || setsASession(w) {
			t.Errorf("%s: %d %s", name, w.Code, w.Body.String())
		}
	}
}

func TestOnlyASessionConfirms(t *testing.T) {
	api := confirmAPI(t)
	w := api.call(api.keyToken(), http.MethodPost, "/confirm", rightPassword)
	rows := api.store.failures("user.session.confirm")
	if w.Code != http.StatusForbidden || setsASession(w) || api.db.ran(countsAccount) || reasonOf(w) == "sign_in_again" {
		t.Fatalf("%d %s", w.Code, w.Body.String())
	}
	if len(rows) != 1 || !strings.Contains(string(rows[0].After), "key-1") {
		t.Errorf("the failure row names the key: %+v", rows)
	}
}

func TestAPendingAccountCannotConfirm(t *testing.T) {
	api := confirmAPI(t)
	token, err := api.mgr.CreateToken("owner", "owner@example.com", "Pending", nil, nil, nil, 0)
	if err != nil {
		t.Fatal(err)
	}
	if w := api.call(token, http.MethodPost, "/confirm", rightPassword); w.Code != http.StatusForbidden || api.db.ran(countsAccount) {
		t.Fatalf("%d %s", w.Code, w.Body.String())
	}
}

// noAuditLog is an audit store that cannot be written.
type noAuditLog struct{ *recordedAudit }

func (noAuditLog) Ready(context.Context) error { return errors.New("the audit log takes no rows") }

// Without an audit log nothing is confirmed, as nothing that would follow could be done.
func TestAConfirmationWithoutAnAuditLogIsRefused(t *testing.T) {
	reached := false
	gate := handler.AdminWritesGate(noAuditLog{&recordedAudit{}})(http.HandlerFunc(func(http.ResponseWriter, *http.Request) { reached = true }))
	w := httptest.NewRecorder()
	gate.ServeHTTP(w, httptest.NewRequest(http.MethodPost, "/api/v1/auth/confirm", strings.NewReader(rightPassword)))
	if w.Code != http.StatusServiceUnavailable || reached {
		t.Fatalf("%d %v", w.Code, reached)
	}
}
