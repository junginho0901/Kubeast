package main

import (
	"encoding/json"
	"fmt"
	"net/http"
	"slices"
	"testing"
	"time"

	"github.com/jackc/pgx/v5/pgtype"

	"github.com/junginho0901/kubeast/services/auth-service-go/internal/config"
	"github.com/junginho0901/kubeast/services/auth-service-go/internal/security"
)

const rightCurrentPassword = `{"current_password":"` + testPassword + `","new_password":"Another-long-phrase-77"}`

const countsAConfirmation = "INSERT INTO password_confirm_failures"

// signInCounted answers the sign-in's count with tries; no tries: it has none left.
func signInCounted(tries ...int) pgRule {
	rule := pgRule{match: "last_at = NOW() WHERE f.failures <", oids: []uint32{uint32(pgtype.Int4OID)}}
	for _, n := range tries {
		rule.rows = append(rule.rows, []any{n})
	}
	return rule
}

// accountCounted answers the account's count with tries in a window that began at first; no tries: it is closed.
func accountCounted(first time.Time, tries ...int) pgRule {
	rule := pgRule{match: "f.first_at <= NOW()", oids: []uint32{uint32(pgtype.Int4OID), uint32(pgtype.TimestamptzOID)}}
	for _, n := range tries {
		rule.rows = append(rule.rows, []any{n, first.UTC().Format(pgTimestamp)})
	}
	return rule
}

func refusal(t *testing.T, code int, body []byte) map[string]any {
	t.Helper()
	var got map[string]any
	if code != http.StatusForbidden {
		t.Fatalf("%d %s, want 403", code, body)
	}
	if err := json.Unmarshal(body, &got); err != nil {
		t.Fatalf("%s: %v", body, err)
	}
	return got
}

func TestTheFifthWrongCurrentPasswordEndsTheSignIn(t *testing.T) {
	// the fake's configuration names no cookie
	api := newAuthAPIWith(t, pendingRequest{owner: "requester"}, func(c *config.Config) { c.AuthCookieName = "kubeast.token" }, signInCounted(5))
	w := api.call(api.sessionToken(), http.MethodPost, "/change-password", wrongCurrentPassword)
	if got := refusal(t, w.Code, w.Body.Bytes()); got["reason"] != "sign_in_ended" {
		t.Errorf("answer %v, want sign_in_ended", got)
	}
	if !api.db.ran("INSERT INTO ended_sign_ins") {
		t.Error("the sign-in was not ended")
	}
	// the session cookie is cleared under both of its names
	var cleared []string
	for _, c := range w.Result().Cookies() {
		if c.Value == "" && c.MaxAge < 0 {
			cleared = append(cleared, c.Name)
		}
	}
	if len(w.Result().Cookies()) != 2 || !slices.Equal(cleared, []string{"__Host-kubeast.token", "kubeast.token"}) {
		t.Errorf("cookies %v, want the session cookie cleared under both names", w.Result().Cookies())
	}
	if rows := api.store.successes("user.session.end"); len(rows) != 1 {
		t.Errorf("user.session.end rows %+v, want one", rows)
	}
	if rows := api.store.failures("user.password.change"); len(rows) != 1 || rows[0].Error != "password_mismatch" {
		t.Errorf("rows %+v", rows)
	}
}

func TestASignInWithNoTryLeftComparesNothing(t *testing.T) {
	api := newAuthAPI(t, pendingRequest{owner: "requester"}, signInCounted())
	w := api.call(api.sessionToken(), http.MethodPost, "/change-password", rightCurrentPassword)
	if got := refusal(t, w.Code, w.Body.Bytes()); got["reason"] != "sign_in_ended" {
		t.Errorf("answer %v, want sign_in_ended", got)
	}
	if api.db.ran("SET password_hash") || api.db.ran("f.first_at <= NOW()") {
		t.Error("the password changed, or the account was counted, for a sign-in with no try left")
	}
	if !api.db.ran("INSERT INTO ended_sign_ins") {
		t.Error("the sign-in was not ended")
	}
}

func TestAClosedAccountComparesNothingAndSaysWhenItOpens(t *testing.T) {
	first := time.Now().Add(-time.Hour).Truncate(time.Second)
	closed := pgRule{match: "SELECT first_at FROM password_confirm_failures", oids: []uint32{uint32(pgtype.TimestamptzOID)},
		rows: [][]any{{first.UTC().Format(pgTimestamp)}}}
	for _, c := range []struct {
		name     string
		settings func(*config.Config)
		reopens  bool
	}{
		{"the form open", nil, true},
		{"the form off", func(c *config.Config) { c.PasswordLogin = "off" }, false},
	} {
		t.Run(c.name, func(t *testing.T) {
			api := newAuthAPIWith(t, pendingRequest{owner: "requester"}, c.settings, accountCounted(first), closed)
			w := api.call(api.sessionToken(), http.MethodPost, "/change-password", rightCurrentPassword)
			got := refusal(t, w.Code, w.Body.Bytes())
			want := first.Add(24 * time.Hour).UTC().Format(time.RFC3339)
			if got["reason"] != "password_confirm_closed" || got["retry_at"] != want || got["reopens_by_sign_in"] != c.reopens {
				t.Errorf("answer %v, want closed until %s, reopens_by_sign_in %v", got, want, c.reopens)
			}
			if api.db.ran("SET password_hash") || api.db.ran("INSERT INTO ended_sign_ins") {
				t.Error("a closed account changed its password or lost its sign-in")
			}
			if !api.db.ran("rollback") {
				t.Error("the sign-in's count was not rolled back")
			}
			if rows := api.store.failures("user.password.change"); len(rows) != 1 || rows[0].Error != "password_confirm_closed" {
				t.Errorf("rows %+v", rows)
			}
		})
	}
}

