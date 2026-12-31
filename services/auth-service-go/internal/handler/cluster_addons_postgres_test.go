package handler

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/junginho0901/kubeast/services/auth-service-go/internal/accessrequests"
	"github.com/junginho0901/kubeast/services/auth-service-go/internal/accessreview"
	"github.com/junginho0901/kubeast/services/auth-service-go/internal/model"
	"github.com/junginho0901/kubeast/services/auth-service-go/internal/repository"
	"github.com/junginho0901/kubeast/services/auth-service-go/internal/security"
	"github.com/junginho0901/kubeast/services/pkg/audit"
	"github.com/junginho0901/kubeast/services/pkg/auth"
	"github.com/junginho0901/kubeast/services/pkg/dbmigrate"
)

type addonsEnv struct {
	t     *testing.T
	ctx   context.Context
	pool  *pgxpool.Pool
	repo  *repository.Repository
	store *memAuditStore
	h     *AuthHandler
	roles map[string]int
	admin auth.TokenPayload
}

// newAddonsEnv runs against the PostgreSQL named by DBMIGRATE_TEST_DATABASE_URL (skipped when unset): a migrated
// database with the seeded roles, the Member u1 and the clusters c1 and c2.
func newAddonsEnv(t *testing.T) *addonsEnv {
	raw := os.Getenv("DBMIGRATE_TEST_DATABASE_URL")
	if raw == "" {
		t.Skip("DBMIGRATE_TEST_DATABASE_URL not set: needs a PostgreSQL server")
	}
	ctx := context.Background()
	server, err := pgx.Connect(ctx, raw)
	if err != nil {
		t.Fatalf("connect: %v", err)
	}
	name := fmt.Sprintf("auth_addons_test_%d", time.Now().UnixNano())
	if _, err := server.Exec(ctx, "CREATE DATABASE "+name); err != nil {
		t.Fatalf("create database: %v", err)
	}
	u, _ := url.Parse(raw)
	u.Path = "/" + name
	pool, err := pgxpool.New(ctx, u.String())
	if err != nil {
		t.Fatalf("pool: %v", err)
	}
	t.Cleanup(func() {
		pool.Close()
		_, _ = server.Exec(ctx, "DROP DATABASE "+name+" WITH (FORCE)")
		server.Close(ctx)
	})
	if _, err := dbmigrate.Up(ctx, pool); err != nil {
		t.Fatalf("migrations: %v", err)
	}
	e := &addonsEnv{t: t, ctx: ctx, pool: pool, repo: repository.New(pool), store: &memAuditStore{}, roles: map[string]int{},
		admin: auth.TokenPayload{UserID: "boss", Email: "boss@example.com", Perms: auth.PermissionMatrix{"*": {"*"}}}}
	if err := e.repo.SeedSystemRoles(ctx); err != nil {
		t.Fatalf("roles: %v", err)
	}
	for _, role := range []string{"Member", "Read", "Write", "Admin"} {
		r, err := e.repo.GetRoleByName(ctx, role)
		if err != nil || r == nil {
			t.Fatalf("role %s: %v", role, err)
		}
		e.roles[role] = r.ID
	}
	e.user("u1")
	e.exec(`INSERT INTO clusters (id, display_name, mode) VALUES ('c1', 'c1', 'external'), ('c2', 'c2', 'external')`)
	e.h = &AuthHandler{repo: e.repo, auditStore: e.store, teams: e.repo}
	return e
}

func (e *addonsEnv) user(id string) *model.User {
	e.t.Helper()
	u := &model.User{ID: id, Name: id, Email: id + "@example.com", RoleID: e.roles["Member"], PasswordHash: "x", CreatedAt: time.Now(), UpdatedAt: time.Now()}
	if err := e.repo.CreateUser(e.ctx, u); err != nil {
		e.t.Fatalf("user %s: %v", id, err)
	}
	return u
}

func (e *addonsEnv) exec(sql string, args ...any) {
	e.t.Helper()
	if _, err := e.pool.Exec(e.ctx, sql, args...); err != nil {
		e.t.Fatalf("%s: %v", sql, err)
	}
}

func (e *addonsEnv) call(actor auth.TokenPayload, h http.HandlerFunc, method, body string, params map[string]string) *httptest.ResponseRecorder {
	r := httptest.NewRequest(method, "/", strings.NewReader(body))
	rc := chi.NewRouteContext()
	for k, v := range params {
		rc.URLParams.Add(k, v)
	}
	r = r.WithContext(auth.WithPayload(context.WithValue(r.Context(), chi.RouteCtxKey, rc), actor))
	w := httptest.NewRecorder()
	h(w, r)
	return w
}

