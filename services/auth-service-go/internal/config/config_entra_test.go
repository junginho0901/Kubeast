package config

import (
	"strings"
	"testing"
)

// The sign-in's access token goes to OIDC_ENTRA_GRAPH_URL, so it must be an https address with nothing else in it.
func TestValidateEntraGraphAddress(t *testing.T) {
	for url, ok := range map[string]bool{
		"https://graph.microsoft.com":             true,
		"https://graph.microsoft.us/":             true,
		"https://microsoftgraph.chinacloudapi.cn": true,
		"":                                      false,
		"http://graph.microsoft.com":            false,
		"graph.microsoft.com":                   false,
		"https://user:pass@graph.microsoft.com": false,
		"https://graph.microsoft.com/?redirect=x": false,
		"https:///v1.0":                                false,
		"ftp://graph.microsoft.com":                    false,
		"https://graph.microsoft.com/beta-is-not-read": true,
	} {
		c := oidcOK()
		c.OIDC.EntraGroups = EntraGroupsConfig{Enabled: true, GraphURL: url}
		err := c.Validate()
		if ok && err != nil {
			t.Errorf("%q refused: %v", url, err)
		}
		if !ok && (err == nil || !strings.Contains(err.Error(), "OIDC_ENTRA_GRAPH_URL")) {
			t.Errorf("%q: want the OIDC_ENTRA_GRAPH_URL refusal, got %v", url, err)
		}
	}
	off := oidcOK()
	off.OIDC.EntraGroups = EntraGroupsConfig{GraphURL: "not a url"}
	if err := off.Validate(); err != nil {
		t.Errorf("an address is not checked while the read is off: %v", err)
	}
}

func TestEntraGroupsDefaults(t *testing.T) {
	t.Setenv("OIDC_ENTRA_GROUPS_ENABLED", "")
	t.Setenv("OIDC_ENTRA_GRAPH_URL", "")
	t.Setenv("OIDC_ENTRA_SECURITY_GROUPS_ONLY", "")
	got := Load().OIDC.EntraGroups
	if got != (EntraGroupsConfig{Enabled: false, GraphURL: "https://graph.microsoft.com", SecurityGroupsOnly: true}) {
		t.Fatalf("defaults %+v", got)
	}
}
