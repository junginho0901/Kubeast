package main

import (
	"net/http"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/jackc/pgx/v5/pgtype"

	"github.com/junginho0901/kubeast/services/auth-service-go/internal/config"
	"github.com/junginho0901/kubeast/services/auth-service-go/internal/handler"
	"github.com/junginho0901/kubeast/services/auth-service-go/internal/model"
	"github.com/junginho0901/kubeast/services/auth-service-go/internal/repository"
	"github.com/junginho0901/kubeast/services/pkg/internalauth"
)

// The fake database's one stored user is owner@example.com: adminOff makes it the built-in admin turned off.
func adminOff(email string) func(*config.Config) {
	return func(c *config.Config) {
		c.DefaultAdminEmail, c.DefaultAdminEnabled, c.PasswordLogin = email, "false", "on"
		c.AuthCookieName = "kubeast.token"
	}
}

func adminOn(email string) func(*config.Config) {
	return func(c *config.Config) {
		c.DefaultAdminEmail, c.PasswordLogin, c.AuthCookieName = email, "on", "kubeast.token"
	}
}

func TestTheTurnedOffAdminsPasswordAnswersAsAWrongOne(t *testing.T) {
	account := func() pgRule { return signInAccount(t, "owner@example.com", "password") }
	on := newAuthAPIWith(t, pendingRequest{owner: "requester"}, adminOn("owner@example.com"), account())
	wrong := signInWith(on, "owner@example.com", "not-the-password-1")
	off := newAuthAPIWith(t, pendingRequest{owner: "requester"}, adminOff("owner@example.com"), account())
	w := signInWith(off, "owner@example.com", testPassword)
	if w.Code != http.StatusUnauthorized || w.Code != wrong.Code || w.Body.String() != wrong.Body.String() {
		t.Fatalf("%d %s, want a wrong password's %d %s", w.Code, w.Body.String(), wrong.Code, wrong.Body.String())
	}
	if setsASession(w) || off.db.ran(countsAFailure) {
		t.Fatal("a session was set, or the refusal counted toward the lockout")
	}
	if rows := off.store.failures("user.login.failed"); len(rows) != 1 || rows[0].Error != "builtin_admin_off" {
		t.Fatalf("failure rows %+v", rows)
	}
	// An address that differs from admin.email in letter case alone is another account.
	other := newAuthAPIWith(t, pendingRequest{owner: "requester"}, adminOff("Owner@example.com"), account())
	if w := signInWith(other, "owner@example.com", testPassword); w.Code != http.StatusOK {
		t.Fatalf("another account: %d %s", w.Code, w.Body.String())
	}
}

