package main

import (
	"bytes"
	"log/slog"
	"strings"
	"testing"

	"github.com/junginho0901/kubeast/services/auth-service-go/internal/config"
)

func warnings(text string) []string {
	var out []string
	for _, line := range strings.Split(text, "\n") {
		if strings.Contains(line, "level=WARN") {
			out = append(out, line)
		}
	}
	return out
}

// A first admin password the rules refuse leaves one warning naming the rule, never the value; one they take leaves
// none.
func TestAWeakFirstAdminPasswordLeavesOneWarningAndAGoodOneNone(t *testing.T) {
	for _, c := range []struct {
		value, reason string
		lines         int
	}{
		{"q1w2e3r4t5y6", "password is too common", 1},
		{"Kube-4st-admin-9", "kubeast", 1},
		{"tiny-pw", "at least 12 characters", 1},
		{"auth-service", "a word the rules refuse", 1}, // the word its rule would name is the whole value
		{"Session-Service", "a word the rules refuse", 1},
		{"tulip-moss-lamp-9", "", 0},
		{"KhHAm7GGGvXiT9ysnOiV", "", 0},
	} {
		var buf bytes.Buffer
		cfg := config.Config{DefaultAdminPassword: c.value, DefaultAdminEmail: "admin", PasswordMinLength: 12}
		warnWeakAdminPassword(slog.New(slog.NewTextHandler(&buf, nil)), cfg)
		lines := warnings(buf.String())
		if len(lines) != c.lines {
			t.Errorf("%q: %d warnings %q, want %d", c.value, len(lines), buf.String(), c.lines)
			continue
		}
		if c.lines == 1 && !strings.Contains(lines[0], c.reason) {
			t.Errorf("%q: %s, want the reason %q", c.value, lines[0], c.reason)
		}
		if strings.Contains(strings.ToLower(buf.String()), strings.ToLower(c.value)) {
			t.Errorf("the value is in the log: %s", buf.String())
		}
	}
}

// reset-admin says the same before it goes on to the database (here an address it cannot read, so it stops there).
func TestResetAdminWarnsOfAWeakSecretValueAndGoesOn(t *testing.T) {
	t.Setenv("DATABASE_URL", "postgres://%zz")
	for _, c := range []struct {
		value string
		lines int
	}{
		{"q1w2e3r4t5y6", 1},
		{"tulip-moss-lamp-9", 0},
	} {
		t.Setenv("DEFAULT_ADMIN_PASSWORD", c.value)
		var out bytes.Buffer
		if code := runResetAdmin(nil, &out); code != 1 || !strings.Contains(out.String(), "reset-admin: database:") {
			t.Fatalf("%q: exit %d, %s; want it to reach the database and stop there", c.value, code, out.String())
		}
		if got := len(warnings(out.String())); got != c.lines {
			t.Errorf("%q: %d warnings in %q, want %d", c.value, got, out.String(), c.lines)
		}
		if strings.Contains(out.String(), c.value) {
			t.Errorf("the value is in the output: %s", out.String())
		}
	}
}
