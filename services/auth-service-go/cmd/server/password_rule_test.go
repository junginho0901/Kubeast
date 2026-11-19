package main

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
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
	// action, refusalRows and rowError: the failure rows a refused password leaves, the admin's with the refusal's
	// words and sign-up's and one's own change's with the code only.
	action      string
	refusalRows int
	rowError    string
}

func passwordWays() []passwordWay {
	account := func(password string) map[string]any {
		return map[string]any{"name": "Someone", "email": "someone@example.com", "password": password, "role_id": 2}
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
				return api.raw("", http.MethodPost, "/api/v1/auth/register", jsonBody(t, account(password)))
			},
			stored:      insertAccount,
			made:        func(_ *testing.T, w *httptest.ResponseRecorder) bool { return w.Code == http.StatusOK },
			refusal:     detail,
			action:      "user.register",
			refusalRows: 1,
			rowError:    "password_rule",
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
			action:      "user.create",
			refusalRows: 1,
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
			action:      "user.create",
			refusalRows: 1,
		},
		{
			name:   "one's own change",
			newAPI: func(t *testing.T) *authAPI { return newAuthAPI(t, pendingRequest{owner: "requester"}) },
			set: func(t *testing.T, api *authAPI, password string) *httptest.ResponseRecorder {
				return api.call(api.sessionToken(), http.MethodPost, "/change-password", jsonBody(t, map[string]string{"current_password": testPassword, "new_password": password}))
			},
			stored:      "SET password_hash",
			made:        func(_ *testing.T, w *httptest.ResponseRecorder) bool { return w.Code == http.StatusOK },
			refusal:     detail,
			action:      "user.password.change",
			refusalRows: 1,
			rowError:    "password_rule",
		},
	}
}

// Every place a person picks a password holds it to one rule: a common password in any case and a product word in
// any look-alike are refused in that rule's words before anything is stored, with the rows a refused password left
// before, and a password off the list is taken.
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
				if len(rows) != way.refusalRows {
					t.Fatalf("failure rows of %s = %+v, want %d", way.action, rows, way.refusalRows)
				}
				wantError := c.words
				if way.rowError != "" {
					wantError = way.rowError
				}
				for _, rec := range rows {
					if rec.Error != wantError || strings.Contains(string(rec.After), c.password) {
						t.Errorf("row %+v, want the refusal's words and no password", rec)
					}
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
