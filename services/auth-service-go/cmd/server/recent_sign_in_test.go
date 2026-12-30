package main

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/junginho0901/kubeast/services/auth-service-go/internal/config"
	"github.com/junginho0901/kubeast/services/auth-service-go/internal/handler"
	"github.com/junginho0901/kubeast/services/auth-service-go/internal/model"
	"github.com/junginho0901/kubeast/services/auth-service-go/internal/repository"
	"github.com/junginho0901/kubeast/services/auth-service-go/internal/security"
	"github.com/junginho0901/kubeast/services/pkg/auth"
)

const (
	aKey             = `{"name":"k","expires_in_days":1}`
	refusedForItsAge = "recent_sign_in_required"
)

func asksAfter15(c *config.Config) { c.RecentSignInMinutes = 15 }

// provedToken is a session of "owner" whose person proved who they are ago; a negative ago holds no proof.
func provedToken(t *testing.T, api *authAPI, ago time.Duration) string {
	t.Helper()
	proved := time.Time{}
	if ago >= 0 {
		proved = time.Now().Add(-ago)
	}
	tok, err := api.mgr.CreateSessionToken("owner", "owner@example.com", "Member", auth.PermissionMatrix{"c": {readPerm}}, map[string]string{"c": "Read"}, nil, 0, time.Now().Add(-2*time.Hour), proved)
	if err != nil {
		t.Fatal(err)
	}
	return tok
}

type refusalBody struct {
	Reason         string   `json:"reason"`
	ProvedAt       *string  `json:"proved_at"`
	MaxAgeMinutes  int      `json:"max_age_minutes"`
	Ways           []string `json:"ways"`
	NeedsNewSignIn bool     `json:"needs_new_sign_in"`
}

func recentRefusalOf(t *testing.T, w *httptest.ResponseRecorder) refusalBody {
	t.Helper()
	var body refusalBody
	if err := json.Unmarshal(w.Body.Bytes(), &body); err != nil || w.Code != http.StatusForbidden || body.Reason != refusedForItsAge {
		t.Fatalf("%d %s", w.Code, w.Body.String())
	}
	return body
}

func TestAnAPIKeyAsksForARecentProofBeforeItIsMade(t *testing.T) {
	for name, ago := range map[string]time.Duration{"an old one": 16 * time.Minute, "none": -1} {
		t.Run(name, func(t *testing.T) {
			api := newAuthAPIWith(t, pendingRequest{owner: "requester"}, asksAfter15)
			body := recentRefusalOf(t, api.call(provedToken(t, api, ago), http.MethodPost, "/api-keys", aKey))
			if (body.ProvedAt == nil) != (ago < 0) || body.MaxAgeMinutes != 15 || !slices.Equal(body.Ways, []string{"password"}) || body.NeedsNewSignIn {
				t.Errorf("%+v", body)
			}
			if api.db.ran("INSERT INTO api_keys") {
				t.Error("a key was written")
			}
			if rows := api.store.failures("user.apikey.create"); len(rows) != 1 || rows[0].Error != refusedForItsAge {
				t.Errorf("failure rows %+v", rows)
			}
		})
	}
	api := newAuthAPIWith(t, pendingRequest{owner: "requester"}, asksAfter15)
	if w := api.call(provedToken(t, api, 14*time.Minute), http.MethodPost, "/api-keys", aKey); w.Code != http.StatusCreated {
		t.Fatalf("%d %s", w.Code, w.Body.String())
	}
	if rows := api.store.successes("user.apikey.create"); len(rows) != 1 || !strings.Contains(string(rows[0].After), "proved_at") {
		t.Errorf("the row says when its person proved who they are: %+v", rows)
	}
}

// What is wrong with a request is said first: nobody confirms who they are for a request that cannot pass.
func TestAWrongAPIKeyRequestIsRefusedForWhatIsWrongWithIt(t *testing.T) {
	for name, body := range map[string]string{
		"no name":                `{"name":"","expires_in_days":1}`,
		"a wrong expiry":         `{"name":"k","expires_in_days":0}`,
		"an unreachable cluster": `{"name":"k","expires_in_days":1,"cluster_ids":["elsewhere"]}`,
	} {
		api := newAuthAPIWith(t, pendingRequest{owner: "requester"}, asksAfter15)
		if w := api.call(provedToken(t, api, -1), http.MethodPost, "/api-keys", body); w.Code != http.StatusBadRequest {
			t.Errorf("%s: %d %s", name, w.Code, w.Body.String())
		}
	}
}