func (e *addonsEnv) expect(what string, w *httptest.ResponseRecorder, status int, says ...string) {
	e.t.Helper()
	if w.Code != status {
		e.t.Fatalf("%s: %d %s, want %d", what, w.Code, w.Body.String(), status)
	}
	for _, s := range says {
		if !strings.Contains(w.Body.String(), s) {
			e.t.Fatalf("%s: %s, want %q in it", what, w.Body.String(), s)
		}
	}
}

func on(user, cluster string) map[string]string {
	return map[string]string{"user_id": user, "cluster_id": cluster}
}

const addOne, removeAll = `{"addons":["dashboard-write"]}`, `{"addons":[]}`

func (e *addonsEnv) set(actor auth.TokenPayload, user, cluster, body string) *httptest.ResponseRecorder {
	return e.call(actor, e.h.SetUserClusterAddons, http.MethodPut, body, on(user, cluster))
}

func (e *addonsEnv) role(user, cluster, body string) *httptest.ResponseRecorder {
	return e.call(e.admin, e.h.SetUserClusterRole, http.MethodPut, body, on(user, cluster))
}

// stored is the addons column of the grant, "-" for no grant.
func (e *addonsEnv) stored(user, cluster string) string {
	e.t.Helper()
	var addons []string
	err := e.pool.QueryRow(e.ctx, `SELECT addons FROM user_cluster_roles WHERE user_id = $1 AND cluster_id = $2`, user, cluster).Scan(&addons)
	if err == pgx.ErrNoRows {
		return "-"
	}
	if err != nil {
		e.t.Fatal(err)
	}
	return strings.Join(addons, ",")
}

func (e *addonsEnv) writes(user, cluster string) bool {
	e.t.Helper()
	g, err := e.h.SignInGrants(e.ctx, user)
	if err != nil {
		e.t.Fatal(err)
	}
	p := auth.TokenPayload{Perms: g.Perms}
	keys, _ := model.AddonKeys(model.AddonDashboardWrite)
	held := 0
	for _, k := range keys {
		if p.HasPermissionForCluster(k, cluster) {
			held++
		}
	}
	if held != 0 && held != len(keys) {
		e.t.Fatalf("%s on %s holds %d of the %d keys", user, cluster, held, len(keys))
	}
	return held == len(keys)
}

func (e *addonsEnv) version(user string) int {
	e.t.Helper()
	v, err := e.repo.GetTokenVersion(e.ctx, user)
	if err != nil {
		e.t.Fatal(err)
	}
	return v
}

// last is the newest audit row of action.
func (e *addonsEnv) last(action string) audit.Record {
	e.t.Helper()
	for i := len(e.store.written) - 1; i >= 0; i-- {
		if e.store.written[i].Action == action {
			return e.store.written[i]
		}
	}
	e.t.Fatalf("no %s row", action)
	return audit.Record{}
}

func (e *addonsEnv) rows(action string) int {
	n := 0
	for _, r := range e.store.written {
		if r.Action == action {
			n++
		}
	}
	return n
}

func auditField(t *testing.T, raw json.RawMessage, field string) string {
	t.Helper()
	if len(raw) == 0 {
		return ""
	}
	var m map[string]any
	if err := json.Unmarshal(raw, &m); err != nil {
		t.Fatal(err)
	}
	if m[field] == nil {
		return ""
	}
	return fmt.Sprint(m[field])
}

// temporary approves a request of user for role on cluster, made as at `at` for an hour.
func (e *addonsEnv) temporary(user, cluster, role string, namespaces []string, at time.Time) {
	e.t.Helper()
	id := fmt.Sprintf("req-%d", time.Now().UnixNano())
	if err := e.repo.CreateAccessRequest(e.ctx, id, user, cluster, e.roles[role], 60, "work", namespaces); err != nil {
		e.t.Fatalf("request: %v", err)
	}
	if _, err := e.repo.ApproveAccessRequest(e.ctx, id, "u1", "", at); err != nil {
		e.t.Fatalf("approve: %v", err)
	}
}

// sweep ends the temporary grants as two hours from now.
func (e *addonsEnv) sweep() {
	later := time.Now().Add(2 * time.Hour)
	accessrequests.Sweeper{Store: e.repo, Audit: e.store, Now: func() time.Time { return later }}.RunOnce(e.ctx)
}

