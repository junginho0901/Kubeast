package main

import (
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"regexp"
	"strings"
	"testing"
	"time"

	"github.com/golang-jwt/jwt/v5"

	"github.com/junginho0901/kubeast/services/auth-service-go/internal/security"
)

// signedToken matches a JWT's header and claims (base64url JSON objects) anywhere in a text.
var signedToken = regexp.MustCompile(`eyJ[\w-]*\.eyJ[\w-]*\.`)

// tokenInTheCookieOnly checks an answer that signs someone in: the session cookie as setAuthCookie sets it, holding a
// token of userID, and a body with no field but user and no token in it, neither that one nor another signed one. It
// answers the token's claims.
func tokenInTheCookieOnly(t *testing.T, api *authAPI, w *httptest.ResponseRecorder, userID string) jwt.MapClaims {
	t.Helper()
	var cookie *http.Cookie
	var names []string
	for _, c := range w.Result().Cookies() {
		names = append(names, c.Name)
		if c.Name == "kubeast.token" && c.Value != "" {
			cookie = c
		}
	}
	if cookie == nil {
		t.Fatalf("no kubeast.token cookie with a value; cookies set: %v", names)
	}
	if !cookie.HttpOnly || cookie.SameSite != http.SameSiteStrictMode || cookie.Path != "/" || cookie.MaxAge != 5*60 {
		t.Errorf("cookie: HttpOnly %v, SameSite %v, Path %q, MaxAge %d; want HttpOnly, Strict, /, 300", cookie.HttpOnly, cookie.SameSite, cookie.Path, cookie.MaxAge)
	}
	claims, err := api.mgr.ValidateToken(cookie.Value)
	if err != nil {
		t.Fatalf("the cookie's token: %v", err)
	}
	if claims["sub"] != userID {
		t.Errorf("the cookie's token names %v, want %s", claims["sub"], userID)
	}
	if strings.Contains(w.Body.String(), cookie.Value) {
		t.Errorf("the body carries the session token")
	}
	if signedToken.Match(w.Body.Bytes()) {
		t.Errorf("the body carries a signed token")
	}
	var body map[string]json.RawMessage
	if err := json.Unmarshal(w.Body.Bytes(), &body); err != nil {
		t.Fatalf("body: %v", err)
	}
	for field := range body {
		if field != "user" {
			t.Errorf("the body has %q", field)
		}
	}
	var user struct {
		ID string `json:"id"`
	}
	if err := json.Unmarshal(body["user"], &user); err != nil || user.ID != userID {
		t.Errorf("the body's user: %s (%v), want id %s", body["user"], err, userID)
	}
	return claims
}

// The session token travels only in the HttpOnly cookie (ASVS 5.0 V3.3.4): the sign-in and refresh answers carry the
// person, which the console reads, and no token a script on the page could read.
func TestSignInAndRefreshGiveTheTokenInTheCookieOnly(t *testing.T) {
	hash, err := security.HashPassword(testPassword, 1000)
	if err != nil {
		t.Fatal(err)
	}
	const email = "someone@example.com"
	api := cookieAPI(t, storedAccount(email, "Member", hash))

	login := api.raw("", http.MethodPost, "/api/v1/auth/login", jsonBody(t, map[string]string{"email": email, "password": testPassword}))
	if login.Code != http.StatusOK {
		t.Fatalf("sign-in: %d", login.Code)
	}
	tokenInTheCookieOnly(t, api, login, "stored")

	signedIn := time.Now().Add(-time.Hour).Truncate(time.Second)
	refresh := api.call(api.signInAt(signedIn), http.MethodPost, "/refresh", "")
	if refresh.Code != http.StatusOK {
		t.Fatalf("refresh: %d %s", refresh.Code, refresh.Body.String())
	}
	claims := tokenInTheCookieOnly(t, api, refresh, "owner")
	if got, _ := claims["auth_time"].(float64); int64(got) != signedIn.Unix() {
		t.Errorf("the refreshed token's auth_time = %v, want the sign-in's %d", claims["auth_time"], signedIn.Unix())
	}

	for _, want := range []struct{ action, user, email string }{
		{"user.login.success", "stored", email},
		{"user.token.refresh", "owner", "owner@example.com"},
	} {
		rows := api.store.successes(want.action)
		if len(rows) != 1 || rows[0].ActorUserID != want.user || rows[0].ActorEmail != want.email ||
			rows[0].TargetID != want.user || rows[0].TargetEmail != want.email || rows[0].Before != nil || rows[0].After != nil {
			t.Errorf("%s rows = %+v, want one of %s with no before or after", want.action, rows, want.user)
		}
	}
	if n := len(api.store.rows); n != 2 {
		t.Errorf("%d audit rows, want the sign-in's and the refresh's", n)
	}
}

