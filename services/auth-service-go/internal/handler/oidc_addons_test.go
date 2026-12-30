package handler

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"reflect"
	"slices"
	"testing"

	"github.com/junginho0901/kubeast/services/auth-service-go/internal/config"
)

func addonOIDC() config.OIDCConfig {
	return config.OIDCConfig{
		ClusterGroupPrefix:      "kubeast:cluster:",
		ClusterAddonGroupPrefix: "kubeast:addon:",
		ClusterAddonGroupMapping: map[string][]string{
			"dev": {"alpha:dashboard-write", "beta:dashboard-write"},
		},
		DefaultRole: "Pending",
	}
}

func TestClusterAddonsOfTheGroups(t *testing.T) {
	h := &AuthHandler{cfg: config.Config{OIDC: addonOIDC()}}
	got := h.clusterAddonsOf([]string{
		"dev", "kubeast:addon:alpha:dashboard-write", "kubeast:addon:gamma:dashboard-write",
		"kubeast:addon:delta:pod-delete", "kubeast:addon:delta:Admin", "kubeast:addon:delta", "kubeast:addon::dashboard-write",
		"kubeast:cluster:epsilon:Admin", "other",
	})
	one := []string{"dashboard-write"}
	if want := map[string][]string{"alpha": one, "beta": one, "gamma": one}; !reflect.DeepEqual(got, want) {
		t.Fatalf("%v, want %v", got, want)
	}
	if got := (&AuthHandler{}).clusterAddonsOf([]string{"dev", "kubeast:addon:alpha:dashboard-write"}); len(got) != 0 {
		t.Fatalf("with nothing set: %v", got)
	}
}

func TestAddonGroupsAreMappedAndKeepTheirTeams(t *testing.T) {
	o := addonOIDC()
	o.TeamSync = config.TeamSyncConfig{Enabled: true, MaxGroups: 10}
	h := &AuthHandler{cfg: config.Config{OIDC: o}}
	for group, mapped := range map[string]bool{"dev": true, "kubeast:addon:alpha:dashboard-write": true, "other": false} {
		if h.mappedGroup(group) != mapped {
			t.Errorf("mapped %s: %v", group, !mapped)
		}
	}
	if name, ok := teamNameOf(o, "dev"); !ok || name != "dev" {
		t.Errorf("a mapped group is no team: %q %v", name, ok)
	}
	if _, ok := teamNameOf(o, "kubeast:addon:alpha:dashboard-write"); ok {
		t.Error("a group of the addon prefix is a team")
	}
	h.SetGoogleGroups(fakeGroups{groups: map[string][]string{"a@example.com": {"dev", "kubeast:addon:alpha:dashboard-write", "other"}}})
	claims := oidcClaims{Email: "a@example.com"}
	h.addGoogleGroups(context.Background(), &claims)
	if !slices.Equal(claims.Groups, []string{"dev", "kubeast:addon:alpha:dashboard-write"}) || !slices.Equal(claims.TeamGroups, []string{"other"}) {
		t.Fatalf("groups %v, team groups %v", claims.Groups, claims.TeamGroups)
	}
}

func TestAdminOIDCGroupsPreviewsTheAddons(t *testing.T) {
	h := &AuthHandler{auditStore: &memAuditStore{}, cfg: config.Config{OIDC: addonOIDC()}}
	h.SetGoogleGroups(fakeGroups{groups: map[string][]string{"a@example.com": {"dev", "other"}}})
	w := httptest.NewRecorder()
	h.AdminOIDCGroups(w, adminGroupsRequest("a@example.com"))
	var got struct {
		Mapped []string            `json:"mapped_groups"`
		Addons map[string][]string `json:"cluster_addons"`
	}
	if err := json.Unmarshal(w.Body.Bytes(), &got); err != nil || w.Code != http.StatusOK {
		t.Fatalf("%d %s %v", w.Code, w.Body, err)
	}
	one := []string{"dashboard-write"}
	if !slices.Equal(got.Mapped, []string{"dev"}) || !reflect.DeepEqual(got.Addons, map[string][]string{"alpha": one, "beta": one}) {
		t.Fatalf("%s", w.Body)
	}
}

func TestOIDCConfigSaysWhetherGroupsGiveAddons(t *testing.T) {
	answer := func(change func(*config.OIDCConfig)) any {
		o := addonOIDC()
		o.Enabled, o.SyncRoles, o.GroupsClaim = true, true, "groups"
		change(&o)
		w := httptest.NewRecorder()
		(&AuthHandler{cfg: config.Config{OIDC: o}}).OIDCConfig(w, httptest.NewRequest(http.MethodGet, "/auth/oidc/config", nil))
		var got map[string]any
		_ = json.Unmarshal(w.Body.Bytes(), &got)
		return got["addons_from_groups"]
	}
	for name, tc := range map[string]struct {
		change func(*config.OIDCConfig)
		want   bool
	}{
		"both set":     {func(*config.OIDCConfig) {}, true},
		"prefix only":  {func(o *config.OIDCConfig) { o.ClusterAddonGroupMapping = nil }, true},
		"mapping only": {func(o *config.OIDCConfig) { o.ClusterAddonGroupPrefix = "" }, true},
		"neither":      {func(o *config.OIDCConfig) { o.ClusterAddonGroupPrefix, o.ClusterAddonGroupMapping = "", nil }, false},
		"no role sync": {func(o *config.OIDCConfig) { o.SyncRoles = false }, false},
		"no SSO":       {func(o *config.OIDCConfig) { o.Enabled = false }, false},
	} {
		if got := answer(tc.change); got != tc.want {
			t.Errorf("%s: %v", name, got)
		}
	}
}

func TestAddonGroupsWithoutEffect(t *testing.T) {
	for name, tc := range map[string]struct {
		change func(*config.OIDCConfig)
		want   bool
	}{
		"applied":      {func(*config.OIDCConfig) {}, false},
		"no role sync": {func(o *config.OIDCConfig) { o.SyncRoles = false }, true},
		"no groups":    {func(o *config.OIDCConfig) { o.GroupsClaim = "" }, true},
		"nothing set": {func(o *config.OIDCConfig) {
			o.SyncRoles, o.ClusterAddonGroupPrefix, o.ClusterAddonGroupMapping = false, "", nil
		}, false},
		"no SSO": {func(o *config.OIDCConfig) { o.Enabled, o.SyncRoles = false, false }, false},
	} {
		o := addonOIDC()
		o.Enabled, o.SyncRoles, o.GroupsClaim = true, true, "groups"
		tc.change(&o)
		if got := AddonGroupsWithoutEffect(o); got != tc.want {
			t.Errorf("%s: %v", name, got)
		}
	}
}