func TestPostgresAddonOnAReadGrant(t *testing.T) {
	e := newAddonsEnv(t)
	e.expect("c1", e.role("u1", "c1", `{"role":"Read"}`), http.StatusOK)
	e.expect("c2", e.role("u1", "c2", `{"role":"Read"}`), http.StatusOK)
	if e.writes("u1", "c1") {
		t.Fatal("Read writes dashboards")
	}
	before := e.version("u1")
	e.expect("add", e.set(e.admin, "u1", "c1", `{"addons":["dashboard-write","dashboard-write"]}`), http.StatusOK, `"addons":["dashboard-write"]`)
	if got := e.version("u1"); got != before+1 {
		t.Fatalf("token version %d, want %d", got, before+1)
	}
	row := e.last("user.cluster_addon.set")
	if row.Result == audit.ResultFailure || row.Cluster != "c1" || row.TargetID != "u1" ||
		auditField(t, row.Before, "addons") != "[]" || auditField(t, row.After, "addons") != "[dashboard-write]" {
		t.Fatalf("audit %+v before %s after %s", row, row.Before, row.After)
	}
	if !e.writes("u1", "c1") || e.writes("u1", "c2") {
		t.Fatal("the addon is c1's alone")
	}

	grants, err := e.h.SignInGrants(e.ctx, "u1")
	if err != nil {
		t.Fatal(err)
	}
	token := auth.TokenPayload{Email: "u1@example.com", Perms: grants.Perms, Roles: grants.Roles, Namespaces: grants.Namespaces}
	keys, _ := model.AddonKeys(model.AddonDashboardWrite)
	for key := range catalog() {
		if token.HasPermissionForCluster(key, "c1") != token.HasPermissionForCluster(key, "c2") && !slices.Contains(keys, key) {
			t.Errorf("%s differs between the cluster with the addon and the one without", key)
		}
	}
	for _, key := range []string{"resource.pod.delete", "resource.secret.reveal", "resource.dashboard.manage", "admin.users.update"} {
		if token.HasPermissionForCluster(key, "c1") {
			t.Errorf("the addon gave %s", key)
		}
	}
	_, with := token.Impersonation("c1")
	_, without := token.Impersonation("c2")
	if grants.Roles["c1"] != "Read" || !slices.Equal(with, without) {
		t.Fatalf("role %s, groups %v and %v", grants.Roles["c1"], with, without)
	}

	// the same list again writes and records nothing
	rows := e.rows("user.cluster_addon.set")
	e.expect("again", e.set(e.admin, "u1", "c1", addOne), http.StatusOK)
	if e.version("u1") != before+1 || e.rows("user.cluster_addon.set") != rows {
		t.Fatal("an unchanged list ended tokens or was recorded")
	}

	// the three answers that read grants, and the access review
	self := auth.TokenPayload{UserID: "u1", Email: "u1@example.com"}
	e.expect("me", e.call(self, e.h.Me, http.MethodGet, "", nil), http.StatusOK, `"cluster_addons":{"c1":["dashboard-write"]}`)
	keyed := self
	keyed.APIKeyID = "some-key"
	if w := e.call(keyed, e.h.Me, http.MethodGet, "", nil); w.Code != http.StatusOK || strings.Contains(w.Body.String(), "cluster_addons") {
		t.Fatalf("me of a key: %d %s", w.Code, w.Body.String())
	}
	e.expect("cluster-grants", e.call(e.admin, e.h.GetUserClusterGrants, http.MethodGet, "", on("u1", "")), http.StatusOK, `"addons":["dashboard-write"]`)
	e.expect("access list", e.call(e.admin, e.h.GetClusterUserRoles, http.MethodGet, "", on("", "c1")), http.StatusOK, `"addons":["dashboard-write"]`)
	review, err := e.repo.ListClusterGrantsForReview(e.ctx)
	if err != nil {
		t.Fatal(err)
	}
	report := accessreview.Build(time.Now(), accessreview.Settings{}, time.Now(), accessreview.Input{Grants: review})
	header, cells := accessReviewCSV(report, "cluster_roles")
	if header[len(header)-1] != "addons" || cells[0][len(header)-1] != "dashboard-write" || cells[1][len(header)-1] != "" ||
		!slices.Equal(report.ClusterRoles[0].Addons, []string{"dashboard-write"}) {
		t.Fatalf("review %v %v", header, cells)
	}

	// an API key is cut to its ceiling; taking the addon away reaches the key made before
	for id, ceiling := range map[string]string{"read-key": "Read", "write-key": "Write"} {
		if err := e.repo.CreateAPIKey(e.ctx, &repository.APIKey{ID: id, UserID: "u1", Name: id, KeyPrefix: id, RoleCeiling: ceiling, ClusterIDs: []string{"c1"},
			ExpiresAt: time.Now().Add(time.Hour)}, "hash-"+id); err != nil {
			t.Fatalf("key: %v", err)
		}
	}
	keyWrites := func(akid string) bool {
		g, err := e.h.TokenGrants(e.ctx, "u1", akid)
		if err != nil {
			t.Fatal(err)
		}
		return (auth.TokenPayload{Perms: g.Perms}).HasPermissionForCluster("resource.dashboard.write", "c1")
	}
	if keyWrites("read-key") || !keyWrites("write-key") {
		t.Fatalf("read key %v, write key %v", keyWrites("read-key"), keyWrites("write-key"))
	}

	held := e.version("u1")
	e.expect("remove", e.set(e.admin, "u1", "c1", removeAll), http.StatusOK, `"addons":[]`)
	if e.writes("u1", "c1") || keyWrites("write-key") || e.version("u1") != held+1 || e.stored("u1", "c1") != "" {
		t.Fatal("the addon outlived its removal")
	}
	if row := e.last("user.cluster_addon.set"); auditField(t, row.Before, "addons") != "[dashboard-write]" || auditField(t, row.After, "addons") != "[]" {
		t.Fatalf("audit before %s after %s", row.Before, row.After)
	}
	// a name of another release gives nothing
	e.exec(`UPDATE user_cluster_roles SET addons = ARRAY['a-later-releases-name'] WHERE user_id = 'u1' AND cluster_id = 'c1'`)
	if e.writes("u1", "c1") {
		t.Fatal("an unknown name gave keys")
	}
}

