package main

import (
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"testing"
	"time"

	"github.com/junginho0901/kubeast/services/auth-service-go/internal/config"
)

const (
	endsSignIn = "INSERT INTO ended_sign_ins"
	notRecent  = "/reauth?error=reauth_not_recent"
)

var aliceClaims = map[string]any{"email": "alice@example.com"}

// sessionOf is a session of the stored account "stored" whose sign-in began at began, with the role and key given.
func sessionOf(t *testing.T, p *linkProvider, role string, began time.Time) string {
	t.Helper()
	tok, err := p.mgr.CreateSessionToken("stored", "alice@example.com", role, nil, nil, nil, 0, began, time.Time{})
	if err != nil {
		t.Fatal(err)
	}
	return tok
}

// loginFrom starts a sign-in from a browser holding session ("" = none).
func loginFrom(t *testing.T, p *linkProvider, session, query string) *httptest.ResponseRecorder {
	t.Helper()
	req := httptest.NewRequest(http.MethodGet, "/oidc/login?"+query, nil)
	if session != "" {
		req.AddCookie(&http.Cookie{Name: "kubeast.token", Value: session})
	}
	w := httptest.NewRecorder()
	p.router.ServeHTTP(w, req)
	return w
}

// callback comes back from the provider to the sign-in login started, with claims, or with its error.
func callback(t *testing.T, p *linkProvider, login *httptest.ResponseRecorder, claims map[string]any, providerError string) *httptest.ResponseRecorder {
	t.Helper()
	to, err := url.Parse(login.Header().Get("Location"))
	if err != nil {
		t.Fatal(err)
	}
	p.nonce, p.claims = to.Query().Get("nonce"), claims
	query := url.Values{"code": {"not-a-real-code"}, "state": {to.Query().Get("state")}}
	if providerError != "" {
		query.Set("error", providerError)
	}
	req := httptest.NewRequest(http.MethodGet, "/oidc/callback?"+query.Encode(), nil)
	for _, c := range login.Result().Cookies() {
		req.AddCookie(c)
	}
	w := httptest.NewRecorder()
	p.router.ServeHTTP(w, req)
	return w
}

// reauth asks alice again from a session that began an hour ago and comes back with claims.
func reauth(t *testing.T, p *linkProvider, claims map[string]any) *httptest.ResponseRecorder {
	t.Helper()
	login := loginFrom(t, p, sessionOf(t, p, "Member", time.Now().Add(-time.Hour)), "reauth=1&next=/reauth")
	return callback(t, p, login, claims, "")
}

func reauthProvider(t *testing.T, cfg config.Config, settings func(*config.OIDCConfig), rules ...pgRule) *linkProvider {
	t.Helper()
	cfg.RecentSignInMinutes = 15
	return startLinkProviderWith(t, settings, cfg, append(rules, storedLinkAccount("alice@example.com", "oidc", "Member"))...)
}

func promptLogin(c *config.OIDCConfig) { c.ReauthPrompt = "login" }

func TestAReauthAsksTheProviderToAskAgain(t *testing.T) {
	for prompt, want := range map[string]string{"login": "login", "select_account": "select_account", "": ""} {
		p := reauthProvider(t, config.Config{}, func(c *config.OIDCConfig) { c.ReauthPrompt = prompt })
		to, err := url.Parse(loginFrom(t, p, sessionOf(t, p, "Member", time.Now()), "reauth=1").Header().Get("Location"))
		if err != nil {
			t.Fatal(err)
		}
		if to.Query().Get("max_age") != "60" || to.Query().Get("prompt") != want || to.Query().Has("prompt") != (want != "") {
			t.Errorf("%q: %s", prompt, to.RawQuery)
		}
	}
}

