package handler

import (
	"slices"
	"strings"
	"testing"

	"github.com/junginho0901/kubeast/services/auth-service-go/internal/model"
	"github.com/junginho0901/kubeast/services/pkg/auth"
)

// The keys of dashboard-write, written out: a key added to the set breaks this and is looked at again. Only keys Kubeast
// alone judges belong in an addon; the key that changes others' view-only dashboards is not one.
func TestAddonKeysAreTheseAndAllInTheCatalog(t *testing.T) {
	want := []string{
		"resource.dashboard.write",
		"ai.tool.dashboards_assist",
		"ai.tool.dashboards_create",
		"ai.tool.dashboards_patch",
		"ai.tool.dashboards_import_grafana",
		"ai.tool.dashboards_restore",
	}
	keys, ok := model.AddonKeys(model.AddonDashboardWrite)
	if !ok || !slices.Equal(keys, want) {
		t.Fatalf("keys %v, %v; want %v", keys, ok, want)
	}
	for _, key := range keys {
		if _, listed := catalog()[key]; !listed {
			t.Errorf("%s is not in the permission catalog", key)
		}
		if strings.Contains(key, "*") || strings.HasPrefix(key, "admin.") || key == "resource.dashboard.manage" {
			t.Errorf("%s does not belong in an addon", key)
		}
	}
	keys[0] = "*"
	if again, _ := model.AddonKeys(model.AddonDashboardWrite); again[0] != want[0] {
		t.Fatal("a caller's change reached the set")
	}
}

// Over every key of the catalog, a role with the addon is asked differently from the role alone for the addon's keys and
// no other; a role that holds a key already is as it was.
func TestWithAddonsAddsItsKeysAndNothingElse(t *testing.T) {
	read := []string{"menu.dashboard", "resource.*.read", "ai.mcp.use"}
	added := model.WithAddons(read, []string{model.AddonDashboardWrite, "a-later-releases-name"})
	keys, _ := model.AddonKeys(model.AddonDashboardWrite)
	for key := range catalog() {
		before, after := auth.MatchAny(read, key), auth.MatchAny(added, key)
		if before != after && !slices.Contains(keys, key) {
			t.Errorf("%s: %v without the addon, %v with it", key, before, after)
		}
		if slices.Contains(keys, key) && !after {
			t.Errorf("%s is not given", key)
		}
	}
	for _, p := range added {
		if strings.Contains(p, "*") && !slices.Contains(read, p) {
			t.Errorf("the addon brought a wildcard: %s", p)
		}
	}
	for _, role := range [][]string{{"*"}, {"ai.tool.*", "resource.*.*"}} {
		if got := model.WithAddons(role, []string{model.AddonDashboardWrite}); !slices.Equal(got, role) {
			t.Errorf("a role that holds the keys changed: %v", got)
		}
	}
	if len(read) != 3 || model.WithAddons(read, nil)[0] != read[0] {
		t.Fatal("the role's list changed")
	}

	// the group on the cluster comes of the role's name and "*" alone
	with := auth.TokenPayload{Email: "a@example.com", Perms: auth.PermissionMatrix{"c": added}, Roles: map[string]string{"c": "Read"}}
	without := auth.TokenPayload{Email: "a@example.com", Perms: auth.PermissionMatrix{"c": read}, Roles: map[string]string{"c": "Read"}}
	userWith, groupsWith := with.Impersonation("c")
	userWithout, groupsWithout := without.Impersonation("c")
	if userWith != userWithout || !slices.Equal(groupsWith, groupsWithout) {
		t.Fatalf("acts as %s %v, without the addon %s %v", userWith, groupsWith, userWithout, groupsWithout)
	}
}

// Adding takes the addon's keys on the whole cluster and a grant on the whole cluster; keeping and removing take neither.
func TestMissingForAddons(t *testing.T) {
	keys, _ := model.AddonKeys(model.AddonDashboardWrite)
	holder := auth.TokenPayload{Perms: auth.PermissionMatrix{"c": keys}}
	limitedHolder := auth.TokenPayload{Perms: auth.PermissionMatrix{"c": keys}, Namespaces: map[string][]string{"c": {"web"}}}
	nobody := auth.TokenPayload{Perms: auth.PermissionMatrix{"c": {"resource.*.read"}}}
	elsewhere := auth.TokenPayload{Perms: auth.PermissionMatrix{"other": keys}}
	admin := auth.TokenPayload{Perms: auth.PermissionMatrix{"*": {"*"}}}
	one := []string{model.AddonDashboardWrite}
	for _, c := range []struct {
		name                     string
		actor                    auth.TokenPayload
		namespaces, stored, want []string
		missing                  int
		limited                  bool
	}{
		{"a holder adds", holder, nil, nil, one, 0, false},
		{"a global admin adds", admin, nil, nil, one, 0, false},
		{"without the keys", nobody, nil, nil, one, len(keys), false},
		{"the keys on another cluster", elsewhere, nil, nil, one, len(keys), false},
		{"a holder limited to namespaces", limitedHolder, nil, nil, one, 1, false},
		{"a limited grant", holder, []string{"web"}, nil, one, 0, true},
		{"removing without the keys", nobody, []string{"web"}, one, []string{}, 0, false},
		{"keeping without the keys", nobody, []string{"web"}, one, one, 0, false},
	} {
		missing, limited := missingForAddons(c.actor, "c", c.namespaces, c.stored, c.want)
		if len(missing) != c.missing || limited != c.limited {
			t.Errorf("%s: missing %v limited %v, want %d %v", c.name, missing, limited, c.missing, c.limited)
		}
	}
}