// A person whose grants are too many for a token holds none in it; the lookup the services make gives the addon and,
// after it is taken away, does not.
func TestPostgresAddonOfAPersonWhoseTokenHoldsNoGrants(t *testing.T) {
	e := newAddonsEnv(t)
	for i := 0; i < 60; i++ {
		id := fmt.Sprintf("cluster-with-a-long-name-%02d", i)
		e.exec(`INSERT INTO clusters (id, display_name, mode) VALUES ($1, $1, 'external')`, id)
		e.exec(`INSERT INTO user_cluster_roles (user_id, cluster_id, role_id) VALUES ('u1', $1, $2)`, id, e.roles["Read"])
	}
	e.expect("c1", e.role("u1", "c1", `{"role":"Read"}`), http.StatusOK)
	e.expect("add", e.set(e.admin, "u1", "c1", addOne), http.StatusOK)
	mgr, err := security.NewJWTManager(t.TempDir(), "iss", "aud", 5, false)
	if err != nil {
		t.Fatal(err)
	}
	g, err := e.h.SignInGrants(e.ctx, "u1")
	if err != nil {
		t.Fatal(err)
	}
	token, err := mgr.CreateToken("u1", "u1@example.com", "Member", g.Perms, g.Roles, g.Namespaces, e.version("u1"))
	if err != nil {
		t.Fatal(err)
	}
	claims, err := mgr.ValidateToken(token)
	if err != nil || !auth.GrantsByLookup(claims) {
		t.Fatalf("the token holds its grants (%v)", err)
	}
	if !e.writes("u1", "c1") {
		t.Fatal("the lookup lacks the addon")
	}
	e.expect("remove", e.set(e.admin, "u1", "c1", removeAll), http.StatusOK)
	if e.writes("u1", "c1") {
		t.Fatal("the lookup still gives the addon")
	}
}

