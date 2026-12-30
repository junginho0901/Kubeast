package repository

import (
	"testing"
	"time"
)

func TestWhichAdminsCount(t *testing.T) {
	now := time.Now().UTC()
	earlier := now.Add(-time.Hour)
	current, old := "https://id.example.com", "https://old.example.com"
	admin := func(mut func(*AdminAccount)) AdminAccount {
		a := AdminAccount{AuthSource: "password", HasPassword: true, Permissions: []string{"*"}}
		if mut != nil {
			mut(&a)
		}
		return a
	}
	provider := func(issuer *string, at *time.Time) func(*AdminAccount) {
		return func(a *AdminAccount) {
			a.AuthSource, a.HasPassword, a.SSOIssuer, a.SSOLoginAt = "oidc", false, issuer, at
		}
	}
	grants := func(p []string) bool { return len(p) > 0 && p[0] == "*" }
	both := AdminRule{PasswordLogin: true, SSOIssuer: current, Grants: grants}
	ssoOnly := AdminRule{SSOIssuer: current, Grants: grants}
	passwordOnly := AdminRule{PasswordLogin: true, Grants: grants}
	for _, c := range []struct {
		name                     string
		rule                     AdminRule
		account                  AdminAccount
		usable, dormant, noWayIn int
	}{
		{"a password account", both, admin(nil), 1, 0, 0},
		{"a password account with the form closed", ssoOnly, admin(nil), 0, 0, 1},
		{"a password account that holds no password", passwordOnly, admin(func(a *AdminAccount) { a.HasPassword = false }), 0, 0, 1},
		{"a password account seen through the provider", ssoOnly, admin(func(a *AdminAccount) { a.SSOIssuer = &current }), 1, 0, 0},
		{"made by the provider, no record left", ssoOnly, admin(provider(nil, nil)), 1, 0, 0},
		{"seen through the provider of before", ssoOnly, admin(provider(&old, &now)), 0, 0, 1},
		{"single sign-on off", passwordOnly, admin(provider(&current, &now)), 0, 0, 1},
		{"dormant", both, admin(func(a *AdminAccount) { a.Dormant = true }), 0, 1, 0},
		{"no admin permission", both, admin(func(a *AdminAccount) { a.Permissions = []string{"admin.audit.read"} }), 0, 0, 0},
		{"a temporary password", both, admin(func(a *AdminAccount) { a.Temporary = true }), 0, 0, 0},
		{"a temporary password, seen through the provider", both, admin(func(a *AdminAccount) { a.Temporary, a.SSOIssuer = true, &current }), 1, 0, 0},
	} {
		n := c.rule.Count([]AdminAccount{c.account})
		if n.Usable != c.usable || n.Dormant != c.dormant || n.NoWayIn != c.noWayIn {
			t.Errorf("%s: %+v, want usable %d dormant %d without a way %d", c.name, n, c.usable, c.dormant, c.noWayIn)
		}
	}
	n := ssoOnly.Count([]AdminAccount{admin(provider(&current, &earlier)), admin(provider(&current, &now)), admin(provider(&old, nil))})
	if n.Usable != 2 || n.Full != 2 || n.LatestSSOLogin == nil || !n.LatestSSOLogin.Equal(now) {
		t.Errorf("newest sign-in: %+v", n)
	}
	if n = both.Count([]AdminAccount{admin(func(a *AdminAccount) { a.Temporary = true })}); n.Temporary != 1 {
		t.Errorf("admins on a temporary password: %+v", n)
	}
	some := AdminRule{PasswordLogin: true, Grants: func([]string) bool { return true }}
	n = some.Count([]AdminAccount{admin(nil), admin(func(a *AdminAccount) { a.Permissions = []string{"admin.users.update"} })})
	if n.Usable != 2 || n.Full != 1 {
		t.Errorf("holders of every permission: %+v", n)
	}
}
