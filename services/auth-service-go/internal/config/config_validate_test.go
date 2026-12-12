package config

import (
	"errors"
	"strings"
	"testing"

	"github.com/junginho0901/kubeast/services/pkg/internalauth"
)

func oidcOK() Config {
	return Config{
		PasswordLogin: "admin-only",
		OIDC: OIDCConfig{
			Enabled: true, IssuerURL: "https://idp.example", ClientID: "c", ClientSecret: "s",
			RedirectURL: "https://app.example/api/v1/auth/oidc/callback",
			RoleMapping: map[string]string{"kubeast-admins": "Admin", "engineering": "Member", "dba": "DBA"},
			DefaultRole: "Pending", ClusterGroupPrefix: "kubeast:cluster:",
		},
	}
}

func TestValidate(t *testing.T) {
	if err := oidcOK().Validate(); err != nil {
		t.Fatalf("valid config rejected: %v", err)
	}
	off := Config{PasswordLogin: "on"}
	if err := off.Validate(); err != nil {
		t.Fatalf("OIDC off needs nothing else: %v", err)
	}

	bad := oidcOK()
	bad.PasswordLogin = "yes"
	if err := bad.Validate(); err == nil || !strings.Contains(err.Error(), "PASSWORD_LOGIN") {
		t.Fatalf("PASSWORD_LOGIN value must be checked: %v", err)
	}

	bad = oidcOK()
	bad.OIDC.ClientSecret = ""
	if err := bad.Validate(); err == nil || !strings.Contains(err.Error(), "OIDC_CLIENT_SECRET") {
		t.Fatalf("missing secret must be reported: %v", err)
	}

	bad = oidcOK()
	bad.OIDC.RoleMapping["sre"] = "Write"
	if err := bad.Validate(); err == nil || !strings.Contains(err.Error(), "kubeast:cluster:<cluster-id>:Write") {
		t.Fatalf("global Write mapping must be rejected with the cluster-group hint: %v", err)
	}

	bad = oidcOK()
	bad.OIDC.DefaultRole = "Read"
	if err := bad.Validate(); err == nil || !strings.Contains(err.Error(), "OIDC_DEFAULT_ROLE") {
		t.Fatalf("global Read default must be rejected: %v", err)
	}

	bad = oidcOK()
	bad.OIDC.ClusterGroupMapping = map[string]string{"team@example.com": "Write"}
	if err := bad.Validate(); err == nil || !strings.Contains(err.Error(), "<cluster-id>:<role>") {
		t.Fatalf("a cluster group mapping without a cluster must be rejected: %v", err)
	}

	bad = oidcOK()
	bad.OIDC.GoogleGroups = GoogleGroupsConfig{Enabled: true}
	if err := bad.Validate(); err == nil || !strings.Contains(err.Error(), "OIDC_GOOGLE_GROUPS_CREDENTIALS") {
		t.Fatalf("the Google group lookup needs a credential file: %v", err)
	}
	good := oidcOK()
	good.OIDC.ClusterGroupMapping = map[string]string{"team@example.com": "self:Write"}
	good.OIDC.GoogleGroups = GoogleGroupsConfig{Enabled: true, CredentialsFile: "/etc/kubeast/google/credentials.json"}
	if err := good.Validate(); err != nil {
		t.Fatalf("valid Google group settings rejected: %v", err)
	}
}

func TestValidateTakesTheOAuthIssuerOverHTTPSOrOnLoopback(t *testing.T) {
	for issuer, ok := range map[string]bool{
		"https://kubeast.example.com":      true,
		"http://localhost:8000":            true,
		"http://127.0.0.1:8000":            true,
		"http://[::1]:8000":                true,
		"http://kubeast.example.com":       false,
		"http://localhost.example.com":     false,
		"https://kubeast.example.com/path": false,
		"kubeast.example.com":              false,
	} {
		c := Config{PasswordLogin: "on", OAuth: OAuthConfig{Enabled: true, Issuer: issuer}}
		if err := c.Validate(); (err == nil) != ok {
			t.Errorf("%s: want ok=%v, got %v", issuer, ok, err)
		}
	}
}

func TestValidateRefusesAnInternalTokenUnder32Bytes(t *testing.T) {
	short := Config{PasswordLogin: "on", InternalAPIToken: strings.Repeat("t", 31)}
	err := short.Validate()
	if !errors.Is(err, internalauth.ErrSecretTooShort) || !strings.Contains(err.Error(), "INTERNAL_API_TOKEN is 31 bytes") {
		t.Fatalf("a 31-byte INTERNAL_API_TOKEN must stop the start: %v", err)
	}
	for _, token := range []string{strings.Repeat("t", 32), strings.Repeat("t", 40), ""} {
		if err := (Config{PasswordLogin: "on", InternalAPIToken: token}).Validate(); err != nil {
			t.Errorf("a %d-byte INTERNAL_API_TOKEN: %v", len(token), err)
		}
	}
}
