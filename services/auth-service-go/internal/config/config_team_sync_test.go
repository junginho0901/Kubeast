package config

import (
	"strings"
	"testing"
)

func teamCfg(t TeamSyncConfig) Config {
	t.Enabled = true
	if t.MaxGroups == 0 {
		t.MaxGroups = 200
	}
	return Config{OIDC: OIDCConfig{Enabled: true, GroupsClaim: "groups", ClusterGroupPrefix: "kubeast:cluster:", TeamSync: t}}
}

func TestDisableUnusableTeamSync(t *testing.T) {
	cases := []struct {
		name string
		cfg  func() Config
		want string // "" = stays on
	}{
		{"no filter is every group", func() Config { return teamCfg(TeamSyncConfig{}) }, ""},
		{"a prefix", func() Config { return teamCfg(TeamSyncConfig{Prefix: "kubeast:team:"}) }, ""},
		{"a prefix inside the cluster prefix", func() Config { return teamCfg(TeamSyncConfig{Prefix: "kubeast:cluster:x"}) }, "overlaps"},
		{"a prefix the cluster prefix starts with", func() Config { return teamCfg(TeamSyncConfig{Prefix: "kubeast:"}) }, "overlaps"},
		{"a mapping onto a cluster group", func() Config {
			return teamCfg(TeamSyncConfig{Mapping: map[string]string{"kubeast:cluster:p:Read": "p"}})
		}, "OIDC_CLUSTER_GROUP_PREFIX"},
		{"a limit under 1", func() Config { c := teamCfg(TeamSyncConfig{}); c.OIDC.TeamSync.MaxGroups = -1; return c }, "MAX_GROUPS"},
		{"no groups claim and no Google", func() Config { c := teamCfg(TeamSyncConfig{}); c.OIDC.GroupsClaim = ""; return c }, "no source of groups"},
		{"no groups claim, with Google", func() Config {
			c := teamCfg(TeamSyncConfig{})
			c.OIDC.GroupsClaim = ""
			c.OIDC.GoogleGroups.Enabled = true
			return c
		}, ""},
		{"OIDC off", func() Config { c := teamCfg(TeamSyncConfig{Prefix: "kubeast:"}); c.OIDC.Enabled = false; return c }, ""},
	}
	for _, tc := range cases {
		c := tc.cfg()
		wasOn := c.OIDC.TeamSync.Enabled
		got := c.DisableUnusableTeamSync()
		if tc.want == "" {
			if got != "" || c.OIDC.TeamSync.Enabled != wasOn {
				t.Errorf("%s: %q, enabled %v", tc.name, got, c.OIDC.TeamSync.Enabled)
			}
			continue
		}
		if !strings.Contains(got, tc.want) || c.OIDC.TeamSync.Enabled {
			t.Errorf("%s: %q, enabled %v; want a problem naming %q and the sync off", tc.name, got, c.OIDC.TeamSync.Enabled, tc.want)
		}
	}
}

func TestLoadTeamSyncDefaultsAreOff(t *testing.T) {
	c := Load().OIDC.TeamSync
	if c.Enabled || c.Prefix != "" || len(c.Mapping) != 0 || c.MaxGroups != 200 {
		t.Fatalf("%+v", c)
	}
}
