package handler

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"net/url"
	"reflect"
	"strings"
	"testing"
	"time"

	"github.com/junginho0901/kubeast/services/auth-service-go/internal/config"
	"github.com/junginho0901/kubeast/services/auth-service-go/internal/oauth"
	"github.com/junginho0901/kubeast/services/pkg/auth"
)

// clientsOnly is the part of the store the endpoints before a grant exists read: a client, and codes and refresh
// tokens nobody issued. Any other call panics, which a test of these paths must never reach.
type clientsOnly struct {
	oauth.Store
	clients map[string]oauth.Client
}

func (c clientsOnly) GetClient(_ context.Context, id string) (*oauth.Client, error) {
	cl, ok := c.clients[id]
	if !ok {
		return nil, oauth.ErrNotFound
	}
	return &cl, nil
}
func (clientsOnly) UseCode(context.Context, string, time.Time) (*oauth.Code, error) {
	return nil, oauth.ErrNotFound
}
func (clientsOnly) UseRefresh(context.Context, string, time.Time) (string, time.Time, error) {
	return "", time.Time{}, oauth.ErrNotFound
}

const (
	testIssuer = "https://kubeast.example.com"
	goodChall  = "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM"
)

func oauthTestHandler() (*AuthHandler, *memAuditStore) {
	store := &memAuditStore{}
	svc := oauth.New(oauth.Config{Issuer: testIssuer, Resource: testIssuer + "/api/v1/ai/mcp"},
		clientsOnly{clients: map[string]oauth.Client{"kbo_1": {ID: "kbo_1", Name: "Agent", RedirectURIs: []string{"https://app.example.com/cb", "http://127.0.0.1:3000/cb"}}}}, nil)
	h := &AuthHandler{auditStore: store, cfg: config.Config{JWTExpiresMinutes: 15}}
	h.SetOAuth(svc)
	return h, store
}

func authorize(h *AuthHandler, q url.Values) *httptest.ResponseRecorder {
	req := httptest.NewRequest(http.MethodGet, "/api/v1/auth/oauth/authorize?"+q.Encode(), nil)
	w := httptest.NewRecorder()
	h.OAuthAuthorize(w, req)
	return w
}

func goodQuery() url.Values {
	return url.Values{"response_type": {"code"}, "client_id": {"kbo_1"}, "redirect_uri": {"https://app.example.com/cb"},
		"code_challenge": {goodChall}, "code_challenge_method": {"S256"}, "state": {"xyz"},
		"resource": {testIssuer + "/api/v1/ai/mcp"}}
}

func TestAuthorizeHandsAGoodRequestToTheConsentPage(t *testing.T) {
	h, _ := oauthTestHandler()
	w := authorize(h, goodQuery())
	if w.Code != http.StatusFound {
		t.Fatalf("status %d: %s", w.Code, w.Body.String())
	}
	loc, _ := url.Parse(w.Header().Get("Location"))
	if loc.Path != "/oauth/consent" || loc.Host != "" {
		t.Fatalf("the consent page is on this origin: %s", loc)
	}
	if loc.Query().Get("state") != "xyz" || loc.Query().Get("code_challenge") != goodChall {
		t.Fatalf("the request is carried: %s", loc)
	}
	if w.Header().Get("Cache-Control") != "no-store" {
		t.Fatal("an authorization request is not cached")
	}
}

func TestAuthorizeNeverRedirectsToAnAddressTheClientDidNotRegister(t *testing.T) {
	h, _ := oauthTestHandler()
	for name, mut := range map[string]func(url.Values){
		"another address":   func(q url.Values) { q.Set("redirect_uri", "https://evil.example.com/cb") },
		"a longer path":     func(q url.Values) { q.Set("redirect_uri", "https://app.example.com/cb/x") },
		"an unknown client": func(q url.Values) { q.Set("client_id", "kbo_nope") },
		"no address":        func(q url.Values) { q.Del("redirect_uri") },
	} {
		q := goodQuery()
		mut(q)
		w := authorize(h, q)
		if w.Code != http.StatusBadRequest || w.Header().Get("Location") != "" {
			t.Errorf("%s: status %d, location %q", name, w.Code, w.Header().Get("Location"))
		}
	}
}

