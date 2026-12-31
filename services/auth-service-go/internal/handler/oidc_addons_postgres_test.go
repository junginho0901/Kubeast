package handler

import (
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"github.com/junginho0901/kubeast/services/auth-service-go/internal/config"
	"github.com/junginho0901/kubeast/services/auth-service-go/internal/model"
)

// signIn is the part of a provider's sign-in that makes the account and syncs what its groups give.
func (e *addonsEnv) signIn(email string, groups ...string) *model.User {
	e.t.Helper()
	r := httptest.NewRequest(http.MethodGet, "/auth/oidc/callback", nil)
	user, err := e.h.provisionOIDCUser(r, oidcClaims{Email: email, Groups: groups, HasGroups: true})
	if err != nil {
		e.t.Fatalf("sign-in: %v", err)
	}
	if v := e.version(user.ID); user.TokenVersion != v {
		e.t.Fatalf("the token would carry version %d, stored %d", user.TokenVersion, v)
	}
	return user
}

// A sign-in that ran beside the one that made the change finds nothing to change, and still takes the new version.
func TestPostgresSignInBesideAnotherTakesTheNewVersion(t *testing.T) {
	e := newSignInEnv(t)
	u := e.signIn("u1@example.com", readC1, addonC1)
	beside := *u
	beside.TokenVersion--
	r := httptest.NewRequest(http.MethodGet, "/auth/oidc/callback", nil)
	if err := e.h.syncClusterAddons(r, &beside, map[string][]string{"c1": {model.AddonDashboardWrite}}); err != nil {
		t.Fatal(err)
	}
	if v := e.version("u1"); beside.TokenVersion != v {
		t.Fatalf("the token would carry version %d, stored %d", beside.TokenVersion, v)
	}
}

func TestPostgresSignInWithoutGroupsOrRoleSyncLeavesAddons(t *testing.T) {
	e := newSignInEnv(t)
	e.signIn("u1@example.com", readC1, addonC1)
	version := e.version("u1")
	left := func(what string, claims oidcClaims) {
		t.Helper()
		r := httptest.NewRequest(http.MethodGet, "/auth/oidc/callback", nil)
		if _, err := e.h.provisionOIDCUser(r, claims); err != nil {
			t.Fatalf("%s: %v", what, err)
		}
		if e.stored("u1", "c1") != model.AddonDashboardWrite || e.version("u1") != version {
			t.Fatalf("%s: stored %q version %d", what, e.stored("u1", "c1"), e.version("u1"))
		}
	}
	left("no groups", oidcClaims{Email: "u1@example.com"})
	e.h.cfg.OIDC.SyncRoles = false
	left("no role sync", oidcClaims{Email: "u1@example.com", Groups: []string{readC1}, HasGroups: true})
}

func TestPostgresSignInGivesAnAddonOnItsClusterOnly(t *testing.T) {
	e := newSignInEnv(t)
	const readC2 = "kubeast:cluster:c2:Read"
	e.signIn("u1@example.com", readC1, readC2)
	version := e.version("u1")
	e.signIn("u1@example.com", readC1, readC2, addonC1)
	if !e.writes("u1", "c1") || e.stored("u1", "c2") != "" || e.writes("u1", "c2") {
		t.Fatalf("c1 %q, c2 %q", e.stored("u1", "c1"), e.stored("u1", "c2"))
	}
	// gaining an addon ends the tokens too: an older one would show what it cannot write
	if got := e.version("u1"); got != version+1 {
		t.Fatalf("token version %d, want %d", got, version+1)
	}
}

func newSignInEnv(t *testing.T) *addonsEnv {
	e := newAddonsEnv(t)
	o := addonOIDC()
	o.SyncRoles, o.DefaultRole = true, "Member"
	o.ClusterAddonGroupMapping = map[string][]string{"dev": {"c1:dashboard-write", "c2:dashboard-write"}}
	e.h.cfg = config.Config{OIDC: o}
	return e
}

const (
	readC1, writeC1 = "kubeast:cluster:c1:Read", "kubeast:cluster:c1:Write"
	addonC1         = "kubeast:addon:c1:dashboard-write"
)