func TestTheTwentiethWrongPasswordOfAnAccountSaysSo(t *testing.T) {
	api := newAuthAPI(t, pendingRequest{owner: "requester"}, accountCounted(time.Now(), 20))
	w := api.call(api.sessionToken(), http.MethodPost, "/change-password", wrongCurrentPassword)
	if got := refusal(t, w.Code, w.Body.Bytes()); got["reason"] != "password_mismatch" {
		t.Errorf("answer %v", got)
	}
	if rows := api.store.failures("user.password.confirm_closed"); len(rows) != 1 {
		t.Errorf("user.password.confirm_closed rows %+v, want one", rows)
	}
}

func TestACountThatCannotBeStoredComparesNothing(t *testing.T) {
	api := newAuthAPI(t, pendingRequest{owner: "requester"})
	api.db.failOn(countsAConfirmation)
	w := api.call(api.sessionToken(), http.MethodPost, "/change-password", rightCurrentPassword)
	if w.Code != http.StatusServiceUnavailable || api.db.ran("SET password_hash") {
		t.Fatalf("%d %s, password written %v; want 503 and none", w.Code, w.Body.String(), api.db.ran("SET password_hash"))
	}
}

func TestTheRightCurrentPasswordForgetsTheCounts(t *testing.T) {
	api := newAuthAPI(t, pendingRequest{owner: "requester"})
	token := api.sessionToken()
	claims, err := api.mgr.ClaimsIgnoringExpiry(token)
	if err != nil {
		t.Fatal(err)
	}
	if w := api.call(token, http.MethodPost, "/change-password", rightCurrentPassword); w.Code != http.StatusOK {
		t.Fatalf("%d %s", w.Code, w.Body.String())
	}
	signIn := fmt.Sprintf("DELETE FROM password_confirm_failures WHERE user_id =  'owner'  AND auth_time =  '%d'", security.SignInTime(claims))
	if !api.db.ran(signIn) {
		t.Errorf("%q never ran", signIn)
	}
	// the sign-in's row, the account's, and the account's again in the statement that writes the password
	if n := api.db.count("DELETE FROM password_confirm_failures"); n != 3 {
		t.Errorf("%d statements deleted counts, want 3", n)
	}
}

func TestAnEndThatCannotBeStoredSaysSoAndStillSignsTheBrowserOut(t *testing.T) {
	api := newAuthAPI(t, pendingRequest{owner: "requester"}, signInCounted(5))
	api.db.failOn("INSERT INTO ended_sign_ins")
	w := api.call(api.sessionToken(), http.MethodPost, "/change-password", wrongCurrentPassword)
	if got := refusal(t, w.Code, w.Body.Bytes()); got["reason"] != "sign_in_ended" {
		t.Errorf("answer %v", got)
	}
	if rows := api.store.failures("user.session.end"); len(rows) != 1 || rows[0].Error != "sign_in_end_not_stored" {
		t.Errorf("user.session.end rows %+v, want one failure", rows)
	}
}

// A password sign-in clears the account's count; a wrong one at the form touches neither count.
func TestThePasswordSignInAndTheAccountsCount(t *testing.T) {
	const cleared = "DELETE FROM password_confirm_failures"
	right := newAuthAPI(t, pendingRequest{owner: "requester"}, signInAccount(t, "pw@example.com", "password"))
	signInWith(right, "pw@example.com", testPassword)
	if !right.db.ran(cleared) {
		t.Error("a sign-in did not clear the account's count")
	}
	wrong := newAuthAPI(t, pendingRequest{owner: "requester"}, signInAccount(t, "pw@example.com", "password"))
	signInWith(wrong, "pw@example.com", "not-the-password-1")
	if wrong.db.ran("password_confirm_failures") {
		t.Error("a wrong password at the form reached the confirmation counts")
	}
}

func TestTheLoginLockIsCountedInOneStatement(t *testing.T) {
	until := time.Now().Add(15 * time.Minute).UTC().Format(pgTimestamp)
	counted := pgRule{match: "RETURNING failed_logins, locked_until", oids: []uint32{uint32(pgtype.Int4OID), uint32(pgtype.TimestamptzOID)},
		rows: [][]any{{5, until}}}
	api := newAuthAPIWith(t, pendingRequest{owner: "requester"},
		func(c *config.Config) { c.LoginMaxFailures, c.LoginLockoutMinutes = 5, 15 },
		signInAccount(t, "pw@example.com", "password"), counted)
	if w := signInWith(api, "pw@example.com", "not-the-password-1"); w.Code != http.StatusUnauthorized {
		t.Fatalf("%d %s", w.Code, w.Body.String())
	}
	if rows := api.store.failures("user.login.locked"); len(rows) != 1 {
		t.Errorf("lock rows %+v, want one", rows)
	}
}