func TestWith0MinutesNothingIsAsked(t *testing.T) {
	api := newAuthAPI(t, pendingRequest{owner: "requester"})
	if w := api.call(provedToken(t, api, -1), http.MethodPost, "/api-keys", aKey); w.Code != http.StatusCreated {
		t.Fatalf("%d %s", w.Code, w.Body.String())
	}
}

func TestConsentAsksToAllowAndNotToDeny(t *testing.T) {
	_, api := consentAPI(t, "Write", true)
	repo := repository.New(api.pool)
	h := handler.NewAuthHandler(repo, api.mgr, config.Config{APIKeys: config.APIKeysConfig{Enabled: true, MaxDays: 90}, JWTExpiresMinutes: 5, RecentSignInMinutes: 15}, api.store)
	h.SetOAuth(handler.OAuthServiceFor(repo, consentIssuer, true))

	recentRefusalOf(t, postConsent(h, consentBody(nil)))
	if api.db.ran("INSERT INTO oauth_grants") || api.db.ran("INSERT INTO oauth_codes") {
		t.Error("a grant was written")
	}
	if rows := api.store.failures("user.oauth.consent"); len(rows) != 1 || rows[0].Error != refusedForItsAge {
		t.Errorf("failure rows %+v", rows)
	}
	if w := postConsent(h, consentBody(func(b map[string]any) { b["decision"] = "deny" })); w.Code != http.StatusOK {
		t.Errorf("deny: %d %s", w.Code, w.Body.String())
	}
}

// Only the ways that can work are offered, and signing in again is said only where it would open one.
func TestTheWaysToProveWhoOneIs(t *testing.T) {
	hash, err := security.HashPassword(testPassword, 1000)
	if err != nil {
		t.Fatal(err)
	}
	// account is "owner" with its stored hash, auth_source and last sign-in through the provider.
	account := func(passwordHash, source string, sso any, temporary bool) pgRule {
		rule := pgRule{match: "FROM auth_users u JOIN roles r ON r.id = u.role_id",
			oids: []uint32{textOID, textOID, textOID, textOID, integerOID, textOID, textOID, integerOID, textOID, stampOID, stampOID, stampOID, stampOID, stampOID, booleanOID, stampOID},
			rows: [][]any{{"owner", "Owner", "owner@example.com", nil, 1, "Member", passwordHash, 0, source, pgNow(), pgNow(), nil, nil, nil, "f", sso}}}
		if temporary {
			rule.temp = []any{pgNow(), model.PasswordMark(passwordHash)}
		}
		return rule
	}
	closed := pgRule{match: "SELECT EXISTS (SELECT 1 FROM password_confirm_failures", oids: []uint32{booleanOID}, rows: [][]any{{"t"}}}
	for name, c := range map[string]struct {
		rules      []pgRule
		oidc       bool
		form       string
		ways       []string
		needsAgain bool
	}{
		"a password account":            {[]pgRule{account(hash, "password", nil, false)}, false, "on", []string{"password"}, false},
		"a temporary password":          {[]pgRule{account(hash, "password", nil, true)}, false, "on", []string{}, true},
		"no hash":                       {[]pgRule{account("", "password", nil, false)}, false, "on", []string{}, false},
		"the account's count is closed": {[]pgRule{closed, account(hash, "password", nil, false)}, false, "on", []string{}, true},
		"a closed form":                 {[]pgRule{account(hash, "password", nil, false)}, false, "off", []string{}, false},
		"never through the provider":    {[]pgRule{account(hash, "password", nil, false)}, true, "off", []string{}, true},
		"linked to the provider":        {[]pgRule{account(hash, "password", pgNow(), false)}, true, "on", []string{"password", "oidc"}, false},
		"made by the provider":          {[]pgRule{account("", "oidc", nil, false)}, true, "on", []string{"oidc"}, false},
		"the provider turned off":       {[]pgRule{account("", "oidc", pgNow(), false)}, false, "on", []string{}, false},
	} {
		t.Run(name, func(t *testing.T) {
			api := newAuthAPIWith(t, pendingRequest{owner: "requester"}, func(cfg *config.Config) {
				cfg.RecentSignInMinutes, cfg.PasswordLogin, cfg.OIDC.Enabled = 15, c.form, c.oidc
			}, c.rules...)
			body := recentRefusalOf(t, api.call(provedToken(t, api, -1), http.MethodPost, "/api-keys", aKey))
			if !slices.Equal(body.Ways, c.ways) || body.NeedsNewSignIn != c.needsAgain {
				t.Errorf("ways %v needs_new_sign_in %v, want %v %v", body.Ways, body.NeedsNewSignIn, c.ways, c.needsAgain)
			}
		})
	}
}
