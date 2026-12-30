package main

import (
	"net/http"
	"strings"
	"testing"
)

// A write of one's own password that finds the account changed answers 409 changed_meanwhile, records that, gives no
// session and, for a reset, no password.
func TestOnesOwnPasswordWriteThatFindsTheAccountChangedIsRefused(t *testing.T) {
	for _, c := range []struct{ name, path, body, answersNothing, action string }{
		{"a change", "/change-password", `{"current_password":"` + testPassword + `","new_password":"Another-long-phrase-77"}`,
			"SELECT token_version FROM changed", "user.password.change"},
		{"one's own reset", "/admin/users/actor/reset-password", "", "SELECT token_version FROM reset", "user.password.reset"},
	} {
		t.Run(c.name, func(t *testing.T) {
			nothing := pgRule{match: c.answersNothing}
			var api *authAPI
			var token string
			if c.body != "" {
				api = newAuthAPI(t, pendingRequest{owner: "requester"}, nothing)
				token = api.sessionToken()
			} else {
				api = newAuthAPI(t, pendingRequest{owner: "requester"}, append([]pgRule{nothing}, append(accountRules("actor", roleMember, "Member"), accountFixture()...)...)...)
				token = api.actor(globalAdmin, nil)
			}
			w := api.call(token, http.MethodPost, c.path, c.body)
			if w.Code != http.StatusConflict || !strings.Contains(w.Body.String(), `"reason":"changed_meanwhile"`) ||
				strings.Contains(w.Body.String(), "temporary_password") || setsASession(w) {
				t.Fatalf("%d %s %v", w.Code, w.Body.String(), w.Result().Cookies())
			}
			rows := api.store.failures(c.action)
			if len(rows) != 1 || rows[0].Error != "changed_meanwhile" {
				t.Fatalf("rows %+v", rows)
			}
		})
	}
}
