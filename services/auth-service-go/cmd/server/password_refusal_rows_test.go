package main

import (
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/junginho0901/kubeast/services/auth-service-go/internal/security"
	"github.com/junginho0901/kubeast/services/pkg/audit"
)

// ownPasswordWay is sign-up or one's own change: where a person picks a password with no admin in between.
type ownPasswordWay struct {
	name, action, stored, email string
	newAPI                      func(t *testing.T) *authAPI
	set                         func(t *testing.T, api *authAPI, password string) *httptest.ResponseRecorder
	// actorID, actorEmail and targetID: who the failure row names besides the address.
	actorID, actorEmail, targetID string
}

func ownPasswordWays() []ownPasswordWay {
	const signUpEmail = "tulip.moss.lamp@example.com"
	return []ownPasswordWay{
		{
			name: "self sign-up", action: "user.register", stored: insertAccount, email: signUpEmail,
			newAPI: newAccountAPI,
			set: func(t *testing.T, api *authAPI, password string) *httptest.ResponseRecorder {
				body := map[string]any{"name": "Someone", "email": signUpEmail, "password": password}
				return api.raw("", http.MethodPost, "/api/v1/auth/register", jsonBody(t, body))
			},
		},
		{
			name: "one's own change", action: "user.password.change", stored: "SET password_hash", email: "owner@example.com",
			newAPI: func(t *testing.T) *authAPI { return newAuthAPI(t, pendingRequest{owner: "requester"}) },
			set: func(t *testing.T, api *authAPI, password string) *httptest.ResponseRecorder {
				body := map[string]string{"current_password": testPassword, "new_password": password}
				return api.call(api.sessionToken(), http.MethodPost, "/change-password", jsonBody(t, body))
			},
			actorID: "owner", actorEmail: "owner@example.com", targetID: "owner",
		},
	}
}

// One password for each rule: too short, too long, a common value, a common word inside, the account's address.
func ruleBreakingPasswords(email string) []string {
	return []string{"Tulip-moss1", strings.Repeat("Tulip-moss-", 12), "Administrator", "my-Password-lamp-9", strings.ToUpper(email[:1]) + email[1:]}
}

func refusalDetail(t *testing.T, w *httptest.ResponseRecorder) string {
	t.Helper()
	var body struct {
		Detail string `json:"detail"`
	}
	if w.Code != http.StatusBadRequest || json.Unmarshal(w.Body.Bytes(), &body) != nil {
		t.Fatalf("%d %s, want a 400 with its detail", w.Code, w.Body.String())
	}
	return body.Detail
}

// A password the rules refuse at sign-up or on one's own change leaves one failure row that says why with a code,
// names who and which account as the other refusals there do, and holds neither the password nor the rule's words;
// the answer stays the rule's words.
func TestARefusedOwnPasswordLeavesOneFailureRowWithoutThePassword(t *testing.T) {
	for _, way := range ownPasswordWays() {
		for _, password := range ruleBreakingPasswords(way.email) {
			rule := security.ValidatePassword(password, way.email, 12)
			if rule == nil {
				t.Fatalf("%q passes the rules; the case needs one they refuse", password)
			}
			t.Run(way.name+"/"+rule.Error(), func(t *testing.T) {
				api := way.newAPI(t)
				w := way.set(t, api, password)
				if got := refusalDetail(t, w); got != rule.Error() {
					t.Errorf("refused as %q, want the rule's %q", got, rule.Error())
				}
				if api.db.ran(way.stored) {
					t.Error("the password was stored")
				}
				if rows := api.store.successes(way.action); len(rows) != 0 {
					t.Errorf("success rows of %s = %+v, want none", way.action, rows)
				}
				rows := api.store.failures(way.action)
				if len(rows) != 1 {
					t.Fatalf("failure rows of %s = %+v, want one", way.action, rows)
				}
				rec := rows[0]
				want := audit.Record{
					Service: audit.ServiceAuth, Action: way.action, Result: audit.ResultFailure, Error: "password_rule",
					ActorUserID: way.actorID, ActorEmail: way.actorEmail, TargetID: way.targetID, TargetType: "user", TargetEmail: way.email,
				}
				got := rec
				got.RequestIP, got.UserAgent, got.RequestID, got.Path = "", "", "", ""
				if got.Before != nil || got.After != nil {
					t.Errorf("before %s after %s, want neither", got.Before, got.After)
				}
				got.Before, got.After = nil, nil
				if !recordsEqual(got, want) {
					t.Errorf("row %+v, want %+v", got, want)
				}
				whole, err := json.Marshal(rec)
				if err != nil {
					t.Fatal(err)
				}
				kept := []string{strings.ToLower(rule.Error())}
				if !strings.EqualFold(password, way.email) { // a password that is the address: the row names the account
					kept = append(kept, strings.ToLower(password))
				}
				for _, kept := range kept {
					if strings.Contains(strings.ToLower(string(whole)), jsonText(kept)) {
						t.Errorf("the row holds %q: %s", kept, whole)
					}
				}
			})
		}
	}
}

