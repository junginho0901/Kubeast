package main

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"reflect"
	"strings"
	"testing"

	"github.com/junginho0901/kubeast/services/auth-service-go/internal/security"
)

// passwordRuleAnswer is what a refusal of a password says beside its English sentence.
type passwordRuleAnswer struct {
	Detail       string         `json:"detail"`
	ReasonDetail string         `json:"reason_detail"`
	Reason       string         `json:"reason"`
	Code         string         `json:"code"`
	Values       map[string]any `json:"values"`
}

// Every place a password is chosen answers a password the rules refuse with the English sentence where it was, and
// the rule's code and values beside it, which the screen words in the reader's language.
func TestARefusedPasswordAnswersItsRuleBesideTheSentence(t *testing.T) {
	ways := []struct {
		name, email string
		call        func(api *authAPI, email, password string) *httptest.ResponseRecorder
		read        func(t *testing.T, w *httptest.ResponseRecorder) passwordRuleAnswer
	}{
		{"self sign-up", "operations-team@example.com", func(api *authAPI, email, password string) *httptest.ResponseRecorder {
			body := jsonBody(t, map[string]any{"name": "Someone", "email": email, "password": password})
			return api.raw("", http.MethodPost, "/api/v1/auth/register", body)
		}, readAnswer},
		{"one's own change", "owner@example.com", func(api *authAPI, _, password string) *httptest.ResponseRecorder {
			body := jsonBody(t, map[string]any{"current_password": testPassword, "new_password": password})
			return api.call(api.sessionToken(), http.MethodPost, "/change-password", body)
		}, readAnswer},
		{"an admin's form", "operations-team@example.com", func(api *authAPI, email, password string) *httptest.ResponseRecorder {
			return api.call(api.actor(globalAdmin, nil), http.MethodPost, "/admin/users", bulkRow("Someone", email, password, roleMember, ""))
		}, readAnswer},
		{"an admin's file", "operations-team@example.com", func(api *authAPI, email, password string) *httptest.ResponseRecorder {
			return api.call(api.actor(globalAdmin, nil), http.MethodPost, "/admin/users/bulk", `{"users":[`+bulkRow("Someone", email, password, roleMember, "")+`]}`)
		}, readFileAnswer},
	}
	for _, way := range ways {
		rules := []struct {
			password, code, detail string
			values                 map[string]any
		}{
			{"short", security.PasswordTooShort, "password must be at least 12 characters", map[string]any{"min_length": float64(12)}},
			{strings.Repeat("x", security.PasswordMaxLength+1), security.PasswordTooLong, "password must be at most 128 characters", map[string]any{"max_length": float64(128)}},
			{"Administrator", security.PasswordTooCommon, "password is too common", nil},
			{"my-QWERTY-phrase-1", security.PasswordCommonWord, `password must not contain "qwerty"`, map[string]any{"word": "qwerty"}},
			{way.email, security.PasswordIsAccountName, "password must not be the account name", nil},
		}
		for _, rule := range rules {
			t.Run(way.name+"/"+rule.code, func(t *testing.T) {
				api := newAuthAPIWith(t, pendingRequest{owner: "requester"}, allowRegistration, bulkCreateFixture()...)
				w := way.call(api, way.email, rule.password)
				got := way.read(t, w)
				if got.Code != rule.code || !reflect.DeepEqual(got.Values, rule.values) {
					t.Errorf("code %q values %v, want %q %v: %s", got.Code, got.Values, rule.code, rule.values, w.Body.String())
				}
				if got.Detail != rule.detail {
					t.Errorf("detail %q, want the sentence %q as before: %s", got.Detail, rule.detail, w.Body.String())
				}
				if way.name == "an admin's form" && (got.Reason != "password" || got.ReasonDetail != rule.detail) {
					t.Errorf("reason %q %q, want password and the sentence: %s", got.Reason, got.ReasonDetail, w.Body.String())
				}
				if api.db.ran(insertAccount) {
					t.Error("the account was made")
				}
			})
		}
	}
}

// Any other refusal of the same answers names no rule.
func TestOtherRefusalsNameNoPasswordRule(t *testing.T) {
	api := newAuthAPIWith(t, pendingRequest{owner: "requester"}, allowRegistration, bulkCreateFixture()...)
	form := api.call(api.actor(globalAdmin, nil), http.MethodPost, "/admin/users", bulkRow("Someone", "role@example.com", bulkPassword, 99, ""))
	file := api.call(api.actor(globalAdmin, nil), http.MethodPost, "/admin/users/bulk", `{"users":[`+bulkRow("Someone", "role@example.com", bulkPassword, 99, "")+`]}`)
	for _, got := range []passwordRuleAnswer{readAnswer(t, form), readFileAnswer(t, file)} {
		if got.Reason != "role" || got.Code != "" || got.Values != nil {
			t.Errorf("reason %q code %q values %v, want role with no rule: %s %s", got.Reason, got.Code, got.Values, form.Body.String(), file.Body.String())
		}
	}
	for _, body := range []string{form.Body.String(), file.Body.String()} {
		if strings.Contains(body, `"code"`) || strings.Contains(body, `"values"`) {
			t.Errorf("an empty rule is left out of the answer: %s", body)
		}
	}
}

func readAnswer(t *testing.T, w *httptest.ResponseRecorder) passwordRuleAnswer {
	t.Helper()
	if w.Code != http.StatusBadRequest {
		t.Fatalf("%d %s, want 400", w.Code, w.Body.String())
	}
	var got passwordRuleAnswer
	if err := json.Unmarshal(w.Body.Bytes(), &got); err != nil {
		t.Fatalf("%s: %v", w.Body.String(), err)
	}
	return got
}

// readFileAnswer reads the one account a file's answer left out, its sentence as detail.
func readFileAnswer(t *testing.T, w *httptest.ResponseRecorder) passwordRuleAnswer {
	t.Helper()
	if w.Code != http.StatusMultiStatus {
		t.Fatalf("%d %s, want 207", w.Code, w.Body.String())
	}
	var body struct {
		Failed []passwordRuleAnswer `json:"failed"`
	}
	if err := json.Unmarshal(w.Body.Bytes(), &body); err != nil || len(body.Failed) != 1 {
		t.Fatalf("%s: %v", w.Body.String(), err)
	}
	return body.Failed[0]
}
