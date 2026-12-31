package config

import (
	"reflect"
	"strings"
	"testing"
)

func TestAddonGroupMappingTakesAGroupAgain(t *testing.T) {
	t.Setenv("OIDC_CLUSTER_ADDON_GROUP_PREFIX", "kubeast:addon:")
	t.Setenv("OIDC_CLUSTER_ADDON_GROUP_MAPPING", "dev=alpha:dashboard-write, dev=beta:dashboard-write,,ops=alpha:dashboard-write,broken,=x:y")
	o := Load().OIDC
	want := map[string][]string{"dev": {"alpha:dashboard-write", "beta:dashboard-write"}, "ops": {"alpha:dashboard-write"}}
	if o.ClusterAddonGroupPrefix != "kubeast:addon:" || !reflect.DeepEqual(o.ClusterAddonGroupMapping, want) || !reflect.DeepEqual(o.BadAddonMapping, []string{"broken", "=x:y"}) {
		t.Fatalf("prefix %q mapping %v bad %v", o.ClusterAddonGroupPrefix, o.ClusterAddonGroupMapping, o.BadAddonMapping)
	}
}

func TestAddonGroupSettingsAreOffUntilSet(t *testing.T) {
	o := Load().OIDC
	if o.ClusterAddonGroupPrefix != "" || len(o.ClusterAddonGroupMapping) != 0 || len(o.BadAddonMapping) != 0 {
		t.Fatalf("%q %v %v", o.ClusterAddonGroupPrefix, o.ClusterAddonGroupMapping, o.BadAddonMapping)
	}
}

func TestValidateClusterAddonGroups(t *testing.T) {
	mapping := func(group, grant string) func(*OIDCConfig) {
		return func(o *OIDCConfig) { o.ClusterAddonGroupMapping = map[string][]string{group: {grant}} }
	}
	prefix := func(p string, team TeamSyncConfig) func(*OIDCConfig) {
		return func(o *OIDCConfig) { o.ClusterAddonGroupPrefix, o.TeamSync = p, team }
	}
	cases := []struct {
		name string
		set  func(*OIDCConfig)
		want string // "" = accepted
	}{
		{"nothing set", func(*OIDCConfig) {}, ""},
		{"a prefix of its own", prefix("kubeast:addon:", TeamSyncConfig{Enabled: true, Prefix: "kubeast-team-"}), ""},
		{"a mapping", mapping("dev", "alpha:dashboard-write"), ""},
		{"a mapped group that is a team", func(o *OIDCConfig) {
			mapping("kubeast-team-dev", "alpha:dashboard-write")(o)
			o.TeamSync = TeamSyncConfig{Enabled: true, Prefix: "kubeast-team-"}
		}, ""},
		{"an entry with no equal sign", func(o *OIDCConfig) { o.BadAddonMapping = []string{"dev"} }, "want <group>=<cluster-id>:<addon>"},
		{"no cluster", mapping("dev", ":dashboard-write"), "want <group>=<cluster-id>:<addon>"},
		{"no addon", mapping("dev", "alpha"), "want <group>=<cluster-id>:<addon>"},
		{"an unknown addon", mapping("dev", "alpha:pod-delete"), "unknown addon"},
		{"a role for an addon", mapping("dev", "alpha:Admin"), "unknown addon"},
		{"inside the cluster prefix", prefix("kubeast:cluster:x", TeamSyncConfig{}), "OIDC_CLUSTER_GROUP_PREFIX"},
		{"the cluster prefix inside it", prefix("kubeast:", TeamSyncConfig{}), "OIDC_CLUSTER_GROUP_PREFIX"},
		{"overlapping the team prefix", prefix("kubeast-", TeamSyncConfig{Enabled: true, Prefix: "kubeast-team-"}), "OIDC_TEAM_GROUP_PREFIX"},
		{"the team prefix of a sync that is off", prefix("kubeast-", TeamSyncConfig{Prefix: "kubeast-team-"}), ""},
		{"a team mapping of an addon group", prefix("kubeast:addon:", TeamSyncConfig{Enabled: true, Mapping: map[string]string{"kubeast:addon:x": "x"}}), "OIDC_TEAM_GROUP_MAPPING"},
	}
	for _, tc := range cases {
		c := Config{OIDC: OIDCConfig{ClusterGroupPrefix: "kubeast:cluster:"}}
		tc.set(&c.OIDC)
		err := c.validateClusterAddonGroups()
		if tc.want == "" && err != nil || tc.want != "" && (err == nil || !strings.Contains(err.Error(), tc.want)) {
			t.Errorf("%s: %v, want %q", tc.name, err, tc.want)
		}
	}
}

// Validate is what a start calls: it refuses the setting with OIDC on, and reads none of it with OIDC off.
func TestValidateRefusesABadAddonGroupSetting(t *testing.T) {
	c := Load()
	c.InternalAPIToken = strings.Repeat("x", 64)
	c.OIDC.Enabled, c.OIDC.IssuerURL, c.OIDC.ClientID, c.OIDC.ClientSecret, c.OIDC.RedirectURL = true, "https://idp.example.com", "id", "secret", "https://kubeast.example.com/cb"
	if err := c.Validate(); err != nil {
		t.Fatalf("without the setting: %v", err)
	}
	c.OIDC.ClusterAddonGroupMapping = map[string][]string{"dev": {"alpha:nothing"}}
	if err := c.Validate(); err == nil || !strings.Contains(err.Error(), "unknown addon") {
		t.Fatalf("%v", err)
	}
	c.OIDC.Enabled = false
	if err := c.Validate(); err != nil {
		t.Fatalf("with OIDC off: %v", err)
	}
}
