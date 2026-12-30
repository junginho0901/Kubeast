package config

import (
	"os"
	"strings"
	"testing"
)

func TestValidateTakesRecentSignInMinutesFrom0To1440(t *testing.T) {
	for minutes, ok := range map[int]bool{-1: false, 0: true, 15: true, 1440: true, 1441: false} {
		cfg := Config{PasswordLogin: "on", RecentSignInMinutes: minutes}
		err := cfg.Validate()
		refused := err != nil && strings.Contains(err.Error(), "RECENT_SIGN_IN_MINUTES")
		if refused == ok {
			t.Errorf("%d: %v", minutes, err)
		}
	}
}

func TestRecentSignInMinutesIs15Unset(t *testing.T) {
	t.Setenv("RECENT_SIGN_IN_MINUTES", "")
	if got := Load().RecentSignInMinutes; got != 15 {
		t.Errorf("%d", got)
	}
}

func TestValidateTakesTheReauthPrompts(t *testing.T) {
	for prompt, ok := range map[string]bool{"auto": true, "login": true, "select_account": true, "": true, "none": false, "consent": false} {
		cfg := Config{PasswordLogin: "on", OIDC: OIDCConfig{Enabled: true, ReauthPrompt: prompt}}
		err := cfg.Validate()
		refused := err != nil && strings.Contains(err.Error(), "OIDC_REAUTH_PROMPT")
		if refused == ok {
			t.Errorf("%q: %v", prompt, err)
		}
	}
}

func TestAReauthPromptSetEmptyStaysEmpty(t *testing.T) {
	t.Setenv("OIDC_REAUTH_PROMPT", "")
	if got := Load().OIDC.ReauthPrompt; got != "" {
		t.Errorf("%q", got)
	}
}

func TestAReauthPromptNobodyChoseIsAuto(t *testing.T) {
	old, set := os.LookupEnv("OIDC_REAUTH_PROMPT")
	os.Unsetenv("OIDC_REAUTH_PROMPT")
	t.Cleanup(func() {
		if set {
			os.Setenv("OIDC_REAUTH_PROMPT", old)
		}
	})
	if got := Load().OIDC.ReauthPrompt; got != ReauthPromptAuto {
		t.Errorf("%q", got)
	}
}