func TestAuthorizeAnswersRequestFaultsOnItsOwnScreenAndNeverRedirects(t *testing.T) {
	h, _ := oauthTestHandler()
	for name, mut := range map[string]func(url.Values){
		"plain PKCE": func(q url.Values) { q.Set("code_challenge_method", "plain") },
		"no PKCE":    func(q url.Values) { q.Del("code_challenge"); q.Del("code_challenge_method") },
		"implicit":   func(q url.Values) { q.Set("response_type", "token") },
		"resource":   func(q url.Values) { q.Set("resource", "https://other.example.com/mcp") },
	} {
		q := goodQuery()
		mut(q)
		w := authorize(h, q)
		if w.Code != http.StatusBadRequest || w.Header().Get("Location") != "" {
			t.Errorf("%s: status %d, location %q (a request fault is an error screen, never a redirect)", name, w.Code, w.Header().Get("Location"))
		}
	}
}

func postForm(h http.HandlerFunc, form url.Values) *httptest.ResponseRecorder {
	req := httptest.NewRequest(http.MethodPost, "/api/v1/auth/oauth/token", strings.NewReader(form.Encode()))
	req.Header.Set("Content-Type", "application/x-www-form-urlencoded")
	w := httptest.NewRecorder()
	h(w, req)
	return w
}

func oauthErrorOf(t *testing.T, w *httptest.ResponseRecorder) string {
	t.Helper()
	var body struct {
		Error string `json:"error"`
	}
	if err := json.Unmarshal(w.Body.Bytes(), &body); err != nil {
		t.Fatalf("not an OAuth error: %s", w.Body.String())
	}
	return body.Error
}

func TestTokenRefusesWhatNobodyIssuedAndLeavesAnAuditRow(t *testing.T) {
	h, store := oauthTestHandler()
	w := postForm(h.OAuthToken, url.Values{"grant_type": {"authorization_code"}, "client_id": {"kbo_1"}, "code": {"kbc_unknown"},
		"code_verifier": {"dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk"}, "redirect_uri": {"https://app.example.com/cb"}})
	if w.Code != http.StatusBadRequest || oauthErrorOf(t, w) != "invalid_grant" {
		t.Fatalf("status %d: %s", w.Code, w.Body.String())
	}
	if w.Header().Get("Cache-Control") != "no-store" {
		t.Fatal("a token answer is not cached")
	}
	if len(store.written) != 1 || store.written[0].Action != "user.oauth.token" || store.written[0].Result != "failure" {
		t.Fatalf("audit rows: %+v", store.written)
	}
	w = postForm(h.OAuthToken, url.Values{"grant_type": {"refresh_token"}, "client_id": {"kbo_1"}, "refresh_token": {"kbr_unknown"}})
	if w.Code != http.StatusBadRequest || oauthErrorOf(t, w) != "invalid_grant" {
		t.Fatalf("refresh: status %d: %s", w.Code, w.Body.String())
	}
}

func TestTokenTakesOnlyTheTwoGrants(t *testing.T) {
	h, _ := oauthTestHandler()
	for _, g := range []string{"password", "client_credentials", "implicit", ""} {
		w := postForm(h.OAuthToken, url.Values{"grant_type": {g}, "client_id": {"kbo_1"}})
		if w.Code != http.StatusBadRequest || oauthErrorOf(t, w) != "unsupported_grant_type" {
			t.Errorf("%q: status %d: %s", g, w.Code, w.Body.String())
		}
	}
}

func TestTokenReadsABodyNotTheQuery(t *testing.T) {
	h, _ := oauthTestHandler()
	req := httptest.NewRequest(http.MethodPost, "/api/v1/auth/oauth/token?grant_type=refresh_token&refresh_token=kbr_x&client_id=kbo_1", nil)
	w := httptest.NewRecorder()
	h.OAuthToken(w, req)
	if oauthErrorOf(t, w) != "unsupported_grant_type" {
		t.Fatalf("a parameter in the address is not a token request: %s", w.Body.String())
	}
}

func TestMetadataSaysWhatTheServerDoes(t *testing.T) {
	h, _ := oauthTestHandler()
	w := httptest.NewRecorder()
	h.OAuthMetadata(w, httptest.NewRequest(http.MethodGet, "/.well-known/oauth-authorization-server", nil))
	var m map[string]any
	if err := json.Unmarshal(w.Body.Bytes(), &m); err != nil {
		t.Fatal(err)
	}
	if m["issuer"] != testIssuer || m["token_endpoint"] != testIssuer+"/api/v1/auth/oauth/token" {
		t.Fatalf("addresses: %v", m)
	}
	if m["token_endpoint"] == testIssuer+"/api/v1/auth/token" {
		t.Fatal("the API key exchange is not the token endpoint")
	}
	methods, _ := m["code_challenge_methods_supported"].([]any)
	if len(methods) != 1 || methods[0] != "S256" {
		t.Fatalf("PKCE methods: %v", methods)
	}
	if m["authorization_response_iss_parameter_supported"] != true || m["client_id_metadata_document_supported"] != false {
		t.Fatalf("flags: %v", m)
	}
}

