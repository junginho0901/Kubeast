package main

import (
	"bytes"
	"log/slog"
	"strings"
	"testing"

	"github.com/junginho0901/kubeast/services/auth-service-go/internal/config"
	"github.com/junginho0901/kubeast/services/auth-service-go/internal/model"
	"github.com/junginho0901/kubeast/services/auth-service-go/internal/security"
)

// weakAdminPasswordLine is the whole warning after its time: the same for every value.
const weakAdminPasswordLine = `level=WARN msg="DEFAULT_ADMIN_PASSWORD does not meet the password rules; sign in with it and change it, or set another value"`

// warnings are the WARN lines of text without their time.
func warnings(text string) []string {
	var out []string
	for _, line := range strings.Split(text, "\n") {
		if at := strings.Index(line, "level=WARN"); at >= 0 {
			out = append(out, line[at:])
		}
	}
	return out
}

// letterForms is s in lower case with the digits and symbols that stand in for letters read as them and everything
// else left out, so a word is found however it was written.
func letterForms(s string) string {
	s = strings.NewReplacer("0", "o", "1", "i", "!", "i", "3", "e", "4", "a", "@", "a", "5", "s", "$", "s", "7", "t").Replace(strings.ToLower(s))
	return strings.Map(func(r rune) rune {
		if (r >= 'a' && r <= 'z') || (r >= '0' && r <= '9') {
			return r
		}
		return -1
	}, s)
}

// One value for each way a rule refuses one, and the product words alone in their other spellings: what the rule says
// of each would tell the value, a part of it or how it compares with the account's address.
var weakAdminPasswords = []struct{ value, email string }{
	{"tiny-pw", "admin"},
	{strings.Repeat("Tulip-moss-", 12), "admin"},
	{"q1w2e3r4t5y6", "admin"},
	{"Administrator", "admin"},
	{"my-Qwerty-lamp-9", "admin"},
	{"Kube-4st-admin-9", "admin"},
	{"auth-service", "admin"},
	{"Session-Service", "admin"},
	{"auth_service", "admin"},
	{"Auth.Service", "admin"},
	{"4uth-service", "admin"},
	{"@uth $erv1c3", "admin"},
	{"operations-team", "operations-team@example.com"},
	{"Operations-team@example.com", "operations-team@example.com"},
}

// A first admin password the rules refuse leaves one warning, the same line for every value: neither the value nor the
// word or the rule that refused it is in the log in any spelling. One the rules take leaves none.
func TestAWeakFirstAdminPasswordLeavesOneWarningAndAGoodOneNone(t *testing.T) {
	logged := func(value, email string) string {
		var buf bytes.Buffer
		cfg := config.Config{DefaultAdminPassword: value, DefaultAdminEmail: email, PasswordMinLength: 12}
		warnWeakAdminPassword(slog.New(slog.NewTextHandler(&buf, nil)), cfg, nil)
		return buf.String()
	}
	for _, c := range weakAdminPasswords {
		rule := security.ValidatePassword(c.value, c.email, 12)
		if rule == nil {
			t.Fatalf("%q passes the rules; the case needs one they refuse", c.value)
		}
		text := logged(c.value, c.email)
		if got := warnings(text); len(got) != 1 || got[0] != weakAdminPasswordLine || strings.Count(text, "\n") != 1 {
			t.Errorf("%q: %q, want only the line every value leaves", c.value, text)
		}
		plain := letterForms(text)
		for _, held := range []string{c.value, rule.Error(), "kubeast", "auth-service", "session-service"} {
			if strings.Contains(plain, letterForms(held)) {
				t.Errorf("%q: the log holds %q: %s", c.value, held, text)
			}
		}
	}
	// the built-in placeholder has a line of its own at start (bootstrapUsers)
	for _, value := range []string{"tulip-moss-lamp-9", "KhHAm7GGGvXiT9ysnOiV", "change-me-do-not-use-in-prod"} {
		if text := logged(value, "admin"); text != "" {
			t.Errorf("%q: %q, want nothing", value, text)
		}
	}
}

// At the starts after the first the line is there while the account still opens with that value, and gone once its
// password was changed, whatever the Secret still holds.
func TestAFirstAdminPasswordChangedSinceLeavesNoWarning(t *testing.T) {
	hash := func(password string) string {
		h, err := security.HashPassword(password, 1000)
		if err != nil {
			t.Fatal(err)
		}
		return h
	}
	const weak = "q1w2e3r4t5y6"
	cfg := config.Config{DefaultAdminPassword: weak, DefaultAdminEmail: "admin", PasswordMinLength: 12}
	for _, c := range []struct {
		name  string
		admin *model.User
		lines int
	}{
		{"no account yet", nil, 1},
		{"the account still opens with it", &model.User{Email: "admin", PasswordHash: hash(weak)}, 1},
		{"its password was changed", &model.User{Email: "admin", PasswordHash: hash("tulip-moss-lamp-9")}, 0},
		{"it has no password (single sign-on made it)", &model.User{Email: "admin"}, 0},
	} {
		var buf bytes.Buffer
		warnWeakAdminPassword(slog.New(slog.NewTextHandler(&buf, nil)), cfg, c.admin)
		if got := warnings(buf.String()); len(got) != c.lines || (c.lines == 1 && got[0] != weakAdminPasswordLine) {
			t.Errorf("%s: %q, want %d of the line", c.name, buf.String(), c.lines)
		}
	}
}

// reset-admin says the same before it goes on to the database (here an address it cannot read, so it stops there).
func TestResetAdminWarnsOfAWeakSecretValueAndGoesOn(t *testing.T) {
	t.Setenv("DATABASE_URL", "postgres://%zz")
	run := func(value, email string) string {
		t.Setenv("DEFAULT_ADMIN_PASSWORD", value)
		t.Setenv("DEFAULT_ADMIN_EMAIL", email)
		var out bytes.Buffer
		if code := runResetAdmin(nil, &out); code != 1 || !strings.Contains(out.String(), "reset-admin: database:") {
			t.Fatalf("%q: exit %d, %s; want it to reach the database and stop there", value, code, out.String())
		}
		return out.String()
	}
	// What follows the warning does not depend on the value, so the output of a value the rules take is the rest of it.
	taken := run("tulip-moss-lamp-9", "admin")
	if got := warnings(taken); len(got) != 0 {
		t.Errorf("a value the rules take: %q, want no warning", got)
	}
	for _, c := range weakAdminPasswords {
		text := run(c.value, c.email)
		if got := warnings(text); len(got) != 1 || got[0] != weakAdminPasswordLine {
			t.Errorf("%q: %q, want the one line", c.value, got)
		}
		if at := strings.Index(text, "\n"); at < 0 || text[at+1:] != taken {
			t.Errorf("%q: the output is %q, want the warning and then %q", c.value, text, taken)
		}
	}
}