func TestPostgresAddonRefusals(t *testing.T) {
	e := newAddonsEnv(t)
	e.expect("no grant", e.set(e.admin, "u1", "c1", addOne), http.StatusNotFound, `"code":"grant_not_found"`)
	e.expect("unknown user", e.set(e.admin, "nobody", "c1", addOne), http.StatusNotFound)
	e.expect("c1", e.role("u1", "c1", `{"role":"Read"}`), http.StatusOK)
	e.expect("unknown name", e.set(e.admin, "u1", "c1", `{"addons":["pod-delete"]}`), http.StatusBadRequest, `"code":"unknown_addon"`)
	e.expect("no list", e.set(e.admin, "u1", "c1", `{}`), http.StatusBadRequest)
	e.expect("another field", e.set(e.admin, "u1", "c1", `{"addons":[],"role":"Admin"}`), http.StatusBadRequest)

	keys, _ := model.AddonKeys(model.AddonDashboardWrite)
	manager := auth.TokenPayload{UserID: "m", Email: "m@example.com", Perms: auth.PermissionMatrix{"*": {"admin.users.update"}, "c1": {"resource.*.read"}}}
	own := e.admin
	own.UserID = "u1"
	e.expect("own", e.set(own, "u1", "c1", addOne), http.StatusForbidden)
	noPerm := auth.TokenPayload{UserID: "m", Email: "m@example.com", Perms: auth.PermissionMatrix{"c1": keys}}
	e.expect("without admin.users.update", e.set(noPerm, "u1", "c1", addOne), http.StatusForbidden)
	before := e.version("u1")
	e.expect("without the keys", e.set(manager, "u1", "c1", addOne), http.StatusForbidden, `"code":"permission_ceiling"`, "resource.dashboard.write")
	if row := e.last("user.cluster_addon.set"); row.Result != audit.ResultFailure || auditField(t, row.After, "addons") != "[dashboard-write]" {
		t.Fatalf("audit %+v", row)
	}
	if e.stored("u1", "c1") != "" || e.version("u1") != before {
		t.Fatal("a refused change wrote")
	}

	e.expect("add", e.set(e.admin, "u1", "c1", addOne), http.StatusOK)
	e.expect("removing takes no keys", e.set(manager, "u1", "c1", removeAll), http.StatusOK)

	e.expect("limit", e.role("u1", "c1", `{"role":"Read","namespaces":["web"]}`), http.StatusOK)
	e.expect("a limited grant", e.set(e.admin, "u1", "c1", addOne), http.StatusConflict, `"code":"grant_namespace_limited"`)
	if row := e.last("user.cluster_addon.set"); row.Result != audit.ResultFailure {
		t.Fatalf("audit %+v", row)
	}

	// an account with a global permission the actor lacks is out of reach, to add and to remove
	e.user("top")
	e.exec(`UPDATE auth_users SET role_id = $1 WHERE id = 'top'`, e.roles["Admin"])
	e.expect("top", e.role("top", "c1", `{"role":"Read"}`), http.StatusOK)
	e.expect("out of reach", e.set(manager, "top", "c1", removeAll), http.StatusForbidden, `"code":"permission_ceiling"`)

	// a temporary grant that ran out is no grant
	e.temporary("u1", "c2", "Read", nil, time.Now().Add(-2*time.Hour))
	e.expect("ran out", e.set(e.admin, "u1", "c2", addOne), http.StatusNotFound)
}

