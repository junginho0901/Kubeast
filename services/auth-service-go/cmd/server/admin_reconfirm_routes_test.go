package main

import (
	"net/http"
	"strings"
	"testing"

	"github.com/go-chi/chi/v5"

	"github.com/junginho0901/kubeast/services/auth-service-go/internal/config"
	"github.com/junginho0901/kubeast/services/auth-service-go/internal/handler"
	"github.com/junginho0901/kubeast/services/auth-service-go/internal/repository"
)

// Whether each write route asks for a recent proof of who the person is. A new route fails the test below until it
// is written here: it asks, or it says why it does not.
var recentProofRoutes = map[string]string{
	"POST /api/v1/auth/admin/users":                          "asks: whoever creates an account knows its password",
	"POST /api/v1/auth/admin/users/bulk":                     "asks: as one account, once for the file",
	"POST /api/v1/auth/admin/users/{user_id}/reset-password": "asks: the answer carries the password",
	"PATCH /api/v1/auth/admin/users/{user_id}":               "asks: a raise to an admin role, or the approval of a waiting form account",
	"PATCH /api/v1/auth/admin/users/bulk-role":               "asks: as one account, once for the request",
	"POST /api/v1/auth/admin/users/{user_id}/unlock":         "asks: it clears the failed sign-ins counted, for a form account",
	"POST /api/v1/auth/admin/roles":                          "asks: a role with an admin permission",
	"PUT /api/v1/auth/admin/roles/{id}":                      "asks: an admin permission added, or a role with one renamed",
	"POST /api/v1/auth/api-keys":                             "asks: a key outlives the session",
	"POST /api/v1/auth/oauth/consent":                        "asks to allow: the grant outlives the session",

	"POST /api/v1/auth/register":                    "not asked: before any sign-in",
	"POST /api/v1/auth/login":                       "not asked: before any sign-in",
	"POST /api/v1/auth/logout":                      "not asked: takes away",
	"POST /api/v1/auth/internal/investigator-token": "not asked: the internal token only",
	"POST /api/v1/auth/internal/owner-grants":       "not asked: the internal token only",
	"POST /api/v1/auth/token":                       "not asked: takes an API key, no session",
	"POST /api/v1/auth/oauth/token":                 "not asked: no session, turns an allowed grant into a token",
	"POST /api/v1/auth/oauth/register":              "not asked: no session, gives no access",
	"POST /api/v1/auth/oauth/revoke":                "not asked: takes away",
	"POST /api/v1/auth/refresh":                     "not asked: carries the old proof on",
	"POST /api/v1/auth/confirm":                     "not asked: it is the confirmation",
	"POST /api/v1/auth/change-password":             "not asked here: it always takes the current password",
	"POST /api/v1/auth/setup":                       "not asked: opens no account and hands out no admin permission",
	"POST /api/v1/auth/access-requests":             "not asked: one's own request",
	"DELETE /api/v1/auth/access-requests/{id}":      "not asked: one's own request",
	"DELETE /api/v1/auth/api-keys/{id}":             "not asked: takes away",
	"DELETE /api/v1/auth/oauth/grants/{id}":         "not asked: takes away",

	"DELETE /api/v1/auth/admin/roles/{id}":                                 "not asked: takes away",
	"DELETE /api/v1/auth/admin/users/{user_id}":                            "not asked: takes away",
	"PUT /api/v1/auth/admin/users/{user_id}/cluster-roles/{cluster_id}":    "not asked: no new way into an account, no admin permission",
	"DELETE /api/v1/auth/admin/users/{user_id}/cluster-roles/{cluster_id}": "not asked: takes away",
	"PUT /api/v1/auth/admin/users/{user_id}/cluster-addons/{cluster_id}":   "not asked: on top of a cluster role, no new way into an account, no admin permission",
	"POST /api/v1/auth/admin/access-requests/{id}/approve":                 "not asked: a cluster role, as a grant",
	"POST /api/v1/auth/admin/access-requests/{id}/reject":                  "not asked: takes away",
	"DELETE /api/v1/auth/admin/oauth/clients/{id}":                         "not asked: takes away",
	"DELETE /api/v1/auth/admin/users/{user_id}/api-keys/{id}":              "not asked: takes away",
	"POST /api/v1/auth/admin/organizations":                                "not asked: a team is no way in",
	"DELETE /api/v1/auth/admin/organizations/{id}":                         "not asked: a team is no way in",
	"POST /api/v1/auth/admin/dormant-accounts/sweep":                       "not asked: takes away",
	"POST /api/v1/auth/admin/access-review/signoff":                        "not asked: a record",
	"POST /api/v1/auth/admin/audit/integrity/verify":                       "not asked: a record",
	"POST /api/v1/auth/admin/audit/integrity/anchor":                       "not asked: a record",

	"POST /api/v1/clusters":                               "not asked: a sign-in token never goes to a cluster",
	"POST /api/v1/clusters/validate":                      "not asked: writes nothing",
	"POST /api/v1/clusters/register-codes":                "not asked: registers a cluster",
	"PUT /api/v1/clusters/register-code/credential":       "not asked: the code only, no session",
	"DELETE /api/v1/clusters/{id}":                        "not asked: takes away",
	"PATCH /api/v1/clusters/{id}":                         "not asked: a sign-in token never goes to a cluster",
	"POST /api/v1/clusters/{id}/test":                     "not asked: writes nothing of an account",
	"POST /api/v1/clusters/{id}/stores":                   "not asked: a sign-in token never goes to a store",
	"PATCH /api/v1/clusters/{id}/stores/{signal}/{name}":  "not asked: a sign-in token never goes to a store",
	"DELETE /api/v1/clusters/{id}/stores/{signal}/{name}": "not asked: takes away",
	"PUT /api/v1/clusters/{id}/alerting":                  "not asked: a sign-in token never goes to an alert engine",
	"POST /api/v1/audit/cluster-switch":                   "not asked: a record",
}