// jsonText is s as it reads inside a JSON string, so a search of a row's JSON finds words holding quotes.
func jsonText(s string) string {
	b, _ := json.Marshal(s)
	return string(b[1 : len(b)-1])
}

func recordsEqual(a, b audit.Record) bool {
	ja, _ := json.Marshal(a)
	jb, _ := json.Marshal(b)
	return string(ja) == string(jb)
}

// The row is best-effort here: sign-up and one's own change go on while the audit store takes no rows, so a store
// that refuses the row leaves the answer the rule gave.
func TestARefusedOwnPasswordIsAnsweredTheSameWhenTheRowCannotBeWritten(t *testing.T) {
	for _, way := range ownPasswordWays() {
		password := ruleBreakingPasswords(way.email)[2]
		rule := security.ValidatePassword(password, way.email, 12)
		t.Run(way.name, func(t *testing.T) {
			api := way.newAPI(t)
			api.store.refuse = errors.New("the audit table takes no rows")
			w := way.set(t, api, password)
			if got := refusalDetail(t, w); rule == nil || got != rule.Error() {
				t.Errorf("refused as %q, want the rule's %v", got, rule)
			}
			if api.db.ran(way.stored) {
				t.Error("the password was stored")
			}
		})
	}
}

// A password the rules take leaves no failure row on these ways: the code is for refusals only.
func TestAnOwnPasswordTheRulesTakeLeavesNoRuleRow(t *testing.T) {
	for _, way := range ownPasswordWays() {
		t.Run(way.name, func(t *testing.T) {
			api := way.newAPI(t)
			w := way.set(t, api, "tulip-moss-lamp-9")
			if w.Code != http.StatusOK {
				t.Fatalf("%d %s, want the password taken", w.Code, w.Body.String())
			}
			if rows := api.store.failures(way.action); len(rows) != 0 {
				t.Errorf("failure rows of %s = %+v, want none", way.action, rows)
			}
		})
	}
}

// One's own change asks for the current password before it reads the new one: a wrong current password with a new
// one the rules refuse is the wrong current password's 403 and its one row, and says nothing of the rules.
func TestAWrongCurrentPasswordIsAnsweredBeforeTheNewPasswordsRules(t *testing.T) {
	const email = "owner@example.com"
	for _, password := range append(ruleBreakingPasswords(email), "tulip-moss-lamp-9") {
		t.Run(password, func(t *testing.T) {
			api := newAuthAPI(t, pendingRequest{owner: "requester"})
			body := map[string]string{"current_password": "Not-the-password-77", "new_password": password}
			w := api.call(api.sessionToken(), http.MethodPost, "/change-password", jsonBody(t, body))
			var answer struct {
				Detail string `json:"detail"`
				Reason string `json:"reason"`
			}
			if w.Code != http.StatusForbidden || json.Unmarshal(w.Body.Bytes(), &answer) != nil ||
				answer.Detail != "Invalid current password" || answer.Reason != "password_mismatch" {
				t.Errorf("%d %s, want the wrong current password's 403", w.Code, w.Body.String())
			}
			if api.db.ran("SET password_hash") {
				t.Error("the password was stored")
			}
			rows := api.store.failures("user.password.change")
			if len(rows) != 1 || rows[0].Error != "password_mismatch" {
				t.Errorf("failure rows %+v, want the one of the wrong current password", rows)
			}
		})
	}
}

// An account that signs in through single sign-on is refused before either password is read: whatever the two are, the
// answer names single sign-on and the one row is that refusal's.
func TestASingleSignOnAccountsChangeIsRefusedBeforeEitherPasswordIsRead(t *testing.T) {
	for _, current := range []string{testPassword, "Not-the-password-77"} {
		for _, password := range append(ruleBreakingPasswords("actor@example.com"), "tulip-moss-lamp-9") {
			t.Run(current+"/"+password, func(t *testing.T) {
				api := newAuthAPI(t, pendingRequest{owner: "requester"}, ownAccountHolding(t, "oidc")...)
				body := map[string]string{"current_password": current, "new_password": password}
				w := api.call(api.actor(nil, nil), http.MethodPost, "/change-password", jsonBody(t, body))
				if got := refusalDetail(t, w); !strings.Contains(got, "single sign-on") {
					t.Errorf("refused as %q, want it to name single sign-on", got)
				}
				if api.db.ran("SET password_hash") {
					t.Error("the password was stored")
				}
				rows := api.store.failures("user.password.change")
				if len(rows) != 1 || rows[0].Error != "single_sign_on_account" {
					t.Errorf("failure rows %+v, want the one that names single sign-on", rows)
				}
			})
		}
	}
}