func TestTheTurnedOffAdminGetsNoNewToken(t *testing.T) {
	text, stamp, list := uint32(pgtype.TextOID), uint32(pgtype.TimestamptzOID), uint32(pgtype.TextArrayOID)
	key := pgRule{match: "FROM api_keys WHERE key_hash", oids: []uint32{text, text, text, text, list, text, stamp, stamp, text, stamp},
		rows: [][]any{{"key-1", "owner", "k", "kbk_test", nil, "Read", time.Now().Add(time.Hour).UTC().Format(pgTimestamp), nil, nil, time.Now().UTC().Format(pgTimestamp)}}}

	for _, c := range []struct{ path, body, action string }{
		{"/refresh", "", "user.token.refresh"},
		{"/change-password", `{"current_password":"` + testPassword + `","new_password":"Another-long-phrase-77"}`, "user.password.change"},
	} {
		api := newAuthAPIWith(t, pendingRequest{owner: "requester"}, adminOff("owner@example.com"), key)
		w := api.call(api.sessionToken(), http.MethodPost, c.path, c.body)
		if w.Code != http.StatusUnauthorized {
			t.Fatalf("%s: %d %s, want 401", c.path, w.Code, w.Body.String())
		}
		cleared := false
		for _, cookie := range w.Result().Cookies() {
			cleared = cleared || (cookie.Value == "" && cookie.MaxAge < 0)
		}
		if !cleared || setsASession(w) || api.db.ran("SET password_hash") {
			t.Fatalf("%s: cookie not cleared, or something was issued or written: %v", c.path, w.Result().Cookies())
		}
		if rows := api.store.failures(c.action); len(rows) != 1 || rows[0].Error != "builtin_admin_off" {
			t.Fatalf("%s rows %+v", c.action, rows)
		}
	}

	off := newAuthAPIWith(t, pendingRequest{owner: "requester"}, adminOff("owner@example.com"), key)
	if w := off.call("kbk_test", http.MethodPost, "/token", ""); w.Code != http.StatusUnauthorized || !strings.Contains(w.Body.String(), "Invalid API key") {
		t.Fatalf("key exchange: %d %s", w.Code, w.Body.String())
	}
	if rows := off.store.failures("user.apikey.exchange"); len(rows) != 1 || rows[0].Error != "builtin_admin_off" {
		t.Fatalf("exchange rows %+v", rows)
	}
	on := newAuthAPIWith(t, pendingRequest{owner: "requester"}, adminOn("owner@example.com"), key)
	if w := on.call("kbk_test", http.MethodPost, "/token", ""); w.Code != http.StatusOK {
		t.Fatalf("key exchange with the account on: %d %s", w.Code, w.Body.String())
	}
}

func TestTheTurnedOffAdminsOAuthGrantMakesNoToken(t *testing.T) {
	text, stamp, list := uint32(pgtype.TextOID), uint32(pgtype.TimestamptzOID), uint32(pgtype.TextArrayOID)
	now := time.Now().UTC().Format(pgTimestamp)
	later := time.Now().Add(time.Hour).UTC().Format(pgTimestamp)
	api := newAuthAPI(t, pendingRequest{owner: "requester"},
		pgRule{match: "UPDATE oauth_refresh_tokens SET used_at", oids: []uint32{text, stamp}, rows: [][]any{{"g1", later}}},
		pgRule{match: "FROM oauth_grants g LEFT JOIN", oids: []uint32{text, text, text, text, text, list, text, stamp, stamp, stamp, stamp},
			rows: [][]any{{"g1", "kbo_1", "Agent", "owner", consentIssuer + "/api/v1/ai/mcp", "{c}", "Read", later, now, nil, nil}}})
	cfg := config.Config{JWTExpiresMinutes: 5, DefaultAdminEmail: "owner@example.com", DefaultAdminEnabled: "false"}
	repo := repository.New(api.pool)
	h := handler.NewAuthHandler(repo, api.mgr, cfg, api.store)
	h.SetOAuth(handler.OAuthServiceFor(repo, consentIssuer, false))
	form := "grant_type=refresh_token&client_id=kbo_1&refresh_token=kbr_x"
	w := postOAuthForm(h.OAuthToken, form)
	if w.Code != http.StatusBadRequest || !strings.Contains(w.Body.String(), "invalid_grant") {
		t.Fatalf("%d %s, want invalid_grant", w.Code, w.Body.String())
	}
	if rows := api.store.failures("user.oauth.refresh"); len(rows) != 1 || rows[0].Error != "builtin_admin_off" {
		t.Fatalf("rows %+v", rows)
	}
}

