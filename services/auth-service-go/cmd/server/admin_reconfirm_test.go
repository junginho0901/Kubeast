package main

import (
	"net/http"
	"strings"
	"testing"
	"time"

	"github.com/junginho0901/kubeast/services/auth-service-go/internal/config"
	"github.com/junginho0901/kubeast/services/pkg/audit"
	"github.com/junginho0901/kubeast/services/pkg/auth"
)

const rolePending = 20

// provedActor is a session of the global admin "actor" who proved who they are ago; a negative ago holds no proof.
func provedActor(t *testing.T, api *authAPI, ago time.Duration) string {
	t.Helper()
	proved := time.Time{}
	if ago >= 0 {
		proved = time.Now().Add(-ago)
	}
	tok, err := api.mgr.CreateSessionToken("actor", "actor@example.com", "Member", auth.PermissionMatrix{"*": {"*"}}, map[string]string{}, nil, 0, time.Now().Add(-2*time.Hour), proved)
	if err != nil {
		t.Fatal(err)
	}
	return tok
}

// adminChangeRules are accounts waiting for approval (one of the form, one of single sign-on), a role without and a
// role with an admin permission, and what the changes read and write.
func adminChangeRules() []pgRule {
	rules := []pgRule{
		roleRule(rolePending, "Pending", true), permsRule(rolePending),
		roleRule(roleRead, "Read", true),
		roleRule(roleAuditor, "Auditor", false),
		permsRule(roleCustom, readPerm),
	}
	rules = append(rules, accountRules("waiting", rolePending, "Pending")...)
	rules = append(rules, ssoAccountRules("waiting-sso", rolePending, "Pending")...)
	rules = append(rules, chartRoleRules()...)
	return append(rules, bulkCreateFixture()...)
}

type adminChange struct {
	name, method, path, body, action, write string
}

func newAccount(email string, roleID int) string {
	return bulkRow("New", email, bulkPassword, roleID, "")
}

// What opens a way into an account whatever the sign-in settings are: it is asked for every account.
var changesAlwaysAsked = []adminChange{
	{"create an admin", http.MethodPost, "/admin/users", newAccount("new@example.com", roleAdmin), "user.create", "INSERT INTO auth_users"},
	{"create admins from a file", http.MethodPost, "/admin/users/bulk", bulkBody(newAccount("new@example.com", roleAdmin)), "user.create", "INSERT INTO auth_users"},
	{"reset an admin's password", http.MethodPost, "/admin/users/root/reset-password", "", "user.password.reset", "SET password_hash"},
	{"raise to an admin role", http.MethodPatch, "/admin/users/plain", `{"role_id":10}`, "user.role.update", "SET role_id"},
	{"raise to an admin role in bulk", http.MethodPatch, "/admin/users/bulk-role", `{"role_id":10,"user_ids":["plain"]}`, "user.role.update", "SET role_id"},
	{"create a role with an admin permission", http.MethodPost, "/admin/roles", `{"name":"auditors","permissions":["admin.audit.read"]}`, "admin.roles.create", "INSERT INTO roles"},
	{"add an admin permission to a role", http.MethodPut, "/admin/roles/7", `{"name":"custom","permissions":["admin.users.update"]}`, "admin.roles.update", "UPDATE roles SET"},
	{"rename a role with an admin permission", http.MethodPut, "/admin/roles/12", `{"name":"auditors","permissions":["admin.audit.read"]}`, "admin.roles.update", "UPDATE roles SET"},
}