func TestPostgresAddonsFromSignInGroups(t *testing.T) {
	e := newSignInEnv(t)
	u := e.signIn("new@example.com", readC1, addonC1)
	if e.stored(u.ID, "c1") != model.AddonDashboardWrite || !e.writes(u.ID, "c1") {
		t.Fatalf("first sign-in: stored %q", e.stored(u.ID, "c1"))
	}
	row := e.last(clusterAddonAction)
	if row.Cluster != "c1" || auditField(t, row.Before, "addons") != "[]" || auditField(t, row.After, "addons") != "[dashboard-write]" || auditField(t, row.After, "via") != "oidc" {
		t.Fatalf("audit before %s after %s", row.Before, row.After)
	}

	version, rows := e.version(u.ID), e.rows(clusterAddonAction)
	e.signIn("new@example.com", readC1, addonC1)
	if e.version(u.ID) != version || e.rows(clusterAddonAction) != rows {
		t.Fatal("the same groups ended tokens or were recorded")
	}

	e.signIn("new@example.com", readC1)
	if e.stored(u.ID, "c1") != "" || e.writes(u.ID, "c1") || e.version(u.ID) != version+1 {
		t.Fatalf("left the group: stored %q version %d", e.stored(u.ID, "c1"), e.version(u.ID))
	}

	// the mapping names two clusters and there is a grant on one; a cluster that is not registered is skipped
	e.signIn("new@example.com", readC1, "dev", "kubeast:addon:gone:dashboard-write")
	if !e.writes(u.ID, "c1") || e.stored(u.ID, "c2") != "-" || e.stored(u.ID, "gone") != "-" {
		t.Fatal("an addon went where there is no grant")
	}
}

func TestPostgresSignInLeavesAddonsWithNoAddonSetting(t *testing.T) {
	e := newSignInEnv(t)
	e.h.cfg.OIDC.ClusterAddonGroupPrefix, e.h.cfg.OIDC.ClusterAddonGroupMapping = "", nil
	u := e.signIn("u1@example.com", readC1)
	e.expect("add", e.set(e.admin, u.ID, "c1", addOne), http.StatusOK)
	version := e.version(u.ID)
	e.signIn("u1@example.com", readC1, addonC1)
	if !e.writes(u.ID, "c1") || e.version(u.ID) != version {
		t.Fatal("a sign-in changed an addon given by hand")
	}

	// with the groups set they are what counts
	e.h.cfg.OIDC.ClusterAddonGroupPrefix = "kubeast:addon:"
	e.signIn("u1@example.com", readC1)
	if e.writes("u1", "c1") {
		t.Fatal("an addon given by hand stayed without its group")
	}
}

func TestPostgresSignInAddonsOnLimitedAndTemporaryGrants(t *testing.T) {
	e := newSignInEnv(t)
	e.signIn("u1@example.com", readC1)
	e.expect("limit", e.role("u1", "c1", `{"role":"Read","namespaces":["web"]}`), http.StatusOK)
	e.signIn("u1@example.com", readC1, addonC1)
	if e.stored("u1", "c1") != "" {
		t.Fatalf("added to a limited grant: %q", e.stored("u1", "c1"))
	}

	// a temporary grant keeps its role; its addons follow the groups
	e.expect("Read", e.role("u1", "c1", `{"role":"Read"}`), http.StatusOK)
	e.temporary("u1", "c1", "Write", nil, time.Now())
	e.signIn("u1@example.com", readC1, addonC1)
	if e.stored("u1", "c1") != model.AddonDashboardWrite {
		t.Fatalf("on a temporary grant: %q", e.stored("u1", "c1"))
	}

	// under a limited temporary grant the stored addon has no effect, and comes off with its group all the same
	e.temporary("u1", "c1", "Read", []string{"web"}, time.Now())
	if e.stored("u1", "c1") != model.AddonDashboardWrite {
		t.Fatalf("test premise: %q", e.stored("u1", "c1"))
	}
	e.signIn("u1@example.com", readC1)
	e.sweep()
	if e.stored("u1", "c1") != "" || e.writes("u1", "c1") {
		t.Fatalf("came back with %q", e.stored("u1", "c1"))
	}

	// past its end and not swept: taken off there too
	e.signIn("u1@example.com", readC1, addonC1)
	e.temporary("u1", "c1", "Write", nil, time.Now())
	lapse := `UPDATE user_cluster_roles SET expires_at = NOW() - INTERVAL '30 seconds' WHERE user_id = 'u1'`
	e.exec(lapse)
	if _, err := e.repo.SyncUserClusterAddonsEndingTokens(e.ctx, "u1", nil); err != nil {
		t.Fatal(err)
	}
	e.sweep()
	if e.stored("u1", "c1") != "" || e.writes("u1", "c1") {
		t.Fatalf("restored with %q", e.stored("u1", "c1"))
	}

	// past its end, with nothing stored: none is added there
	e.temporary("u1", "c1", "Write", nil, time.Now())
	e.exec(lapse)
	if _, err := e.repo.SyncUserClusterAddonsEndingTokens(e.ctx, "u1", map[string][]string{"c1": {model.AddonDashboardWrite}}); err != nil {
		t.Fatal(err)
	}
	if e.stored("u1", "c1") != "" {
		t.Fatalf("added past the end: %q", e.stored("u1", "c1"))
	}
}