func TestSingleSignOnAtTheTurnedOffAdminsAddress(t *testing.T) {
	signIn := func(admin, enabled string) (*linkProvider, string, bool) {
		db, pool := startFakePG(t, storedLinkAccount("ops@example.com", "password", "Admin"), sessionState(0),
			pgRule{match: "FROM roles WHERE name", oids: []uint32{integerOID, textOID, textOID, booleanOID, stampOID, stampOID},
				rows: [][]any{{roleMember, "Member", "", "t", pgNow(), pgNow()}}})
		p := startLinkProviderOn(t, pool, func(c *config.OIDCConfig) { c.SyncRoles = false },
			config.Config{DefaultAdminEmail: admin, DefaultAdminEnabled: enabled})
		p.db = db
		to, session := p.signIn(map[string]any{"email": "ops@example.com"})
		return p, to, session
	}
	p, to, session := signIn("ops@example.com", "false")
	if to != "/login?error=oidc_account_off" || session {
		t.Fatalf("sent to %q, session %v", to, session)
	}
	if rows := p.store.failures("user.login.failed"); len(rows) != 1 || rows[0].Error != "builtin_admin_off" {
		t.Fatalf("rows %+v", rows)
	}
	if p.db.ran("WHERE u.email =") || p.db.ran("UPDATE auth_users") || p.db.ran("INSERT INTO auth_users") {
		t.Fatal("the account was read or written before the refusal")
	}
	p, to, session = signIn("ops@example.com", "true")
	if to != "/" || !session {
		t.Fatalf("with the account on: %q %v", to, session)
	}
	if sql := p.db.statement("SET last_sso_login_at"); !strings.Contains(sql, p.srv.URL) {
		t.Fatalf("the sign-in did not record the provider: %q", sql)
	}
}

func TestResetOfTheTurnedOffAdminIsRefused(t *testing.T) {
	api := newAuthAPIWith(t, pendingRequest{owner: "requester"}, adminOff("owner@example.com"))
	w := api.call(api.actor(globalAdmin, nil), http.MethodPost, "/admin/users/owner/reset-password", "")
	if w.Code != http.StatusBadRequest || !strings.Contains(w.Body.String(), `"code":"builtin_admin_off"`) || api.db.ran("SET password_hash") {
		t.Fatalf("%d %s", w.Code, w.Body.String())
	}
	if rows := api.store.failures("user.password.reset"); len(rows) != 1 || rows[0].Error != "builtin_admin_off" {
		t.Fatalf("rows %+v", rows)
	}
}

func TestResetAdminLeavesTheTurnedOffAccount(t *testing.T) {
	t.Setenv("DEFAULT_ADMIN_EMAIL", "admin")
	t.Setenv("DEFAULT_ADMIN_PASSWORD", "a-value-of-the-secret")
	t.Setenv("DEFAULT_ADMIN_ENABLED", "false")
	var out strings.Builder
	if code := runResetAdmin(nil, &out); code != 1 || !strings.Contains(out.String(), "admin.enabled=true") || !strings.Contains(out.String(), "--email <account>") ||
		strings.Contains(out.String(), "passwordLogin") {
		t.Fatalf("%d %s", code, out.String())
	}
	t.Setenv("PASSWORD_LOGIN", "off")
	out.Reset()
	if code := runResetAdmin(nil, &out); code != 1 || !strings.Contains(out.String(), "auth.passwordLogin=admin-only") {
		t.Fatalf("%d %s", code, out.String())
	}
	// Another account is not refused: it gets as far as the database, which this address cannot name.
	t.Setenv("DATABASE_URL", "not a database address")
	out.Reset()
	if code := runResetAdmin([]string{"--email", "other@example.com"}, &out); code != 1 || !strings.Contains(out.String(), "reset-admin: database:") ||
		strings.Contains(out.String(), "turned off") {
		t.Fatalf("another account: %d %s", code, out.String())
	}
}

func TestResetAdminSaysWhatSingleSignOnTakesBack(t *testing.T) {
	cfg := config.Config{DefaultAdminEmail: "admin", DefaultAdminEnabled: "false", OIDC: config.OIDCConfig{Enabled: true, SyncRoles: true}}
	if line := roleSyncLine(cfg, "a@example.com"); !strings.Contains(line, "auth.oidc.syncRoles") {
		t.Errorf("line %q", line)
	}
	if line := signInLine(cfg, &model.User{Email: "a@example.com", AuthSource: model.AuthSourceOIDC}); !strings.Contains(line, "turn the built-in admin account on") {
		t.Errorf("line %q", line)
	}
	if roleSyncLine(cfg, "admin") != "" {
		t.Error("the built-in admin is not a group's")
	}
	cfg.OIDC.SyncRoles = false
	if roleSyncLine(cfg, "a@example.com") != "" {
		t.Error("without syncRoles nothing is taken back")
	}
}

