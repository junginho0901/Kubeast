package main

import (
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/golang-jwt/jwt/v5"
	"github.com/junginho0901/kubeast/services/auth-service-go/internal/config"
	"github.com/junginho0901/kubeast/services/auth-service-go/internal/security"
	"github.com/junginho0901/kubeast/services/pkg/auth"
)

const hostCookieName, plainCookieName = "__Host-kubeast.token", "kubeast.token"

// secureAPI is cookieAPI on an https install (COOKIE_SECURE).
func secureAPI(t *testing.T, extra ...pgRule) *authAPI {
	t.Helper()
	return newAuthAPIWith(t, pendingRequest{owner: "requester"}, func(c *config.Config) {
		c.AuthCookieName, c.CookieSecure = plainCookieName, true
	}, extra...)
}

// withCookies answers one request that carries these cookies and no Authorization header.
func (a *authAPI) withCookies(method, path, body, cookies string) *httptest.ResponseRecorder {
	a.t.Helper()
	req := httptest.NewRequest(method, "/api/v1/auth"+path, strings.NewReader(body))
	req.Header.Set("Cookie", cookies)
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set(auth.CSRFHeader, auth.CSRFHeaderValue)
	w := httptest.NewRecorder()
	a.router.ServeHTTP(w, req)
	return w
}

// cookieLines names the cookies an answer sets and, after "clear ", removes.
func cookieLines(w *httptest.ResponseRecorder) []string {
	var out []string
	for _, c := range w.Result().Cookies() {
		if c.MaxAge < 0 {
			out = append(out, "clear "+c.Name)
		} else {
			out = append(out, c.Name)
		}
	}
	return out
}

// beforeUpgrade is owner's token as the release before issued it: no Kubeast-Token-Use in its header.
func (a *authAPI) beforeUpgrade() string {
	a.t.Helper()
	old := *a.mgr
	old.HostCookie = false
	tok, err := old.CreateToken("owner", "owner@example.com", "Member", auth.PermissionMatrix{"c": {readPerm}}, map[string]string{"c": "Read"}, nil, 0)
	if err != nil {
		a.t.Fatal(err)
	}
	return tok
}

func TestASecureInstallSignsInUnderTheHostName(t *testing.T) {
	hash, err := security.HashPassword(testPassword, 1000)
	if err != nil {
		t.Fatal(err)
	}
	const email = "someone@example.com"
	api := secureAPI(t, storedAccount(email, "Member", hash))
	login := api.raw("", http.MethodPost, "/api/v1/auth/login", jsonBody(t, map[string]string{"email": email, "password": testPassword}))
	if got := cookieLines(login); login.Code != http.StatusOK || !slices.Equal(got, []string{hostCookieName, "clear " + plainCookieName}) {
		t.Fatalf("sign-in: %d, cookies %v", login.Code, got)
	}
	for _, c := range login.Result().Cookies() {
		if !c.Secure || c.Path != "/" || c.Domain != "" {
			t.Errorf("%s: Secure %v, Path %q, Domain %q", c.Name, c.Secure, c.Path, c.Domain)
		}
	}
}

// An http install is as it was: one cookie, the plain name, a token with no header field.
func TestAPlainHTTPInstallKeepsThePlainName(t *testing.T) {
	hash, err := security.HashPassword(testPassword, 1000)
	if err != nil {
		t.Fatal(err)
	}
	const email = "someone@example.com"
	api := cookieAPI(t, storedAccount(email, "Member", hash))
	login := api.raw("", http.MethodPost, "/api/v1/auth/login", jsonBody(t, map[string]string{"email": email, "password": testPassword}))
	if got := cookieLines(login); login.Code != http.StatusOK || !slices.Equal(got, []string{plainCookieName}) {
		t.Fatalf("sign-in: %d, cookies %v", login.Code, got)
	}
	if token := api.sessionToken(); api.withCookies(http.MethodGet, "/me", "", plainCookieName+"="+token).Code != http.StatusOK {
		t.Error("the plain cookie does not sign in")
	}
}