func TestRegisterTakesPublicClientsOnly(t *testing.T) {
	h, store := oauthTestHandler()
	h.oauth = oauth.New(oauth.Config{Issuer: testIssuer, Resource: testIssuer + "/api/v1/ai/mcp"}, nil, nil)
	_ = store
	req := httptest.NewRequest(http.MethodPost, "/api/v1/auth/oauth/register", strings.NewReader(`{"client_name":"x","redirect_uris":["https://a.example.com/cb"],"token_endpoint_auth_method":"client_secret_basic"}`))
	req.Header.Set("Content-Type", "application/json")
	w := httptest.NewRecorder()
	h.OAuthRegister(w, req)
	if w.Code != http.StatusBadRequest || oauthErrorOf(t, w) != "invalid_client_metadata" {
		t.Fatalf("status %d: %s", w.Code, w.Body.String())
	}
}

func consent(h *AuthHandler, body map[string]any) *httptest.ResponseRecorder {
	raw, _ := json.Marshal(body)
	req := httptest.NewRequest(http.MethodPost, "/api/v1/auth/oauth/consent", strings.NewReader(string(raw)))
	req = req.WithContext(auth.WithPayload(req.Context(), auth.TokenPayload{UserID: "u1", Email: "u1@example.com"}))
	w := httptest.NewRecorder()
	h.OAuthConsent(w, req)
	return w
}

func consentBody(mut func(map[string]any)) map[string]any {
	b := map[string]any{"client_id": "kbo_1", "redirect_uri": "https://app.example.com/cb", "code_challenge": goodChall, "code_challenge_method": "S256",
		"state": "xyz", "resource": testIssuer + "/api/v1/ai/mcp", "scope": "mcp:read", "decision": "allow", "cluster_ids": []string{"c1"},
		"role_ceiling": "Read", "expires_in_days": 7}
	if mut != nil {
		mut(b)
	}
	return b
}

func TestConsentRefusesWhatTheServerDoesNotGrantAndSaysSoInTheAudit(t *testing.T) {
	cases := map[string]func(map[string]any){
		"a lifetime of zero days":                 func(b map[string]any) { b["expires_in_days"] = 0 },
		"a lifetime above the cap":                func(b map[string]any) { b["expires_in_days"] = 9999 },
		"a ceiling that is neither":               func(b map[string]any) { b["role_ceiling"] = "Admin" },
		"Write when the client asked for Read":    func(b map[string]any) { b["role_ceiling"] = "Write" },
		"Write when the client asked for nothing": func(b map[string]any) { b["role_ceiling"] = "Write"; b["scope"] = "" },
	}
	for name, mut := range cases {
		h, store := oauthTestHandler()
		w := consent(h, consentBody(mut))
		if w.Code != http.StatusBadRequest {
			t.Errorf("%s: status %d: %s", name, w.Code, w.Body.String())
		}
		if len(store.written) != 1 || store.written[0].Action != "user.oauth.consent" || store.written[0].Result != "failure" {
			t.Errorf("%s: audit rows %+v", name, store.written)
		}
	}
}

func TestConsentRefusesTheWriteScopeWhileTheWriteToolsAreOff(t *testing.T) {
	h, _ := oauthTestHandler()
	w := consent(h, consentBody(func(b map[string]any) { b["role_ceiling"] = "Write"; b["scope"] = "mcp:read mcp:write" }))
	if w.Code != http.StatusBadRequest {
		t.Errorf("status %d: %s", w.Code, w.Body.String())
	}
	if q := authorize(h, func() url.Values { q := goodQuery(); q.Set("scope", "mcp:read mcp:write"); return q }()); q.Code != http.StatusBadRequest {
		t.Errorf("the authorization request for Write is refused too: %d", q.Code)
	}
}

