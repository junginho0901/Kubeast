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
		{"an entry with no equal sign", func() Config { return teamCfg(TeamSyncConfig{BadMapping: []string{"sre"}}) }, "want <group>=<team name>"},
		{"two groups of one team", func() Config {
			return teamCfg(TeamSyncConfig{Mapping: map[string]string{"a": "same", "b": "same"}})
		}, "both the team"},
		{"two groups of two teams", func() Config {
			return teamCfg(TeamSyncConfig{Mapping: map[string]string{"a": "one", "b": "two"}})
		}, ""},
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

// A mapping entry with no "=" (or no group or no name) is reported, not only dropped: dropped, a mapping meant to
// narrow the sync would be empty and every group would be a team.
func TestLoadTeamSyncMappingReportsWhatItDrops(t *testing.T) {
	t.Setenv("OIDC_TEAM_GROUP_MAPPING", "sre, a=platform ,=x,y=,00000000-aaaa:platform")
	c := Load().OIDC.TeamSync
	if len(c.Mapping) != 1 || c.Mapping["a"] != "platform" {
		t.Fatalf("mapping %v", c.Mapping)
	}
	if strings.Join(c.BadMapping, "|") != "sre|=x|y=|00000000-aaaa:platform" {
		t.Fatalf("bad %v", c.BadMapping)
	}
}