// Every way a grant's row changes, and what it leaves of the addons.
func TestPostgresAddonsFollowTheGrant(t *testing.T) {
	e := newAddonsEnv(t)
	read := func() { e.expect("Read", e.role("u1", "c1", `{"role":"Read"}`), http.StatusOK) }
	add := func() { e.expect("add", e.set(e.admin, "u1", "c1", addOne), http.StatusOK) }
	check := func(what, stored string, writes bool) {
		t.Helper()
		if got, w := e.stored("u1", "c1"), e.writes("u1", "c1"); got != stored || w != writes {
			t.Fatalf("%s: stored %q writes %v, want %q %v", what, got, w, stored, writes)
		}
	}
	read()
	add()

	// a new role keeps them; lowered back, they still write
	e.expect("Write", e.role("u1", "c1", `{"role":"Write"}`), http.StatusOK, `"addons":["dashboard-write"]`)
	if row := e.last("user.cluster_role.set"); auditField(t, row.After, "addons") != "[dashboard-write]" || len(row.Before) != 0 {
		t.Fatalf("audit before %s after %s", row.Before, row.After)
	}
	e.expect("c2", e.role("u1", "c2", `{"role":"Write"}`), http.StatusOK)
	g, err := e.h.SignInGrants(e.ctx, "u1")
	if err != nil || !slices.Equal(g.Perms["c1"], g.Perms["c2"]) {
		t.Fatalf("Write with the addon is not Write: %v %v (%v)", g.Perms["c1"], g.Perms["c2"], err)
	}
	e.expect("lower", e.role("u1", "c1", `{"role":"Read"}`), http.StatusOK, `"addons":["dashboard-write"]`)
	check("lowered", "dashboard-write", true)

	// limiting removes them, and lifting the limit brings nothing back: by the admin, by single sign-on, by an approval
	e.expect("limit", e.role("u1", "c1", `{"role":"Read","namespaces":["web"]}`), http.StatusOK, `"addons":[]`)
	if row := e.last("user.cluster_role.set"); auditField(t, row.Before, "addons") != "[dashboard-write]" || auditField(t, row.After, "addons") != "" {
		t.Fatalf("audit before %s after %s", row.Before, row.After)
	}
	check("limited", "", false)
	read()
	check("lifted by the admin", "", false)
	add()
	e.expect("limit", e.role("u1", "c1", `{"role":"Read","namespaces":["web"]}`), http.StatusOK)
	if _, err := e.repo.SetUserClusterRole(e.ctx, "u1", "c1", e.roles["Write"], nil); err != nil {
		t.Fatal(err)
	}
	if e.stored("u1", "c1") != "" {
		t.Fatal("single sign-on brought the addon back")
	}
	read()
	add()
	e.expect("limit", e.role("u1", "c1", `{"role":"Read","namespaces":["web"]}`), http.StatusOK)
	e.temporary("u1", "c1", "Write", nil, time.Now())
	if e.stored("u1", "c1") != "" {
		t.Fatal("an approval brought the addon back")
	}
	e.sweep()
	check("after the end", "", false)

	// a temporary grant keeps them; limited, they give nothing until it ends
	read()
	add()
	e.temporary("u1", "c1", "Read", nil, time.Now())
	check("temporary", "dashboard-write", true)
	e.sweep()
	check("restored", "dashboard-write", true)
	e.temporary("u1", "c1", "Read", []string{"web"}, time.Now())
	check("temporary, limited", "dashboard-write", false)
	e.expect("removing on it", e.set(auth.TokenPayload{UserID: "m", Email: "m@example.com", Perms: auth.PermissionMatrix{"*": {"admin.users.update"}}},
		"u1", "c1", removeAll), http.StatusOK)
	e.sweep()
	check("restored without", "", false)
	add()
	e.temporary("u1", "c1", "Read", []string{"web"}, time.Now())
	e.sweep()
	check("restored after a limited one", "dashboard-write", true)
	if row := e.last(accessrequests.ActionGrantExpire); len(row.Before) != 0 {
		t.Fatalf("nothing was removed: %s", row.Before)
	}

	// added to a temporary grant over a limited one: they end with it
	e.expect("limit", e.role("u1", "c1", `{"role":"Read","namespaces":["web"]}`), http.StatusOK)
	e.temporary("u1", "c1", "Read", nil, time.Now())
	add()
	e.sweep()
	check("back to the limit", "", false)
	if row := e.last(accessrequests.ActionGrantExpire); auditField(t, row.Before, "addons") != "[dashboard-write]" {
		t.Fatalf("audit before %s", row.Before)
	}

	// added to a temporary grant with none before it: they go with the row
	e.expect("revoke", e.call(e.admin, e.h.DeleteUserClusterRole, http.MethodDelete, "", on("u1", "c1")), http.StatusNoContent)
	e.temporary("u1", "c1", "Read", nil, time.Now())
	add()
	e.sweep()
	check("gone", "-", false)
	if row := e.last(accessrequests.ActionGrantExpire); auditField(t, row.Before, "addons") != "[dashboard-write]" {
		t.Fatalf("audit before %s", row.Before)
	}

	// the sweeper has not reached the ended row yet: a write onto it keeps nothing of it
	for _, write := range []func(){
		read,
		func() { e.temporary("u1", "c1", "Read", nil, time.Now()) },
	} {
		e.temporary("u1", "c1", "Read", nil, time.Now())
		add()
		e.exec(`UPDATE user_cluster_roles SET expires_at = NOW() - INTERVAL '1 minute' WHERE user_id = 'u1' AND cluster_id = 'c1'`)
		write()
		check("a write onto an ended row", "", false)
		e.expect("revoke", e.call(e.admin, e.h.DeleteUserClusterRole, http.MethodDelete, "", on("u1", "c1")), http.StatusNoContent)
	}

	// revoked, and single sign-on's revoke
	read()
	add()
	e.expect("revoke", e.call(e.admin, e.h.DeleteUserClusterRole, http.MethodDelete, "", on("u1", "c1")), http.StatusNoContent)
	if row := e.last("user.cluster_role.unset"); auditField(t, row.Before, "addons") != "[dashboard-write]" {
		t.Fatalf("audit before %s", row.Before)
	}
	check("revoked", "-", false)
	read()
	check("granted again", "", false)
	add()
	user, err := e.repo.GetUserByID(e.ctx, "u1")
	if err != nil {
		t.Fatal(err)
	}
	r := httptest.NewRequest(http.MethodGet, "/", nil)
	if err := e.h.syncClusterGrants(r, user, map[string]string{"c1": "Write"}); err != nil {
		t.Fatal(err)
	}
	check("single sign-on's new role", "dashboard-write", true)
	if row := e.last("user.cluster_role.set"); auditField(t, row.After, "addons") != "[dashboard-write]" {
		t.Fatalf("audit after %s", row.After)
	}
	if err := e.h.syncClusterGrants(r, user, map[string]string{}); err != nil {
		t.Fatal(err)
	}
	if row := e.last("user.cluster_role.unset"); auditField(t, row.Before, "addons") != "[dashboard-write]" || auditField(t, row.After, "via") != "oidc" {
		t.Fatalf("audit before %s after %s", row.Before, row.After)
	}

	// the cluster removed
	read()
	add()
	e.exec(`DELETE FROM clusters WHERE id = 'c1'`)
	check("cluster removed", "-", false)
}