// What opens a way into an account the password form takes: asked while the form takes it.
var changesAskedForAFormAccount = []adminChange{
	{"create an account", http.MethodPost, "/admin/users", newAccount("new@example.com", roleMember), "user.create", "INSERT INTO auth_users"},
	{"create accounts from a file", http.MethodPost, "/admin/users/bulk", bulkBody(newAccount("new@example.com", roleMember)), "user.create", "INSERT INTO auth_users"},
	{"reset a password", http.MethodPost, "/admin/users/reader/reset-password", "", "user.password.reset", "SET password_hash"},
	{"unlock", http.MethodPost, "/admin/users/plain/unlock", "", "admin.users.unlock", "SET dormant_locked_at"},
	{"approve a waiting account", http.MethodPatch, "/admin/users/waiting", `{"role_id":1}`, "user.role.update", "SET role_id"},
	{"approve a waiting account in bulk", http.MethodPatch, "/admin/users/bulk-role", `{"role_id":1,"user_ids":["waiting"]}`, "user.role.update", "SET role_id"},
}

func wantAsked(t *testing.T, c adminChange) {
	t.Helper()
	api := newAuthAPIWith(t, pendingRequest{owner: "requester"}, asksAfter15, adminChangeRules()...)
	recentRefusalOf(t, api.call(provedActor(t, api, 16*time.Minute), c.method, c.path, c.body))
	if api.db.ran(c.write) {
		t.Errorf("%q reached the database", c.write)
	}
	rows := api.store.failures(c.action)
	if len(rows) != 1 || rows[0].Error != refusedForItsAge {
		t.Errorf("failure rows of %s: %+v", c.action, rows)
	}

	// proved a moment ago: it goes through, and its row says when its person proved who they are
	api = newAuthAPIWith(t, pendingRequest{owner: "requester"}, asksAfter15, adminChangeRules()...)
	if w := api.call(provedActor(t, api, time.Minute), c.method, c.path, c.body); w.Code >= http.StatusMultipleChoices {
		t.Fatalf("proved: %d %s", w.Code, w.Body.String())
	}
	if !api.db.ran(c.write) {
		t.Errorf("proved: %q never reached the database", c.write)
	}
	proved := 0
	api.store.mu.Lock()
	defer api.store.mu.Unlock()
	for _, rec := range api.store.rows {
		if rec.Action == c.action && rec.Result != audit.ResultFailure && strings.Contains(string(rec.After), "proved_at") {
			proved++
		}
	}
	if proved != 1 {
		t.Errorf("%d rows of %s with proved_at, want 1", proved, c.action)
	}
}

func TestAdministrationAsksForARecentProof(t *testing.T) {
	for _, c := range append(append([]adminChange{}, changesAlwaysAsked...), changesAskedForAFormAccount...) {
		t.Run(c.name, func(t *testing.T) { wantAsked(t, c) })
	}
}

// With the form open to the chart's admin only, nobody signs in as a normal account by knowing its password.
func TestWithoutTheFormOnlyAdminPowerIsAsked(t *testing.T) {
	noForm := func(c *config.Config) { asksAfter15(c); c.PasswordLogin = "admin-only" }
	for _, c := range changesAskedForAFormAccount {
		t.Run(c.name, func(t *testing.T) {
			api := newAuthAPIWith(t, pendingRequest{owner: "requester"}, noForm, adminChangeRules()...)
			if w := api.call(provedActor(t, api, -1), c.method, c.path, c.body); w.Code >= http.StatusMultipleChoices {
				t.Fatalf("%d %s", w.Code, w.Body.String())
			}
		})
	}
	for _, c := range changesAlwaysAsked {
		t.Run(c.name, func(t *testing.T) {
			api := newAuthAPIWith(t, pendingRequest{owner: "requester"}, noForm, adminChangeRules()...)
			recentRefusalOf(t, api.call(provedActor(t, api, -1), c.method, c.path, c.body))
		})
	}
}

