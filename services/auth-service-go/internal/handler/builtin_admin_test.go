package handler

import (
	"testing"

	"github.com/junginho0901/kubeast/services/auth-service-go/internal/config"
	"github.com/junginho0901/kubeast/services/auth-service-go/internal/model"
)

func offConfig() config.Config {
	return config.Config{DefaultAdminEmail: "admin", DefaultAdminEnabled: "false", PasswordLogin: "on", PasswordHashIterations: 1000}
}

// The turned-off admin's refusal costs the one hash check a wrong password costs; another account costs none here.
func TestTheTurnedOffAdminSpendsAHashCheck(t *testing.T) {
	checks := 0
	h := &AuthHandler{cfg: offConfig(), verify: func(string, string) bool { checks++; return false }}
	if !h.refusesTurnedOffAdmin("x", &model.User{Email: "admin"}) || checks != 1 {
		t.Fatalf("refused with %d hash checks, want 1", checks)
	}
	if h.refusesTurnedOffAdmin("x", &model.User{Email: "Admin"}) || checks != 1 {
		t.Fatalf("an address in other letters is another account (%d checks)", checks)
	}
	h.cfg.DefaultAdminEnabled = "true"
	if h.refusesTurnedOffAdmin("x", &model.User{Email: "admin"}) {
		t.Fatal("refused while the account is on")
	}
}

func TestTheAdminRuleFollowsTheSignInSettings(t *testing.T) {
	cfg := offConfig()
	cfg.DefaultAdminEnabled = "true"
	if AdminRule(cfg) != nil {
		t.Fatal("no rule while the account is on")
	}
	cfg = offConfig()
	cfg.OIDC.IssuerURL = "https://id.example.com"
	if rule := AdminRule(cfg); rule == nil || !rule.PasswordLogin || rule.SSOIssuer != "" || rule.BuiltinEmail != "admin" {
		t.Fatalf("single sign-on off: %+v", rule)
	}
	cfg.OIDC.Enabled, cfg.PasswordLogin = true, "off"
	if rule := AdminRule(cfg); rule.PasswordLogin || rule.SSOIssuer != "https://id.example.com" {
		t.Fatalf("single sign-on alone: %+v", rule)
	}
}

func TestWhichPermissionsMakeAnAdmin(t *testing.T) {
	rule := AdminRule(offConfig())
	for perm, want := range map[string]bool{
		"*": true, "admin.*": true, "admin.users.*": true, "admin.users.update": true,
		"admin.users.read": false, "admin.roles.*": false, "resource.*.read": false, "*.users.update": false,
	} {
		if got := rule.Grants([]string{perm}); got != want {
			t.Errorf("%s: %v, want %v", perm, got, want)
		}
	}
}