// reader is an administrator of users who holds only what Read holds on c1: none of the addon's keys.
func (e *addonsEnv) reader() auth.TokenPayload {
	e.t.Helper()
	perms, err := e.repo.GetPermissionsByRoleID(e.ctx, e.roles["Read"])
	if err != nil {
		e.t.Fatal(err)
	}
	return auth.TokenPayload{UserID: "m", Email: "m@example.com", Perms: auth.PermissionMatrix{"*": {"admin.users.update"}, "c1": perms}}
}

// No save or approval brings back addons that are not in effect, or makes permanent those that were about to end.
func TestPostgresDormantAddonsStayDormant(t *testing.T) {
	e := newAddonsEnv(t)
	m := e.reader()
	saveAs := func(body string) {
		t.Helper()
		e.expect("save by "+m.UserID, e.call(m, e.h.SetUserClusterRole, http.MethodPut, body, on("u1", "c1")), http.StatusOK, `"addons":[]`)
	}
	gone := func(what string) {
		t.Helper()
		if got := e.stored("u1", "c1"); got != "" || e.writes("u1", "c1") {
			t.Fatalf("%s: stored %q writes %v", what, got, e.writes("u1", "c1"))
		}
	}
	read := func(body string) { e.expect("role", e.role("u1", "c1", body), http.StatusOK) }
	add := func() { e.expect("add", e.set(e.admin, "u1", "c1", addOne), http.StatusOK) }
	// a release without the column limits a grant and leaves the addons on it
	leftByAnOldRelease := func() {
		t.Helper()
		read(`{"role":"Read"}`)
		add()
		e.exec(`UPDATE user_cluster_roles SET namespaces = '{web}', expires_at = NULL, restore_role_id = NULL, restore_namespaces = NULL WHERE user_id = 'u1'`)
		if e.writes("u1", "c1") {
			t.Fatal("limited and writes")
		}
	}
	leftByAnOldRelease()
	saveAs(`{"role":"Read"}`)
	gone("a manager without the keys lifts the limit")
	leftByAnOldRelease()
	if _, err := e.repo.SetUserClusterRole(e.ctx, "u1", "c1", e.roles["Write"], nil); err != nil {
		t.Fatal(err)
	}
	if e.stored("u1", "c1") != "" {
		t.Fatal("single sign-on brought the addon back")
	}
	leftByAnOldRelease()
	e.temporary("u1", "c1", "Read", nil, time.Now())
	gone("an approval over the limit")

	// added to a temporary grant over a limited one, then saved as permanent before it ends
	read(`{"role":"Read","namespaces":["web"]}`)
	e.temporary("u1", "c1", "Read", nil, time.Now())
	add()
	saveAs(`{"role":"Read"}`)
	gone("made permanent")
	if row := e.last("user.cluster_role.set"); auditField(t, row.Before, "addons") != "[dashboard-write]" {
		t.Fatalf("made permanent: before %s", row.Before)
	}

	// the same, not in effect under a limited approval: neither a save nor the next approval brings them back
	dormant := func() {
		t.Helper()
		read(`{"role":"Read","namespaces":["web"]}`)
		e.temporary("u1", "c1", "Read", nil, time.Now())
		add()
		e.temporary("u1", "c1", "Read", []string{"web"}, time.Now())
		if e.writes("u1", "c1") {
			t.Fatal("limited and writes")
		}
	}
	dormant()
	saveAs(`{"role":"Read"}`)
	gone("a save over dormant addons")
	dormant()
	e.temporary("u1", "c1", "Read", nil, time.Now())
	gone("an approval over dormant addons")

	// what is in effect on a temporary grant goes on under the next approval
	read(`{"role":"Read","namespaces":["web"]}`)
	e.temporary("u1", "c1", "Read", nil, time.Now())
	add()
	e.temporary("u1", "c1", "Read", nil, time.Now())
	if !e.writes("u1", "c1") {
		t.Fatal("an approval took the addon of a live temporary grant")
	}
}