// A script that reads the sign-in answer's body for access_token finds none: jq -r prints null, a JavaScript client
// undefined, "// empty" nothing. Its next request is a 401 whose detail says so, with the cookie in hand too, and the
// cookie's token is taken as a Bearer token.
func TestAScriptThatReadsTheSignInBodyForATokenGetsA401OnItsNextRequest(t *testing.T) {
	hash, err := security.HashPassword(testPassword, 1000)
	if err != nil {
		t.Fatal(err)
	}
	const email = "someone@example.com"
	api := cookieAPI(t, storedAccount(email, "Member", hash))
	login := api.raw("", http.MethodPost, "/api/v1/auth/login", jsonBody(t, map[string]string{"email": email, "password": testPassword}))
	var body struct {
		AccessToken *string `json:"access_token"`
		TokenType   *string `json:"token_type"`
	}
	if err := json.Unmarshal(login.Body.Bytes(), &body); err != nil || body.AccessToken != nil || body.TokenType != nil {
		t.Fatalf("sign-in: %d, access_token given %v, token_type given %v (%v)", login.Code, body.AccessToken != nil, body.TokenType != nil, err)
	}
	var session *http.Cookie
	for _, c := range login.Result().Cookies() {
		if c.Name == "kubeast.token" {
			session = c
		}
	}
	if session == nil {
		t.Fatal("no kubeast.token cookie")
	}

	srv := httptest.NewServer(api.router)
	t.Cleanup(srv.Close)
	for _, c := range []struct {
		name, authorization string
		cookie              bool
		status              int
		detail              string
	}{
		{"jq -r .access_token", "Bearer null", false, http.StatusUnauthorized, `{"detail":"Invalid token"}`},
		{"jq -r .access_token, the cookie kept", "Bearer null", true, http.StatusUnauthorized, `{"detail":"Invalid token"}`},
		{"a JavaScript client", "Bearer undefined", false, http.StatusUnauthorized, `{"detail":"Invalid token"}`},
		{"nothing read", "Bearer ", false, http.StatusUnauthorized, `{"detail":"Invalid Authorization header"}`},
		{"no header", "", false, http.StatusUnauthorized, `{"detail":"Missing Authorization header"}`},
		{"the cookie's token as a Bearer token", "Bearer " + session.Value, false, http.StatusOK, ""},
	} {
		req, err := http.NewRequest(http.MethodGet, srv.URL+"/api/v1/auth/me", nil)
		if err != nil {
			t.Fatal(err)
		}
		if c.authorization != "" {
			req.Header.Set("Authorization", c.authorization)
		}
		if c.cookie {
			req.AddCookie(&http.Cookie{Name: session.Name, Value: session.Value})
		}
		res, err := srv.Client().Do(req)
		if err != nil {
			t.Fatal(err)
		}
		got, err := io.ReadAll(res.Body)
		res.Body.Close()
		if err != nil || res.StatusCode != c.status || c.detail != "" && strings.TrimSpace(string(got)) != c.detail {
			t.Errorf("%s: %d %s (%v), want %d %s", c.name, res.StatusCode, got, err, c.status, c.detail)
		}
	}
}

// An API key's exchange is no browser session: scripts, CI and the MCP server read its token from the body
// (docs/security-audit.md "API keys"), and it sets no session cookie.
func TestTheKeyExchangeStillAnswersItsTokenInTheBody(t *testing.T) {
	later := time.Now().Add(time.Hour).UTC().Format(pgTimestamp)
	key := pgRule{match: "FROM api_keys WHERE key_hash", oids: []uint32{textOID, textOID, textOID, textOID, listOID, textOID, stampOID, stampOID, textOID, stampOID},
		rows: [][]any{{"key-1", "owner", "k", "kbk_test", nil, "Read", later, nil, nil, pgNow()}}}
	api := cookieAPI(t, key)

	w := api.call("kbk_test", http.MethodPost, "/token", "")
	if w.Code != http.StatusOK {
		t.Fatalf("exchange: %d %s", w.Code, w.Body.String())
	}
	var got struct {
		AccessToken string `json:"access_token"`
		TokenType   string `json:"token_type"`
		ExpiresIn   int    `json:"expires_in"`
	}
	if err := json.Unmarshal(w.Body.Bytes(), &got); err != nil {
		t.Fatal(err)
	}
	if got.TokenType != "bearer" || got.ExpiresIn != 5*60 {
		t.Errorf("token_type %q, expires_in %d; want bearer, 300", got.TokenType, got.ExpiresIn)
	}
	claims, err := api.mgr.ValidateToken(got.AccessToken)
	if err != nil {
		t.Fatalf("the exchanged token: %v", err)
	}
	if claims["sub"] != "owner" || claims["akid"] != "key-1" {
		t.Errorf("the exchanged token: sub %v, akid %v; want owner, key-1", claims["sub"], claims["akid"])
	}
	for _, c := range w.Result().Cookies() {
		if c.Name == "kubeast.token" {
			t.Errorf("the exchange set the session cookie")
		}
	}
	if rows := api.store.successes("user.apikey.exchange"); len(rows) != 1 {
		t.Errorf("user.apikey.exchange rows = %d, want 1", len(rows))
	}
}