func TestAnOldWriteGrantGetsATokenAtReadWhileTheWriteToolsAreOff(t *testing.T) {
	cases := []struct {
		ceiling string
		write   bool
		want    string
	}{{"Write", false, "Read"}, {"Write", true, "Write"}, {"Read", false, "Read"}, {"Read", true, "Read"}}
	for _, c := range cases {
		if got := oauthMintCeiling(c.ceiling, c.write); got != c.want {
			t.Errorf("oauthMintCeiling(%q, %v) = %q, want %q", c.ceiling, c.write, got, c.want)
		}
	}
	// What the token then holds, for a person who still holds Write: the Read part only.
	readOnly := []string{"helm.releases.read", "k8s.deployments.read", "k8s.pods.read"}
	matrix := auth.PermissionMatrix{"c1": writePerms}
	roles := map[string]string{"c1": "Write"}
	narrowed, narrowedRoles := narrowForAPIKey(matrix, roles, []string{"c1"}, oauthMintCeiling("Write", false), readPerms)
	if !reflect.DeepEqual(narrowed["c1"], readOnly) || narrowedRoles["c1"] != "Read" {
		t.Errorf("the token holds %v as %q", narrowed["c1"], narrowedRoles["c1"])
	}
	// A person whose role was lowered after consent: the mint keeps the lower of the two.
	lowered := auth.PermissionMatrix{"c1": readPerms}
	narrowed, narrowedRoles = narrowForAPIKey(lowered, map[string]string{"c1": "Read"}, []string{"c1"}, oauthMintCeiling("Write", true), writePerms)
	if !reflect.DeepEqual(narrowed["c1"], readOnly) || narrowedRoles["c1"] != "Read" {
		t.Errorf("a lowered role keeps its lower ceiling: %v as %q", narrowed["c1"], narrowedRoles["c1"])
	}
}

// The token endpoint makes the token at one ceiling and states that ceiling's scope: a Write grant made while the write
// tools were on gets a Read token and the scope mcp:read once they are off, so the answer never says more than the token.
func TestTheTokenAnswerStatesTheScopeOfTheCeilingTheTokenIsMadeAt(t *testing.T) {
	cases := []struct {
		ceiling     string
		writeTools  bool
		wantCeiling string
		wantScope   string
	}{
		{"Write", true, "Write", "mcp:read mcp:write"},
		{"Write", false, "Read", "mcp:read"},
		{"Read", true, "Read", "mcp:read"},
		{"Read", false, "Read", "mcp:read"},
	}
	for _, c := range cases {
		ceiling, scope := oauthTokenTerms(&oauth.Grant{RoleCeiling: c.ceiling}, c.writeTools)
		if ceiling != c.wantCeiling || scope != c.wantScope {
			t.Errorf("grant %s, write tools %v: ceiling %q scope %q, want %q and %q", c.ceiling, c.writeTools, ceiling, scope, c.wantCeiling, c.wantScope)
		}
	}
}

func TestConsentDenyGoesBackToTheClientWithAccessDenied(t *testing.T) {
	h, store := oauthTestHandler()
	w := consent(h, consentBody(func(b map[string]any) { b["decision"] = "deny" }))
	if w.Code != http.StatusOK {
		t.Fatalf("status %d: %s", w.Code, w.Body.String())
	}
	var ans struct {
		RedirectTo string `json:"redirect_to"`
	}
	if err := json.Unmarshal(w.Body.Bytes(), &ans); err != nil {
		t.Fatal(err)
	}
	loc, _ := url.Parse(ans.RedirectTo)
	if loc.Host != "app.example.com" || loc.Query().Get("error") != "access_denied" || loc.Query().Get("state") != "xyz" || loc.Query().Get("code") != "" {
		t.Errorf("deny goes to %s", ans.RedirectTo)
	}
	if len(store.written) != 1 || store.written[0].Action != "user.oauth.deny" {
		t.Errorf("audit rows %+v", store.written)
	}
}

func TestConsentNeverGoesToAnAddressTheClientDidNotRegister(t *testing.T) {
	h, _ := oauthTestHandler()
	w := consent(h, consentBody(func(b map[string]any) { b["redirect_uri"] = "https://evil.example.com/cb"; b["decision"] = "deny" }))
	if w.Code != http.StatusBadRequest || strings.Contains(w.Body.String(), "evil.example.com") {
		t.Errorf("status %d: %s", w.Code, w.Body.String())
	}
}

func TestClipAuditKeepsAnAttackersLongNameOutOfTheRow(t *testing.T) {
	long := strings.Repeat("x", 5000)
	if got := clipAudit(long); len([]rune(got)) > oauth.MaxClientName {
		t.Errorf("clipped to %d runes", len([]rune(got)))
	}
}
