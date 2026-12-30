package handler

import (
	"net/url"
	"testing"
	"time"

	"golang.org/x/oauth2"

	"github.com/junginho0901/kubeast/services/auth-service-go/internal/config"
)

// Only the provider's clock measures how long ago it saw the person, so a wrong one changes nothing.
func TestProvidersProofIsMeasuredOnItsOwnClock(t *testing.T) {
	now := time.Unix(1_800_000_000, 0)
	for name, skew := range map[string]time.Duration{"an hour behind": -time.Hour, "right": 0, "an hour ahead": time.Hour} {
		issued := now.Add(skew)
		raw := map[string]any{"auth_time": float64(issued.Add(-10 * time.Minute).Unix())}
		if got := providerProvedAt(raw, issued, now); !got.Equal(now.Add(-10 * time.Minute)) {
			t.Errorf("%s: %v", name, got)
		}
		// iat dated before the authentication counts as now
		raw["auth_time"] = float64(issued.Add(5 * time.Minute).Unix())
		if got := providerProvedAt(raw, issued, now); !got.Equal(now) {
			t.Errorf("%s, early iat: %v", name, got)
		}
	}
}

// An auth_time far after iat is not a time of an authentication: it proves nothing.
func TestAnAuthTimeFarAfterIatIsNotKnown(t *testing.T) {
	now := time.Unix(1_800_000_000, 0)
	for after, want := range map[time.Duration]bool{10 * time.Minute: true, 10*time.Minute + time.Second: false, 1000 * time.Hour: false} {
		raw := map[string]any{"auth_time": float64(now.Add(after).Unix())}
		if got := !providerProvedAt(raw, now, now).IsZero(); got != want {
			t.Errorf("%v after iat: known %v", after, got)
		}
	}
}

// Google takes no prompt=login, so auto asks it for the account; a chosen value is sent as it is.
func TestTheReauthPromptOfAGoogleSignIn(t *testing.T) {
	const google, other = "https://accounts.google.com", "https://sso.example.com/realms/a"
	for _, c := range []struct{ issuer, set, want string }{
		{google, "auto", "select_account"},
		{google + "/", "auto", "select_account"},
		{other, "auto", "login"},
		{google, "login", "login"},
		{other, "select_account", "select_account"},
		{google, "", ""},
	} {
		h := &AuthHandler{cfg: config.Config{OIDC: config.OIDCConfig{IssuerURL: c.issuer, ReauthPrompt: c.set}}}
		to, err := url.Parse((&oauth2.Config{}).AuthCodeURL("s", h.reauthOptions()...))
		if err != nil {
			t.Fatal(err)
		}
		if got := to.Query().Get("prompt"); got != c.want {
			t.Errorf("%s, %q: prompt %q", c.issuer, c.set, got)
		}
	}
}