func TestTheTurnedOffAdminsRulesSayTheOwnerIsLocked(t *testing.T) {
	const token = "an-internal-token-of-32-bytes-or-more"
	for enabled, want := range map[string]string{"false": `"dormant_locked":true`, "true": `"dormant_locked":false`} {
		api := newAuthAPIWith(t, pendingRequest{owner: "requester"}, func(c *config.Config) {
			c.DefaultAdminEmail, c.DefaultAdminEnabled = "owner@example.com", enabled
			c.InternalAPIToken, c.AlertingMode = token, "c"
		})
		req := newJSONRequest(http.MethodPost, "/api/v1/auth/internal/owner-grants", `{"user_ids":["owner"]}`)
		req.Header.Set(internalauth.Header, token)
		w := serve(api, req)
		if w.Code != http.StatusOK || !strings.Contains(w.Body.String(), want) {
			t.Fatalf("enabled=%s: %d %s, want %s", enabled, w.Code, w.Body.String(), want)
		}
	}
}

// --- the changes that could take the last usable admin -----------------------

const (
	countsAdmins = "u.last_sso_issuer, u.last_sso_login_at"
	adminLock    = "pg_advisory_xact_lock"
)

// adminsThen answers the count of usable admins: one password admin for the first n times, none after.
func adminsThen(n int) pgRule {
	calls := 0
	return pgRule{match: countsAdmins,
		oids: []uint32{textOID, textOID, textOID, stampOID, booleanOID, uint32(pgtype.TextArrayOID)},
		next: func() [][]any {
			calls++
			if calls > n {
				return nil
			}
			return [][]any{{"password", "a-hash", nil, nil, "f", "{*}"}}
		}}
}

// countsThen answers the first count of admins with before and the next with after, one password admin for each
// permission list.
func countsThen(before, after []string) pgRule {
	calls := 0
	return pgRule{match: countsAdmins,
		oids: []uint32{textOID, textOID, textOID, stampOID, booleanOID, uint32(pgtype.TextArrayOID)},
		next: func() (rows [][]any) {
			calls++
			held := before
			if calls > 1 {
				held = after
			}
			for _, permissions := range held {
				rows = append(rows, []any{"password", "a-hash", nil, nil, "f", permissions})
			}
			return rows
		}}
}

// An admin who holds admin.users.update and not * cannot give the Admin role, so they do not stand in for one.
func TestTheLastHolderOfEveryPermissionStays(t *testing.T) {
	const all, some = "{*}", "{admin.users.update}"
	for _, c := range []struct {
		name, method, path, body string
		before, after            []string
		status                   int
	}{
		{"the only holder takes * from their own role", http.MethodPut, "/admin/roles/7",
			`{"name":"ops","description":"","permissions":["admin.users.update"]}`, []string{all}, []string{some}, http.StatusConflict},
		// the second of two admins demoting each other: the first is gone, the lesser admin is all that would be left
		{"demotion that leaves a lesser admin", http.MethodPatch, "/admin/users/owner", `{"role_id":7}`,
			[]string{all, some}, []string{some}, http.StatusConflict},
		{"another holder left", http.MethodPatch, "/admin/users/owner", `{"role_id":7}`,
			[]string{all, all}, []string{all}, http.StatusOK},
		{"no holder before, a lesser admin kept", http.MethodPatch, "/admin/users/owner", `{"role_id":7}`,
			[]string{some, some}, []string{some}, http.StatusOK},
		{"no holder before, the last lesser admin", http.MethodDelete, "/admin/users/owner", "",
			[]string{some}, nil, http.StatusConflict},
	} {
		t.Run(c.name, func(t *testing.T) {
			api := newAuthAPIWith(t, pendingRequest{owner: "requester"}, adminOff("admin"), append(roleByID(7, "ops", ""), countsThen(c.before, c.after))...)
			w := api.call(api.actor(globalAdmin, nil), c.method, c.path, c.body)
			if w.Code != c.status || strings.Contains(w.Body.String(), "last_admin") != (c.status == http.StatusConflict) {
				t.Fatalf("%d %s, want %d", w.Code, w.Body.String(), c.status)
			}
		})
	}
}