// Every write route, with the alert engine and MCP OAuth on, is in the list above, and the list names no route that is
// gone.
func TestEveryWriteRouteSaysWhetherItAsksForARecentProof(t *testing.T) {
	_, _, routes := fieldsAuthAPI(t, func(c *config.Config) { c.AlertingMode = "c" })
	walked := map[string]bool{}
	err := chi.Walk(routes, func(method, route string, _ http.Handler, _ ...func(http.Handler) http.Handler) error {
		if method == http.MethodGet || method == http.MethodHead || method == http.MethodOptions {
			return nil
		}
		key := method + " " + route
		walked[key] = true
		if recentProofRoutes[key] == "" {
			t.Errorf("%s: say in recentProofRoutes whether it asks for a recent proof, or why it does not", key)
		}
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}
	for key := range recentProofRoutes {
		if !walked[key] {
			t.Errorf("%s is listed and not on the router", key)
		}
	}
}

// A route listed as asking does ask: each is called with a proof too old, or none, and refuses for that.
func TestEveryRouteListedAsAskingRefusesAnOldProof(t *testing.T) {
	admin := func(name string) func(*testing.T) {
		return func(t *testing.T) {
			for _, c := range append(append([]adminChange{}, changesAlwaysAsked...), changesAskedForAFormAccount...) {
				if c.name == name {
					api := newAuthAPIWith(t, pendingRequest{owner: "requester"}, asksAfter15, adminChangeRules()...)
					recentRefusalOf(t, api.call(provedActor(t, api, -1), c.method, c.path, c.body))
					return
				}
			}
			t.Fatalf("no change named %q", name)
		}
	}
	calls := map[string]func(*testing.T){
		"POST /api/v1/auth/admin/users":                          admin("create an account"),
		"POST /api/v1/auth/admin/users/bulk":                     admin("create accounts from a file"),
		"POST /api/v1/auth/admin/users/{user_id}/reset-password": admin("reset a password"),
		"PATCH /api/v1/auth/admin/users/{user_id}":               admin("raise to an admin role"),
		"PATCH /api/v1/auth/admin/users/bulk-role":               admin("raise to an admin role in bulk"),
		"POST /api/v1/auth/admin/users/{user_id}/unlock":         admin("unlock"),
		"POST /api/v1/auth/admin/roles":                          admin("create a role with an admin permission"),
		"PUT /api/v1/auth/admin/roles/{id}":                      admin("add an admin permission to a role"),
		"POST /api/v1/auth/api-keys": func(t *testing.T) {
			api := newAuthAPIWith(t, pendingRequest{owner: "requester"}, asksAfter15)
			recentRefusalOf(t, api.call(provedToken(t, api, -1), http.MethodPost, "/api-keys", aKey))
		},
		"POST /api/v1/auth/oauth/consent": func(t *testing.T) {
			_, api := consentAPI(t, "Write", true)
			repo := repository.New(api.pool)
			h := handler.NewAuthHandler(repo, api.mgr, config.Config{APIKeys: config.APIKeysConfig{Enabled: true, MaxDays: 90}, JWTExpiresMinutes: 5, RecentSignInMinutes: 15}, api.store)
			h.SetOAuth(handler.OAuthServiceFor(repo, consentIssuer, true))
			recentRefusalOf(t, postConsent(h, consentBody(nil)))
		},
	}
	for route, why := range recentProofRoutes {
		if !strings.HasPrefix(why, "asks") {
			continue
		}
		call, ok := calls[route]
		if !ok {
			t.Errorf("%s is listed as asking: add the call that shows it", route)
			continue
		}
		t.Run(route, call)
	}
}