func TestARefreshMovesTheBrowserToTheHostName(t *testing.T) {
	api := secureAPI(t)
	old, current := api.beforeUpgrade(), api.sessionToken()
	for _, c := range []struct {
		about, cookies string
		want           []string
	}{
		{"signed in before the upgrade: the plain cookie stays for the old pods", plainCookieName + "=" + old, []string{hostCookieName}},
		{"the second refresh removes it", plainCookieName + "=" + old + "; " + hostCookieName + "=" + current, []string{hostCookieName, "clear " + plainCookieName}},
		{"nothing to remove", hostCookieName + "=" + current, []string{hostCookieName}},
	} {
		w := api.withCookies(http.MethodPost, "/refresh", "", c.cookies)
		if got := cookieLines(w); w.Code != http.StatusOK || !slices.Equal(got, c.want) {
			t.Errorf("%s: %d, cookies %v, want %v", c.about, w.Code, got, c.want)
		}
	}
}

func TestCookiesASecureInstallDoesNotTake(t *testing.T) {
	api := secureAPI(t)
	session, key := api.sessionToken(), api.keyToken()
	investigator, err := api.mgr.CreateInvestigatorToken("c", "", []string{readPerm}, time.Minute)
	if err != nil {
		t.Fatal(err)
	}
	grant, err := api.mgr.CreateAPIKeyToken("owner", "owner@example.com", "Member", nil, nil, nil, 0, "oauth:g1")
	if err != nil {
		t.Fatal(err)
	}
	expired := expiredSignInAt(t, api.mgr, time.Now().Add(-time.Hour))
	for about, cookies := range map[string]string{
		"a token issued since the upgrade, planted under the plain name": plainCookieName + "=" + session,
		"an API key's token, plain":                                      plainCookieName + "=" + key,
		"an API key's token, __Host-":                                    hostCookieName + "=" + key,
		"the investigator's token, plain":                                plainCookieName + "=" + investigator,
		"the investigator's token, __Host-":                              hostCookieName + "=" + investigator,
		"an OAuth grant's token, plain":                                  plainCookieName + "=" + grant,
		"an OAuth grant's token, __Host-":                                hostCookieName + "=" + grant,
		"an expired __Host- and a live plain":                            hostCookieName + "=" + expired + "; " + plainCookieName + "=" + api.beforeUpgrade(),
		"two __Host- cookies":                                            hostCookieName + "=" + session + "; " + hostCookieName + "=" + session,
	} {
		if w := api.withCookies(http.MethodGet, "/me", "", cookies); w.Code != http.StatusUnauthorized {
			t.Errorf("%s: %d, want 401", about, w.Code)
		}
	}
	// the person's own cookie is used whatever is planted beside it
	if w := api.withCookies(http.MethodGet, "/me", "", plainCookieName+"="+key+"; "+hostCookieName+"="+session); w.Code != http.StatusOK {
		t.Errorf("the __Host- cookie beside a planted one: %d", w.Code)
	}
	// the Authorization header takes them as before
	for about, token := range map[string]string{"a session token": session, "an API key's token": key} {
		if w := api.call(token, http.MethodGet, "/me", ""); w.Code != http.StatusOK {
			t.Errorf("%s as Bearer: %d", about, w.Code)
		}
	}
}

func TestSigningOutRemovesBothNames(t *testing.T) {
	api := secureAPI(t)
	w := api.withCookies(http.MethodPost, "/logout", "", hostCookieName+"="+api.sessionToken())
	if got := cookieLines(w); w.Code != http.StatusOK || !slices.Equal(got, []string{"clear " + hostCookieName, "clear " + plainCookieName}) {
		t.Fatalf("logout: %d, cookies %v", w.Code, got)
	}
	for _, c := range w.Result().Cookies() {
		if !c.Secure || c.Path != "/" {
			t.Errorf("%s: Secure %v, Path %q; a browser drops the line otherwise", c.Name, c.Secure, c.Path)
		}
	}
	if !api.db.ran("INSERT INTO ended_sign_ins") {
		t.Error("the __Host- cookie's sign-in did not end")
	}
	// a planted token ends nobody's sign-in
	other := secureAPI(t)
	other.withCookies(http.MethodPost, "/logout", "", plainCookieName+"="+other.sessionToken())
	if other.db.ran("ended_sign_ins") {
		t.Error("a cookie that signs nobody in ended a sign-in")
	}
}