// Addons come off a temporary grant past its end that the sweeper has not reached; none go on there.
func TestPostgresAddonsRemovedBeforeTheSweeper(t *testing.T) {
	e := newAddonsEnv(t)
	e.expect("Read", e.role("u1", "c1", `{"role":"Read"}`), http.StatusOK)
	e.expect("add", e.set(e.admin, "u1", "c1", addOne), http.StatusOK)
	e.temporary("u1", "c1", "Write", nil, time.Now())
	lapse := `UPDATE user_cluster_roles SET expires_at = NOW() - INTERVAL '30 seconds' WHERE user_id = 'u1'`
	e.exec(lapse)
	version := e.version("u1")
	e.expect("removing", e.set(e.admin, "u1", "c1", removeAll), http.StatusOK, `"addons":[]`)
	row := e.last("user.cluster_addon.set")
	if e.rows("user.cluster_addon.set") != 2 || auditField(t, row.Before, "addons") != "[dashboard-write]" || e.version("u1") != version+1 {
		t.Fatalf("rows %d, before %s, version %d", e.rows("user.cluster_addon.set"), row.Before, e.version("u1"))
	}
	e.expect("adding", e.set(e.admin, "u1", "c1", addOne), http.StatusNotFound, "grant_not_found")
	e.sweep()
	if e.stored("u1", "c1") != "" || e.writes("u1", "c1") {
		t.Fatalf("restored with %q", e.stored("u1", "c1"))
	}
}

// The change is judged on the grant as it is when written: one that another transaction is limiting is waited for.
func TestPostgresAddonIsJudgedWithTheRowHeld(t *testing.T) {
	e := newAddonsEnv(t)
	e.expect("Read", e.role("u1", "c1", `{"role":"Read"}`), http.StatusOK)
	tx, err := e.pool.Begin(e.ctx)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = tx.Rollback(e.ctx) }()
	if _, err := tx.Exec(e.ctx, `UPDATE user_cluster_roles SET namespaces = '{web}' WHERE user_id = 'u1' AND cluster_id = 'c1'`); err != nil {
		t.Fatal(err)
	}
	answered := make(chan *httptest.ResponseRecorder, 1)
	go func() { answered <- e.set(e.admin, "u1", "c1", addOne) }()
	select {
	case w := <-answered:
		t.Fatalf("answered while the grant was being changed: %d %s", w.Code, w.Body.String())
	case <-time.After(time.Second):
	}
	if err := tx.Commit(e.ctx); err != nil {
		t.Fatal(err)
	}
	e.expect("add", <-answered, http.StatusConflict, "grant_namespace_limited")
	if got := e.stored("u1", "c1"); got != "" {
		t.Fatalf("stored %q", got)
	}
}

// "No addon" reads as an empty list wherever a grant is shown.
func TestPostgresNoAddonIsAnEmptyList(t *testing.T) {
	e := newAddonsEnv(t)
	e.expect("save", e.role("u1", "c1", `{"role":"Read"}`), http.StatusOK, `"addons":[]`)
	e.expect("grants", e.call(e.admin, e.h.GetUserClusterGrants, http.MethodGet, "", on("u1", "")), http.StatusOK, `"addons":[]`)
	e.expect("cluster access", e.call(e.admin, e.h.GetClusterUserRoles, http.MethodGet, "", on("", "c1")), http.StatusOK, `"addons":[]`)
}
