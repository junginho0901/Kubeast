package main

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/junginho0901/kubeast/services/auth-service-go/internal/security"
)

// passwordWay is one place where a person picks a password.
type passwordWay struct {
	name   string
	newAPI func(t *testing.T) *authAPI
	set    func(t *testing.T, api *authAPI, password string) *httptest.ResponseRecorder
	// stored is the statement that keeps the password, made says the answer took it and refusal reads the
	// refusal's words from the answer.
	stored  string
	made    func(t *testing.T, w *httptest.ResponseRecorder) bool
	refusal func(t *testing.T, w *httptest.ResponseRecorder) string
	// action is the action of the one failure row a refused password leaves, the same code at every place.
	action string
}

func passwordWays() []passwordWay {
	account := func(password string) map[string]any {
		return map[string]any{"name": "Someone", "email": "someone@example.com", "password": password, "role_id": 2}
	}
	// sign-up reads no role: a body naming role_id is refused for it
	signUp := func(password string) map[string]any {
		body := account(password)
		delete(body, "role_id")
		return body
	}
	detail := func(t *testing.T, w *httptest.ResponseRecorder) string {
		var body struct {
			Detail string `json:"detail"`
		}
		if w.Code != http.StatusBadRequest || json.Unmarshal(w.Body.Bytes(), &body) != nil {
			t.Fatalf("%d %s, want a 400 with its detail", w.Code, w.Body.String())
		}
		return body.Detail
	}
	return []passwordWay{
		{
			name:   "self sign-up",
			newAPI: newAccountAPI,
			set: func(t *testing.T, api *authAPI, password string) *httptest.ResponseRecorder {
				return api.raw("", http.MethodPost, "/api/v1/auth/register", jsonBody(t, signUp(password)))
			},
			stored:  insertAccount,
			made:    func(_ *testing.T, w *httptest.ResponseRecorder) bool { return w.Code == http.StatusOK },
			refusal: detail,
			action:  "user.register",
		},
		{
			name:   "an admin's form",
			newAPI: newAccountAPI,
			set: func(t *testing.T, api *authAPI, password string) *httptest.ResponseRecorder {
				return api.call(api.actor(globalAdmin, nil), http.MethodPost, "/admin/users", jsonBody(t, account(password)))
			},
			stored: insertAccount,
			made:   func(_ *testing.T, w *httptest.ResponseRecorder) bool { return w.Code == http.StatusCreated },
			refusal: func(t *testing.T, w *httptest.ResponseRecorder) string {
				var body struct {
					Detail       string `json:"detail"`
					Reason       string `json:"reason"`
					ReasonDetail string `json:"reason_detail"`
				}
				if w.Code != http.StatusBadRequest || json.Unmarshal(w.Body.Bytes(), &body) != nil || body.Reason != "password" || body.ReasonDetail != body.Detail {
					t.Fatalf("%d %s, want a 400 with the reason password", w.Code, w.Body.String())
				}
				return body.Detail
			},
			action: "user.create",
		},
		{
			name:   "an admin's file",
			newAPI: newAccountAPI,
			set: func(t *testing.T, api *authAPI, password string) *httptest.ResponseRecorder {
				return api.call(api.actor(globalAdmin, nil), http.MethodPost, "/admin/users/bulk", jsonBody(t, map[string]any{"users": []any{account(password)}}))
			},
			stored: insertAccount,
			made: func(t *testing.T, w *httptest.ResponseRecorder) bool {
				created, refused := bulkCounts(t, w)
				return w.Code == http.StatusOK && created == 1 && refused == 0
			},
			refusal: func(t *testing.T, w *httptest.ResponseRecorder) string {
				out := readBulkCreate(t, w)
				if w.Code != http.StatusMultiStatus || out.Failed == nil || len(*out.Failed) != 1 || (*out.Failed)[0].Reason != "password" {
					t.Fatalf("%d %s, want one account left out for its password", w.Code, w.Body.String())
				}
				return (*out.Failed)[0].Detail
			},
			action: "user.create",
		},
		{
			name:   "one's own change",
			newAPI: func(t *testing.T) *authAPI { return newAuthAPI(t, pendingRequest{owner: "requester"}) },
			set: func(t *testing.T, api *authAPI, password string) *httptest.ResponseRecorder {
				return api.call(api.sessionToken(), http.MethodPost, "/change-password", jsonBody(t, map[string]string{"current_password": testPassword, "new_password": password}))
			},
			stored:  "SET password_hash",
			made:    func(_ *testing.T, w *httptest.ResponseRecorder) bool { return w.Code == http.StatusOK },
			refusal: detail,
			action:  "user.password.change",
		},
	}
}