// Taking away is never held up, and a change that gives neither a way in nor an admin permission is not asked.
func TestWhatGivesNothingIsNotAsked(t *testing.T) {
	for _, c := range []adminChange{
		{name: "demote an admin", method: http.MethodPatch, path: "/admin/users/root", body: `{"role_id":1}`},
		{name: "demote in bulk", method: http.MethodPatch, path: "/admin/users/bulk-role", body: `{"role_id":1,"user_ids":["root"]}`},
		{name: "approve a waiting single sign-on account", method: http.MethodPatch, path: "/admin/users/waiting-sso", body: `{"role_id":1}`},
		{name: "rename a normal account", method: http.MethodPatch, path: "/admin/users/root", body: `{"name":"Other"}`},
		{name: "delete an account", method: http.MethodDelete, path: "/admin/users/root"},
		{name: "grant a cluster role", method: http.MethodPut, path: "/admin/users/plain/cluster-roles/c", body: `{"role":"Read"}`},
		{name: "rename a role without an admin permission", method: http.MethodPut, path: "/admin/roles/7", body: `{"name":"renamed","permissions":["resource.pod.read"]}`},
		{name: "take an admin permission out of a role", method: http.MethodPut, path: "/admin/roles/12", body: `{"name":"Auditor","permissions":[]}`},
	} {
		t.Run(c.name, func(t *testing.T) {
			api := newAuthAPIWith(t, pendingRequest{owner: "requester"}, asksAfter15, adminChangeRules()...)
			w := api.call(provedActor(t, api, -1), c.method, c.path, c.body)
			if strings.Contains(w.Body.String(), refusedForItsAge) || w.Code >= http.StatusInternalServerError {
				t.Fatalf("%d %s", w.Code, w.Body.String())
			}
		})
	}
}

// One proof covers a whole file, and it is asked before any row is written or left out.
func TestAFileIsAskedForOnceAndBeforeItsRows(t *testing.T) {
	file := bulkBody(newAccount("one@example.com", roleMember), newAccount("taken@example.com", roleMember), newAccount("three@example.com", roleAdmin))
	noForm := func(c *config.Config) { asksAfter15(c); c.PasswordLogin = "admin-only" }
	api := newAuthAPIWith(t, pendingRequest{owner: "requester"}, noForm, adminChangeRules()...)
	recentRefusalOf(t, api.call(provedActor(t, api, -1), http.MethodPost, "/admin/users/bulk", file))
	if api.db.ran("INSERT INTO auth_users") {
		t.Error("an account was written")
	}
	if rows := createRefusalRows(api.store); len(rows) != 1 || rows[0].Error != refusedForItsAge {
		t.Errorf("failure rows: %+v", rows)
	}
}

// What is wrong with a request is said first.
func TestAWrongAdminRequestIsRefusedForWhatIsWrongWithIt(t *testing.T) {
	api := newAuthAPIWith(t, pendingRequest{owner: "requester"}, asksAfter15, adminChangeRules()...)
	w := api.call(provedActor(t, api, -1), http.MethodPost, "/admin/users", newAccount("taken@example.com", roleMember))
	if w.Code != http.StatusConflict {
		t.Fatalf("%d %s", w.Code, w.Body.String())
	}
}

// A role the first pass of a file cannot read is not taken for one that asks nothing.
func TestAFileWhoseRolesCannotBeReadCreatesNobody(t *testing.T) {
	noForm := func(c *config.Config) { asksAfter15(c); c.PasswordLogin = "admin-only" }
	for name, c := range map[string]struct {
		read   string
		roleID int
	}{
		"the role of a row":   {"FROM roles WHERE id", roleAdmin},
		"the role of default": {"FROM roles WHERE name", 0},
	} {
		t.Run(name, func(t *testing.T) {
			api := newAuthAPIWith(t, pendingRequest{owner: "requester"}, noForm, adminChangeRules()...)
			api.db.failOnce(c.read)
			w := api.call(provedActor(t, api, -1), http.MethodPost, "/admin/users/bulk", bulkBody(newAccount("new@example.com", c.roleID)))
			if w.Code != http.StatusInternalServerError {
				t.Fatalf("%d %s", w.Code, w.Body.String())
			}
			if api.db.ran("INSERT INTO auth_users") {
				t.Error("an account was written")
			}
		})
	}
}
