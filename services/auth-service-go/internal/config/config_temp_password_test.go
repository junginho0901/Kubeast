package config

import (
	"strings"
	"testing"
)

func TestTheTemporaryPasswordSettings(t *testing.T) {
	for _, c := range []struct {
		change  string
		hours   int
		on      bool
		refused string
	}{
		{"", 72, true, ""},
		{"true", 0, true, ""},
		{"false", 720, false, ""},
		{"yes", 72, true, "DEFAULT_ADMIN_CHANGE_AT_FIRST_SIGN_IN"},
		{"", -1, true, "TEMP_PASSWORD_HOURS"},
		{"", 721, true, "TEMP_PASSWORD_HOURS"},
	} {
		cfg := Config{PasswordLogin: "on", DefaultAdminChangeAtFirstSignIn: c.change, TempPasswordHours: c.hours}
		err := cfg.Validate()
		if (c.refused == "") != (err == nil) || (err != nil && !strings.Contains(err.Error(), c.refused)) {
			t.Errorf("change=%q hours=%d: %v, want %q", c.change, c.hours, err, c.refused)
		}
		if c.refused == "" && cfg.ChangeAtFirstSignIn() != c.on {
			t.Errorf("change=%q: %v", c.change, cfg.ChangeAtFirstSignIn())
		}
	}
}