// Every place a person picks a password holds it to one rule: a common password in any case and a product word in
// any look-alike are refused in that rule's words before anything is stored, with one failure row that says
// `password_rule` and holds neither the password nor those words, and a password off the list is taken.
func TestEveryPlaceAPasswordIsChosenRefusesCommonPasswordsAndProductWords(t *testing.T) {
	refused := []struct{ password, words string }{
		{"q1w2e3r4t5y6", "password is too common"},
		{"1QAZ2wsx3EDC", "password is too common"},
		{"Kube-4st-console-9", `password must not contain "kubeast"`},
		{"t00l-$erver-lamp-1", `password must not contain "tool-server"`},
	}
	for _, way := range passwordWays() {
		for _, c := range refused {
			t.Run(way.name+"/"+c.password, func(t *testing.T) {
				api := way.newAPI(t)
				w := way.set(t, api, c.password)
				if got := way.refusal(t, w); got != c.words {
					t.Errorf("refused as %q, want %q", got, c.words)
				}
				if api.db.ran(way.stored) {
					t.Error("the password was stored")
				}
				if strings.Contains(w.Body.String(), c.password) {
					t.Errorf("the password is in the answer: %s", w.Body.String())
				}
				rows := api.store.failures(way.action)
				if len(rows) != 1 {
					t.Fatalf("failure rows of %s = %+v, want one", way.action, rows)
				}
				whole, err := json.Marshal(rows[0])
				if err != nil {
					t.Fatal(err)
				}
				if rows[0].Error != "password_rule" || strings.Contains(string(whole), jsonText(c.password)) || strings.Contains(string(whole), jsonText(c.words)) {
					t.Errorf("row %s, want the code password_rule and neither the password nor the refusal's words", whole)
				}
			})
		}
		t.Run(way.name+"/off the list", func(t *testing.T) {
			api := way.newAPI(t)
			w := way.set(t, api, "tulip-moss-lamp-9")
			if !way.made(t, w) {
				t.Errorf("%d %s, want the password taken", w.Code, w.Body.String())
			}
			if !api.db.ran(way.stored) {
				t.Error("the password never reached the database")
			}
		})
	}
}

// Signing in reads no rule: an account whose password was chosen before one existed still signs in with it.
func TestAPasswordTheRulesRefuseStillSignsIn(t *testing.T) {
	const email = "pw@example.com"
	for _, password := range []string{"short", "가나다라", "q1w2e3r4t5y6", "Kube-4st-console-9", "my-Password-lamp-9", "PW@example.com"} {
		if security.ValidatePassword(password, email, 12) == nil {
			t.Fatalf("%q passes the rules; the case needs one they refuse", password)
		}
		t.Run(password, func(t *testing.T) {
			hash, err := security.HashPassword(password, 1000)
			if err != nil {
				t.Fatal(err)
			}
			api := newAuthAPI(t, pendingRequest{owner: "requester"}, storedLinkAccountHolding(hash, email, "password", "Member"))
			if w := signInWith(api, email, password); w.Code != http.StatusOK {
				t.Fatalf("%d, want 200", w.Code)
			}
			if rows := api.store.successes("user.login.success"); len(rows) != 1 {
				t.Errorf("success rows = %+v, want one", rows)
			}
			if rows := api.store.failures("user.login.failed"); len(rows) != 0 {
				t.Errorf("failure rows = %+v, want none", rows)
			}
		})
	}
}
