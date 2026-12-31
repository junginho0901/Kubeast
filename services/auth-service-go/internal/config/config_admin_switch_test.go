package config

import (
	"strings"
	"testing"
)

func TestAdminSwitchIsTrueOrFalse(t *testing.T) {
	t.Setenv("DEFAULT_ADMIN_ENABLED", "")
	if c := Load(); c.AdminTurnedOff() {
		t.Fatal("unset must leave the built-in admin on")
	}
	for value, ok := range map[string]bool{"true": true, "false": true, "False": false, "0": false, "off": false} {
		t.Setenv("DEFAULT_ADMIN_ENABLED", value)
		c := Load()
		err := c.Validate()
		if ok != (err == nil) {
			t.Errorf("%q: %v", value, err)
		}
		if c.AdminTurnedOff() != (value == "false") {
			t.Errorf("%q: turned off = %v", value, c.AdminTurnedOff())
		}
	}
}

func TestAdminOffRefusesSettingsThatLeaveNoWayIn(t *testing.T) {
	oidc := OIDCConfig{Enabled: true, IssuerURL: "https://id.example.com", ClientID: "c", ClientSecret: "s", RedirectURL: "https://k.example.com/cb"}
	for _, c := range []struct {
		enabled, login string
		sso            bool
		refused        string
	}{
		{"false", "admin-only", true, "no one who can sign in with a password"},
		{"false", "admin-only", false, "no one who can sign in with a password"},
		{"false", "off", false, "no way to sign in"},
		{"false", "off", true, ""},
		{"false", "on", false, ""},
		{"true", "admin-only", false, ""},
		{"true", "off", false, ""},
	} {
		cfg := Config{DefaultAdminEnabled: c.enabled, PasswordLogin: c.login}
		if c.sso {
			cfg.OIDC = oidc
		}
		err := cfg.Validate()
		if (c.refused == "") != (err == nil) || (err != nil && !strings.Contains(err.Error(), c.refused)) {
			t.Errorf("enabled=%s login=%s sso=%v: %v, want %q", c.enabled, c.login, c.sso, err, c.refused)
		}
	}
}