// TestSingleSignOnOnASecureInstall walks the login and the callback with COOKIE_SECURE: the state cookie and the
// session cookie are both written under their __Host- names, and the session cookie under the plain name is removed.
func TestSingleSignOnOnASecureInstall(t *testing.T) {
	p := startLinkProviderWith(t, nil, config.Config{CookieSecure: true},
		storedLinkAccount("alice@example.com", "oidc", "Member"),
		sessionState(0),
		pgRule{match: "SELECT token_version FROM auth_users", oids: []uint32{integerOID}, rows: [][]any{{0}}},
		pgRule{match: "FROM roles WHERE name",
			oids: []uint32{integerOID, textOID, textOID, booleanOID, stampOID, stampOID},
			rows: [][]any{{roleMember, "Member", "", "t", pgNow(), pgNow()}}},
	)
	login := httptest.NewRecorder()
	p.router.ServeHTTP(login, httptest.NewRequest(http.MethodGet, "/oidc/login?next=/", nil))
	started := login.Result().Cookies()
	if login.Code != http.StatusFound || len(started) != 1 {
		t.Fatalf("login: %d, %d cookies, want 302 and one", login.Code, len(started))
	}
	if c := started[0]; c.Name != "__Host-kubeast.oidc" || !c.Secure || c.Path != "/" || c.Domain != "" {
		t.Errorf("state cookie %s Secure=%v Path=%s Domain=%q", c.Name, c.Secure, c.Path, c.Domain)
	}
	to, err := url.Parse(login.Header().Get("Location"))
	if err != nil {
		t.Fatal(err)
	}
	p.nonce, p.claims = to.Query().Get("nonce"), map[string]any{"email": "alice@example.com"}
	req := httptest.NewRequest(http.MethodGet, "/oidc/callback?code=not-a-real-code&state="+url.QueryEscape(to.Query().Get("state")), nil)
	req.AddCookie(started[0])
	w := httptest.NewRecorder()
	p.router.ServeHTTP(w, req)
	if w.Code != http.StatusFound || w.Header().Get("Location") != "/" {
		t.Fatalf("callback: %d to %q", w.Code, w.Header().Get("Location"))
	}
	session, removed := false, false
	for _, c := range w.Result().Cookies() {
		switch c.Name {
		case hostCookieName:
			session = c.Value != "" && c.Secure && c.Path == "/" && tokenUseHeader(t, c.Value) == "host-cookie"
		case plainCookieName:
			removed = c.Value == "" && c.MaxAge < 0
		}
	}
	if !session || !removed {
		t.Errorf("session cookie under %s %v, %s removed %v, want both", hostCookieName, session, plainCookieName, removed)
	}
}

func tokenUseHeader(t *testing.T, token string) any {
	t.Helper()
	parsed, _, err := jwt.NewParser().ParseUnverified(token, jwt.MapClaims{})
	if err != nil {
		t.Fatal("the session cookie holds no token")
	}
	return parsed.Header[auth.TokenUseHeader]
}

// TestMainGivesTheTokensTheCookieSetting holds the one line that turns the https rules on: main is not run by a test.
func TestMainGivesTheTokensTheCookieSetting(t *testing.T) {
	src, err := os.ReadFile("main.go")
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(string(src), "cfg.JWTExpiresMinutes, cfg.CookieSecure)") {
		t.Error("main.go does not give NewJWTManager cfg.CookieSecure")
	}
}
