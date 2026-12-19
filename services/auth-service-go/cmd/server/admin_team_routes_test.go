package main

import (
	"net/http"
	"strings"
	"testing"
	"time"

	"github.com/jackc/pgx/v5/pgtype"

	"github.com/junginho0901/kubeast/services/auth-service-go/internal/config"
	"github.com/junginho0901/kubeast/services/pkg/auth"
)

var teamRoutes = []struct{ name, path string }{
	{"the admin Teams list", "/admin/organizations?type=all"},
	{"a team's members", "/admin/organizations/5/members"},
}

func TestAdminTeamRoutesNeedUsersRead(t *testing.T) {
	for _, c := range teamRoutes {
		t.Run(c.name, func(t *testing.T) {
			api := newAuthAPI(t, pendingRequest{owner: "requester"})
			// a session that reads clusters and holds no admin.users.read is refused and the refusal is a row
			w := api.call(api.sessionToken(), http.MethodGet, c.path, "")
			if w.Code != http.StatusForbidden {
				t.Fatalf("%d %s, want 403", w.Code, w.Body.String())
			}
			if rows := api.store.failures("admin.access.denied"); len(rows) != 1 {
				t.Fatalf("denied rows = %+v", rows)
			}
			if api.db.ran("FROM organizations") {
				t.Fatal("a refused request reached the teams")
			}
			// the key token is refused too
			if w := api.call(api.keyToken(), http.MethodGet, c.path, ""); w.Code != http.StatusForbidden {
				t.Fatalf("key token: %d", w.Code)
			}
			api.db.forget()
			reader := api.actor(auth.PermissionMatrix{"*": {"admin.users.read"}}, nil)
			if w := api.call(reader, http.MethodGet, c.path, ""); w.Code == http.StatusForbidden {
				t.Fatalf("a reader is refused: %s", w.Body.String())
			}
		})
	}
}

func TestAdminTeamListWantsTypeAll(t *testing.T) {
	api := newAuthAPI(t, pendingRequest{owner: "requester"})
	reader := api.actor(auth.PermissionMatrix{"*": {"admin.users.read"}}, nil)
	for _, q := range []string{"", "?type=team", "?type=oidc_team"} {
		if w := api.call(reader, http.MethodGet, "/admin/organizations"+q, ""); w.Code != http.StatusBadRequest {
			t.Errorf("%q: %d %s, want 400", q, w.Code, w.Body.String())
		}
	}
	if w := api.call(reader, http.MethodGet, "/admin/organizations?type=all", ""); w.Code != http.StatusOK {
		t.Errorf("type=all: %d %s", w.Code, w.Body.String())
	}
}

func TestAdminTeamMembersOfASyncedTeamAreNotFoundWhileTheSyncIsOff(t *testing.T) {
	text, integer, stamp := uint32(pgtype.TextOID), uint32(pgtype.Int4OID), uint32(pgtype.TimestamptzOID)
	team := pgRule{match: "FROM organizations WHERE id =", oids: []uint32{integer, text, text, text, stamp},
		rows: [][]any{{5, "oidc_team", "sso", "g", time.Now().UTC().Format(pgTimestamp)}}}
	off := newAuthAPI(t, pendingRequest{owner: "requester"}, team)
	reader := off.actor(auth.PermissionMatrix{"*": {"admin.users.read"}}, nil)
	if w := off.call(reader, http.MethodGet, "/admin/organizations/5/members", ""); w.Code != http.StatusNotFound {
		t.Fatalf("sync off: %d %s, want 404", w.Code, w.Body.String())
	}
	on := newAuthAPIWith(t, pendingRequest{owner: "requester"}, func(c *config.Config) {
		c.OIDC.Enabled, c.OIDC.TeamSync.Enabled = true, true
	}, team)
	reader = on.actor(auth.PermissionMatrix{"*": {"admin.users.read"}}, nil)
	if w := on.call(reader, http.MethodGet, "/admin/organizations/5/members", ""); w.Code != http.StatusOK || strings.TrimSpace(w.Body.String()) != "[]" {
		t.Fatalf("sync on: %d %s, want the empty list", w.Code, w.Body.String())
	}
	if w := on.call(reader, http.MethodGet, "/admin/organizations/x/members", ""); w.Code != http.StatusBadRequest {
		t.Fatalf("bad id: %d", w.Code)
	}
}