func TestReauthWithoutALiveSessionIsAnOrdinarySignIn(t *testing.T) {
	old := time.Now().Add(-9 * time.Hour)
	ended := time.Now().Add(-time.Minute)
	for name, c := range map[string]struct {
		session func(*linkProvider) string
		rules   []pgRule
	}{
		"no session":          {session: func(*linkProvider) string { return "" }},
		"an ended one":        {session: func(p *linkProvider) string { return sessionOf(t, p, "Member", ended) }, rules: []pgRule{sessionState(0, ended.Unix())}},
		"a revoked one":       {session: func(p *linkProvider) string { return sessionOf(t, p, "Member", ended) }, rules: []pgRule{sessionState(1)}},
		"a pending account's": {session: func(p *linkProvider) string { return sessionOf(t, p, "Pending", ended) }},
		"past its lifetime":   {session: func(p *linkProvider) string { return sessionOf(t, p, "Member", old) }},
		"an API key's": {session: func(p *linkProvider) string {
			tok, err := p.mgr.CreateAPIKeyToken("stored", "alice@example.com", "Member", nil, nil, nil, 0, "key-1")
			if err != nil {
				t.Fatal(err)
			}
			return tok
		}},
		"the investigator's": {session: func(p *linkProvider) string {
			tok, err := p.mgr.CreateInvestigatorToken("c", "", []string{readPerm}, time.Minute)
			if err != nil {
				t.Fatal(err)
			}
			return tok
		}},
	} {
		t.Run(name, func(t *testing.T) {
			p := reauthProvider(t, config.Config{SessionAbsoluteHours: 8}, promptLogin, c.rules...)
			login := loginFrom(t, p, c.session(p), "reauth=1&next=/")
			to, err := url.Parse(login.Header().Get("Location"))
			if err != nil {
				t.Fatal(err)
			}
			if to.Query().Has("prompt") || to.Query().Has("max_age") {
				t.Errorf("asked again: %s", to.RawQuery)
			}
			if _, written := cookieClaims(t, callback(t, p, login, aliceClaims, ""))["proved_at"]; written {
				t.Error("a sign-in without auth_time proves nothing")
			}
		})
	}
}

// The provider was asked to sign the person in again: without an auth_time at all, it did.
func TestAReauthWithoutAuthTimeIsProofOfNow(t *testing.T) {
	p := reauthProvider(t, config.Config{}, promptLogin)
	w := reauth(t, p, aliceClaims)
	if w.Header().Get("Location") != "/reauth" && w.Header().Get("Location") != "/" {
		t.Fatalf("sent to %q", w.Header().Get("Location"))
	}
	if !nowClaim(cookieClaims(t, w), "proved_at") {
		t.Error("proved_at")
	}
	rows := p.store.successes("user.login.success")
	if len(rows) != 1 || !strings.Contains(string(rows[0].After), `"provider_auth_time":"not_sent"`) || !strings.Contains(string(rows[0].After), `"reauth":true`) {
		t.Errorf("rows %+v", rows)
	}
	if !p.db.ran(endsSignIn) {
		t.Error("the earlier sign-in is ended")
	}
}

// An old or unreadable auth_time leaves the session, and what it has open, as it is.
func TestAReauthTheProviderDidNotAskForKeepsTheSession(t *testing.T) {
	for name, at := range map[string]any{"old": time.Now().Add(-time.Hour).Unix(), "null": nil, "a string": "1700000000", "zero": 0} {
		p := reauthProvider(t, config.Config{}, promptLogin)
		w := reauth(t, p, map[string]any{"email": "alice@example.com", "auth_time": at})
		if w.Header().Get("Location") != notRecent || setsASession(w) || p.db.ran(endsSignIn) {
			t.Errorf("%s: sent to %q", name, w.Header().Get("Location"))
		}
	}
}

func TestAReauthOfAnotherAccountWritesNothing(t *testing.T) {
	p := reauthProvider(t, config.Config{}, promptLogin)
	tok, err := p.mgr.CreateSessionToken("someone-else", "other@example.com", "Member", nil, nil, nil, 0, time.Now().Add(-time.Hour), time.Time{})
	if err != nil {
		t.Fatal(err)
	}
	w := callback(t, p, loginFrom(t, p, tok, "reauth=1"), aliceClaims, "")
	if w.Header().Get("Location") != "/reauth?error=reauth_other_account" || setsASession(w) {
		t.Fatalf("sent to %q", w.Header().Get("Location"))
	}
	for _, write := range []string{"UPDATE auth_users", "INSERT INTO auth_users", "INSERT INTO user_cluster_roles", "auth_user_teams", endsSignIn} {
		if p.db.ran(write) {
			t.Errorf("wrote %q", write)
		}
	}
}

func TestAReauthWhoseEarlierSignInCannotBeEndedGivesNoSession(t *testing.T) {
	p := reauthProvider(t, config.Config{}, promptLogin)
	p.db.failOn(endsSignIn)
	w := reauth(t, p, aliceClaims)
	if w.Header().Get("Location") != "/reauth?error=reauth_not_stored" || setsASession(w) {
		t.Fatalf("sent to %q", w.Header().Get("Location"))
	}
}

// Ending the sign-in of the same second would end the new one. The two have to fall into one second, so the run is
// repeated until they did.
func TestAReauthInTheSameSecondEndsNothing(t *testing.T) {
	for try := 0; try < 5; try++ {
		p := reauthProvider(t, config.Config{}, promptLogin)
		time.Sleep(time.Until(time.Now().Truncate(time.Second).Add(time.Second)))
		began := time.Now()
		w := callback(t, p, loginFrom(t, p, sessionOf(t, p, "Member", began), "reauth=1"), aliceClaims, "")
		if at, _ := cookieClaims(t, w)["auth_time"].(float64); int64(at) != began.Unix() {
			continue
		}
		if p.db.ran(endsSignIn) {
			t.Error("the new sign-in was ended")
		}
		return
	}
	t.Fatal("the two sign-ins never fell into one second")
}