func roleByID(id int, name, perms string) []pgRule {
	return []pgRule{
		{match: "FROM roles WHERE id =  '" + strconv.Itoa(id) + "'", oids: []uint32{integerOID, textOID, textOID, booleanOID, stampOID, stampOID},
			rows: [][]any{{id, name, "", "f", pgNow(), pgNow()}}},
		{match: "UPDATE roles SET name", oids: []uint32{integerOID, textOID, textOID, booleanOID, stampOID, stampOID},
			rows: [][]any{{id, name, "", "f", pgNow(), pgNow()}}},
	}
}

var lastAdminChanges = []struct {
	name, method, path, body, action, write string
	status                                  int
}{
	{"delete the account", http.MethodDelete, "/admin/users/owner", "", "user.delete", "DELETE FROM auth_users", http.StatusConflict},
	{"change one role", http.MethodPatch, "/admin/users/owner", `{"role_id":7,"name":"New name"}`, "user.role.update", "SET role_id", http.StatusConflict},
	{"change roles in bulk", http.MethodPatch, "/admin/users/bulk-role", `{"role_id":7,"user_ids":["owner"]}`, "user.role.update", "SET role_id", http.StatusMultiStatus},
	{"edit a role's permissions", http.MethodPut, "/admin/roles/7", `{"name":"ops","description":"","permissions":[]}`, "admin.roles.update", "DELETE FROM role_permissions", http.StatusConflict},
}

func TestTheLastUsableAdminStays(t *testing.T) {
	for _, c := range lastAdminChanges {
		t.Run(c.name, func(t *testing.T) {
			api := newAuthAPIWith(t, pendingRequest{owner: "requester"}, adminOff("admin"), append(roleByID(7, "ops", ""), adminsThen(1))...)
			w := api.call(api.actor(globalAdmin, nil), c.method, c.path, c.body)
			if w.Code != c.status || !strings.Contains(w.Body.String(), "last_admin") {
				t.Fatalf("%d %s, want %d naming last_admin", w.Code, w.Body.String(), c.status)
			}
			if !api.db.ran(adminLock) || !api.db.ran("rollback") || api.db.ran("commit") {
				t.Fatal("want the lock taken and the change rolled back")
			}
			// the name is written in the transaction that is rolled back, not beside it
			if c.name == "change one role" && !api.db.between(adminLock, "SET name =", "rollback") {
				t.Fatal("the name was written apart from the refused role")
			}
			// bulk and single changes leave their failure row under the action they were refused as
			if c.action != "admin.roles.update" {
				rows := api.store.failures(c.action)
				if c.name != "change roles in bulk" && (len(rows) != 1 || rows[0].Error != "last_admin") {
					t.Fatalf("rows %+v", rows)
				}
			} else if rows := api.store.failures(c.action); len(rows) != 1 || rows[0].Error != "last_admin" {
				t.Fatalf("rows %+v", rows)
			}
		})
		t.Run(c.name+" with another admin left", func(t *testing.T) {
			api := newAuthAPIWith(t, pendingRequest{owner: "requester"}, adminOff("admin"), append(roleByID(7, "ops", ""), adminsThen(100))...)
			w := api.call(api.actor(globalAdmin, nil), c.method, c.path, c.body)
			if w.Code >= 300 || !api.db.ran(c.write) || !api.db.ran("commit") {
				t.Fatalf("%d %s", w.Code, w.Body.String())
			}
		})
		t.Run(c.name+" with none before", func(t *testing.T) {
			api := newAuthAPIWith(t, pendingRequest{owner: "requester"}, adminOff("admin"), append(roleByID(7, "ops", ""), adminsThen(0))...)
			if w := api.call(api.actor(globalAdmin, nil), c.method, c.path, c.body); w.Code >= 300 {
				t.Fatalf("%d %s: a change that takes nothing is not refused", w.Code, w.Body.String())
			}
		})
		t.Run(c.name+" with the built-in admin on", func(t *testing.T) {
			api := newAuthAPIWith(t, pendingRequest{owner: "requester"}, adminOn("admin"), append(roleByID(7, "ops", ""), adminsThen(1))...)
			w := api.call(api.actor(globalAdmin, nil), c.method, c.path, c.body)
			if w.Code >= 300 || api.db.ran(adminLock) || api.db.ran(countsAdmins) {
				t.Fatalf("%d %s, want the change with no lock and no count", w.Code, w.Body.String())
			}
		})
	}
}

