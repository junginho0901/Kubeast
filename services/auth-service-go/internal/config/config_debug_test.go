package config

import (
	"os"
	"testing"
)

// Debug lets the service start on the built-in admin password and makes the
// cookies insecure by default, so it is on only when DEBUG says true.
func TestLoadDebugIsOffUnlessSet(t *testing.T) {
	cases := []struct {
		name      string
		value     string
		unset     bool
		wantDebug bool
	}{
		{name: "unset", unset: true},
		{name: "empty", value: ""},
		{name: "false", value: "false"},
		{name: "not a bool", value: "yes"},
		{name: "true", value: "true", wantDebug: true},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			t.Setenv("COOKIE_SECURE", "")
			t.Setenv("DEBUG", c.value)
			if c.unset {
				os.Unsetenv("DEBUG")
			}
			cfg := Load()
			if cfg.Debug != c.wantDebug {
				t.Fatalf("Debug = %v, want %v", cfg.Debug, c.wantDebug)
			}
			if cfg.CookieSecure == c.wantDebug {
				t.Fatalf("CookieSecure = %v with Debug %v", cfg.CookieSecure, cfg.Debug)
			}
		})
	}
}