func TestAFailedReauthGoesBackToReauth(t *testing.T) {
	live := func(p *linkProvider) string { return sessionOf(t, p, "Member", time.Now().Add(-time.Hour)) }
	t.Run("the provider cancels", func(t *testing.T) {
		p := reauthProvider(t, config.Config{}, promptLogin)
		w := callback(t, p, loginFrom(t, p, live(p), "reauth=1"), aliceClaims, "access_denied")
		if got := w.Header().Get("Location"); got != "/reauth?error=oidc_denied" {
			t.Errorf("sent to %q", got)
		}
		if rows := p.store.failures("user.login.failed"); len(rows) != 1 || !strings.Contains(string(rows[0].After), `"reauth":true`) {
			t.Errorf("rows %+v", rows)
		}
	})
	t.Run("the domain is refused", func(t *testing.T) {
		p := reauthProvider(t, config.Config{}, func(c *config.OIDCConfig) { c.AllowedDomains = []string{"elsewhere.example"} })
		if got := reauth(t, p, aliceClaims).Header().Get("Location"); got != "/reauth?error=oidc_domain" {
			t.Errorf("sent to %q", got)
		}
	})
	t.Run("the built-in admin is off", func(t *testing.T) {
		p := reauthProvider(t, config.Config{DefaultAdminEnabled: "false", DefaultAdminEmail: "alice@example.com"}, promptLogin)
		if got := reauth(t, p, aliceClaims).Header().Get("Location"); got != "/reauth?error=oidc_account_off" {
			t.Errorf("sent to %q", got)
		}
	})
	t.Run("the provider cannot be read at the start", func(t *testing.T) {
		p := reauthProvider(t, config.Config{}, promptLogin)
		session := live(p)
		p.srv.Close()
		if got := loginFrom(t, p, session, "reauth=1").Header().Get("Location"); got != "/reauth?error=oidc_provider" {
			t.Errorf("sent to %q", got)
		}
	})
	t.Run("no state cookie", func(t *testing.T) {
		p := reauthProvider(t, config.Config{}, promptLogin)
		w := httptest.NewRecorder()
		p.router.ServeHTTP(w, httptest.NewRequest(http.MethodGet, "/oidc/callback?code=c&state=s", nil))
		if got := w.Header().Get("Location"); got != "/login?error=oidc_state" {
			t.Errorf("sent to %q", got)
		}
	})
}

// The state cookie stays within what a browser keeps.
func TestALongReturnAddressIsNotKept(t *testing.T) {
	p := reauthProvider(t, config.Config{}, promptLogin)
	login := loginFrom(t, p, "", "next=/"+strings.Repeat("a", 2000))
	if got := callback(t, p, login, aliceClaims, "").Header().Get("Location"); got != "/" {
		t.Errorf("sent to %d bytes", len(got))
	}
	login = loginFrom(t, p, sessionOf(t, p, "Member", time.Now()), "reauth=1&next=/"+strings.Repeat("a", 1999))
	for _, c := range login.Result().Cookies() {
		if size := len(c.String()); size > 4096 {
			t.Errorf("the state cookie is %d bytes", size)
		}
	}
}

// The state cookie stays within what a browser keeps: an address that fits comes back whole, and one that would grow
// past it is given up for "/", never cut.
func TestTheStateCookieStaysWithinWhatABrowserKeeps(t *testing.T) {
	const head = "/oauth/consent?state="
	for name, c := range map[string]struct {
		unit string
		kept bool
	}{
		"ampersands": {"&", true},
		"Korean":     {"한", true},
		"percents":   {"%41", true},
		"quotes":     {`"`, false},
	} {
		next := head + strings.Repeat(c.unit, (2000-len(head))/len(c.unit))
		p := reauthProvider(t, config.Config{}, promptLogin)
		login := loginFrom(t, p, sessionOf(t, p, "Member", time.Now()), "reauth=1&next="+url.QueryEscape(next))
		for _, cookie := range login.Result().Cookies() {
			if size := len(cookie.Name) + len(cookie.Value); size > 4096 {
				t.Errorf("%s: the state cookie is %d bytes", name, size)
			}
		}
		got := callback(t, p, login, aliceClaims, "").Header().Get("Location")
		// the redirect writes what is not ASCII as %XX
		if name == "Korean" {
			got, _ = url.PathUnescape(got)
		}
		want := next
		if !c.kept {
			want = "/"
		}
		if got != want {
			t.Errorf("%s: sent to %d bytes, starting %.40q", name, len(got), got)
		}
	}
}