func TestRoleNamesSingleSignOnGivesStayWhileTheAdminIsOff(t *testing.T) {
	mapped := func(off bool) func(*config.Config) {
		return func(c *config.Config) {
			if off {
				adminOff("admin")(c)
			}
			c.OIDC = config.OIDCConfig{Enabled: true, RoleMapping: map[string]string{"ops": "ops"}, DefaultRole: "newcomers"}
		}
	}
	noUse := pgRule{match: "FROM access_requests WHERE role_id", oids: []uint32{integerOID, integerOID, integerOID}, rows: [][]any{{0, 0, 0}}}
	do := func(role string, off bool, method, body string) (*authAPI, int, string) {
		api := newAuthAPIWith(t, pendingRequest{owner: "requester"}, mapped(off), append(roleByID(7, role, ""), noUse, adminsThen(100))...)
		roles := handler.NewRoleHandler(repository.New(api.pool), api.store, nil)
		cfg := config.Config{}
		mapped(off)(&cfg)
		roles.SetSignInSettings(cfg)
		w := serveRole(roles, method, "7", body)
		return api, w.Code, w.Body.String()
	}
	for _, c := range []struct{ role, setting string }{{"ops", "auth.oidc.roleMapping"}, {"newcomers", "auth.oidc.defaultRole"}} {
		for _, m := range []struct{ method, body, action, write string }{
			{http.MethodPut, `{"name":"renamed","description":"","permissions":[]}`, "admin.roles.update", "UPDATE roles SET name"},
			{http.MethodDelete, "", "admin.roles.delete", "DELETE FROM roles"},
		} {
			api, code, body := do(c.role, true, m.method, m.body)
			if code != http.StatusConflict || !strings.Contains(body, "sso_role_name") || !strings.Contains(body, c.setting) || api.db.ran(m.write) {
				t.Fatalf("%s %s: %d %s", m.method, c.role, code, body)
			}
			if rows := api.store.failures(m.action); len(rows) != 1 || rows[0].Error != "sso_role_name" {
				t.Fatalf("%s rows %+v", m.action, rows)
			}
			if api, code, body = do(c.role, false, m.method, m.body); code >= 300 || !api.db.ran(m.write) {
				t.Fatalf("admin on, %s %s: %d %s", m.method, c.role, code, body)
			}
		}
		if _, code, body := do(c.role, true, http.MethodPut, `{"name":"`+c.role+`","description":"new words","permissions":[]}`); code != http.StatusOK {
			t.Fatalf("an edit that keeps the name: %d %s", code, body)
		}
	}
}
