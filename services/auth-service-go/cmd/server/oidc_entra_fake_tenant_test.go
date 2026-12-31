package main

// A fake Microsoft Entra ID tenant and a fake Microsoft Graph, offline, in the shapes Microsoft documents for them
// ("ID token claims reference", learn.microsoft.com, updated 2026-06-15; Argo CD v3.5.6 and Grafana v13.3.0 read the
// same overage claim). Each test below says what it proves and what only a real tenant can show.
//
// What none of these tests can show, and a real tenant must: that Entra really leaves the groups out of the ID token
// of a person in 201 groups and names them in _claim_names, the exact _claim_sources address it writes, that the
// access token of a sign-in with the openid profile email scopes may call getMemberGroups (delegated User.Read and
// the tenant's consent), Graph's real answers, limits and throttling, and discovery reached from a cluster rather than
// from a test.

import (
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/golang-jwt/jwt/v5"

	"github.com/junginho0901/kubeast/services/auth-service-go/internal/config"
	"github.com/junginho0901/kubeast/services/auth-service-go/internal/handler"
	"github.com/junginho0901/kubeast/services/auth-service-go/internal/repository"
	"github.com/junginho0901/kubeast/services/auth-service-go/internal/security"
)

const (
	entraTenantID = "8f0c2a41-5d3e-4b7a-9e16-2c4d6f8a0b13"
	entraClientID = "3c7b1f9e-2a6d-4e8b-b5c1-7d9e0f2a4b68"
	// entraOverageAt is where Entra stops listing groups in a JWT: past 200 it sends the overage claim instead.
	entraOverageAt = 200
)

// entraGroup is a directory group: a security group, or a Microsoft 365 group that is not one.
type entraGroup struct {
	id       string
	security bool
}

// entraPerson is a directory account.
type entraPerson struct {
	oid, upn, name, mail string // mail is empty for an account with no mailbox
	groups               []entraGroup
}

// fakeEntra is the tenant (discovery, keys, token endpoint) on one server, Graph on a second, and on a third the
// address the overage claim's _claim_sources names, which stands for graph.windows.net and must never be asked.
type fakeEntra struct {
	t       *testing.T
	login   *httptest.Server
	graph   *httptest.Server
	source  *httptest.Server
	keys    *security.JWTManager
	people  map[string]*entraPerson
	db      *fakePG
	store   *recordedAudit
	router  http.Handler
	issuer  string
	graphOK func(w http.ResponseWriter) bool // when set and false, Graph answers what it wrote instead of the groups

	mu      sync.Mutex
	nonce   string
	tokens  map[string]string // access token → person key
	issued  int
	asked   []entraGraphAsk
	sourced int
}

type entraGraphAsk struct {
	method, path, person string // person: whose token it was, "" for an unknown token
	body                 map[string]any
}

func (f *fakeEntra) writeJSON(w http.ResponseWriter, status int, v any) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(v)
}

// startFakeEntra serves the tenant and Graph and builds the real login and callback routes on a fake database, with
// the provider settings the test gives.
func startFakeEntra(t *testing.T, people map[string]*entraPerson, settings func(o *config.OIDCConfig, graphURL string), rules ...pgRule) *fakeEntra {
	t.Helper()
	f := &fakeEntra{t: t, people: people, tokens: map[string]string{}, store: &recordedAudit{}}
	f.source = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		f.mu.Lock()
		f.sourced++
		f.mu.Unlock()
		w.WriteHeader(http.StatusTeapot)
	}))
	t.Cleanup(f.source.Close)

	base := "/" + entraTenantID
	mux := http.NewServeMux()
	mux.HandleFunc(base+"/v2.0/.well-known/openid-configuration", func(w http.ResponseWriter, _ *http.Request) {
		f.writeJSON(w, http.StatusOK, map[string]any{
			"issuer":                                f.issuer,
			"authorization_endpoint":                f.login.URL + base + "/oauth2/v2.0/authorize",
			"token_endpoint":                        f.login.URL + base + "/oauth2/v2.0/token",
			"jwks_uri":                              f.login.URL + base + "/discovery/v2.0/keys",
			"response_types_supported":              []string{"code", "id_token", "code id_token", "id_token token"},
			"subject_types_supported":               []string{"pairwise"},
			"id_token_signing_alg_values_supported": []string{"RS256"},
			"scopes_supported":                      []string{"openid", "profile", "email", "offline_access"},
			"tenant_region_scope":                   "AS",
		})
	})
	mux.HandleFunc(base+"/discovery/v2.0/keys", func(w http.ResponseWriter, _ *http.Request) { f.writeJSON(w, http.StatusOK, f.keys.JWKS()) })
	mux.HandleFunc(base+"/oauth2/v2.0/token", f.token)
	f.login = httptest.NewServer(mux)
	t.Cleanup(f.login.Close)
	f.issuer = f.login.URL + base + "/v2.0"
	f.graph = httptest.NewServer(http.HandlerFunc(f.serveGraph))
	t.Cleanup(f.graph.Close)

	var err error
	if f.keys, err = security.NewJWTManager(t.TempDir(), f.issuer, entraClientID, 5, false); err != nil {
		t.Fatal(err)
	}
	mgr, err := security.NewJWTManager(t.TempDir(), "iss", "aud", 5, false)
	if err != nil {
		t.Fatal(err)
	}
	db, pool := startFakePG(t, append(rules,
		sessionState(0),
		pgRule{match: "SELECT token_version FROM auth_users", oids: []uint32{integerOID}, rows: [][]any{{0}}},
		pgRule{match: "FROM roles WHERE name",
			oids: []uint32{integerOID, textOID, textOID, booleanOID, stampOID, stampOID},
			rows: [][]any{{roleMember, "Member", "", "t", pgNow(), pgNow()}}},
	)...)
	f.db = db
	oidc := config.OIDCConfig{
		Enabled: true, IssuerURL: f.issuer, ClientID: entraClientID, ClientSecret: "not-a-real-secret",
		RedirectURL: "http://kubeast.test/api/v1/auth/oidc/callback", Scopes: []string{"openid", "profile", "email"},
		EmailClaim: "email", NameClaim: "name", GroupsClaim: "groups", DefaultRole: "Member", ClusterGroupPrefix: "kubeast:cluster:",
	}
	if settings != nil {
		settings(&oidc, f.graph.URL)
	}
	cfg := config.Config{AuthCookieName: "kubeast.token", OIDC: oidc, JWTExpiresMinutes: 5}
	auth := handler.NewAuthHandler(repository.New(pool), mgr, cfg, f.store)
	r := chi.NewRouter()
	r.Get("/oidc/login", auth.OIDCLogin)
	r.Get("/oidc/callback", auth.OIDCCallback)
	f.router = r
	return f
}

// token answers the authorization code exchange. The code names the person signing in (the fake has no login page);
// the ID token is a v2.0 one: tid, oid, ver, a pairwise sub, preferred_username, email only when the account has a
// mailbox, and the groups as object IDs up to 200, else the overage claim. The access token is opaque to Kubeast.
func (f *fakeEntra) token(w http.ResponseWriter, r *http.Request) {
	if err := r.ParseForm(); err != nil || r.PostForm.Get("grant_type") != "authorization_code" || r.PostForm.Get("code_verifier") == "" {
		f.writeJSON(w, http.StatusBadRequest, map[string]any{"error": "invalid_request", "error_description": "AADSTS900144: the request body must contain grant_type and code_verifier."})
		return
	}
	key := r.PostForm.Get("code")
	p := f.people[key]
	if p == nil {
		f.writeJSON(w, http.StatusBadRequest, map[string]any{"error": "invalid_grant", "error_description": "AADSTS70000: the provided authorization code is invalid."})
		return
	}
	f.mu.Lock()
	f.issued++
	access := fmt.Sprintf("graph-access-%s-%d", key, f.issued)
	f.tokens[access] = key
	nonce := f.nonce
	f.mu.Unlock()
	now := time.Now()
	claims := jwt.MapClaims{
		"iss": f.issuer, "aud": entraClientID, "sub": "pairwise-" + p.oid[:8], "oid": p.oid, "tid": entraTenantID, "ver": "2.0",
		"nonce": nonce, "iat": now.Unix(), "nbf": now.Unix(), "exp": now.Add(time.Hour).Unix(),
		"name": p.name, "preferred_username": p.upn,
	}
	if p.mail != "" {
		claims["email"] = p.mail
	}
	if len(p.groups) > entraOverageAt {
		claims["_claim_names"] = map[string]any{"groups": "src1"}
		claims["_claim_sources"] = map[string]any{"src1": map[string]any{"endpoint": f.source.URL + "/" + entraTenantID + "/users/" + p.oid + "/getMemberObjects"}}
	} else {
		ids := make([]any, 0, len(p.groups))
		for _, g := range p.groups {
			ids = append(ids, g.id)
		}
		claims["groups"] = ids
	}
	idToken := jwt.NewWithClaims(jwt.SigningMethodRS256, claims)
	idToken.Header["kid"] = f.keys.KeyID
	signed, err := idToken.SignedString(f.keys.PrivateKey)
	if err != nil {
		f.t.Error(err)
	}
	f.writeJSON(w, http.StatusOK, map[string]any{"token_type": "Bearer", "scope": "openid profile email User.Read", "expires_in": 3599,
		"access_token": access, "id_token": signed})
}

// serveGraph is Graph's POST /v1.0/me/getMemberGroups (the groups of the person the token is for, transitive, as
// object IDs; securityEnabledOnly true keeps the security groups) and GET /v1.0/me/memberOf. A token it did not issue
// gets 401 InvalidAuthenticationToken.
func (f *fakeEntra) serveGraph(w http.ResponseWriter, r *http.Request) {
	var body map[string]any
	_ = json.NewDecoder(r.Body).Decode(&body)
	f.mu.Lock()
	key := f.tokens[strings.TrimPrefix(r.Header.Get("Authorization"), "Bearer ")]
	f.asked = append(f.asked, entraGraphAsk{r.Method, r.URL.Path, key, body})
	f.mu.Unlock()
	if key == "" {
		f.writeJSON(w, http.StatusUnauthorized, map[string]any{"error": map[string]any{"code": "InvalidAuthenticationToken", "message": "Access token validation failure. Invalid audience."}})
		return
	}
	if f.graphOK != nil && !f.graphOK(w) {
		return
	}
	p := f.people[key]
	switch {
	case r.Method == http.MethodPost && r.URL.Path == "/v1.0/me/getMemberGroups":
		only, ok := body["securityEnabledOnly"].(bool)
		if !ok || r.Header.Get("Content-Type") != "application/json" {
			f.writeJSON(w, http.StatusBadRequest, map[string]any{"error": map[string]any{"code": "Request_BadRequest", "message": "securityEnabledOnly is required."}})
			return
		}
		ids := []string{}
		for _, g := range p.groups {
			if g.security || !only {
				ids = append(ids, g.id)
			}
		}
		f.writeJSON(w, http.StatusOK, map[string]any{"@odata.context": "https://graph.microsoft.com/v1.0/$metadata#Collection(Edm.String)", "value": ids})
	case r.Method == http.MethodGet && r.URL.Path == "/v1.0/me/memberOf":
		var page []any
		for _, g := range p.groups[:min(len(p.groups), 100)] {
			page = append(page, map[string]any{"@odata.type": "#microsoft.graph.group", "id": g.id, "securityEnabled": g.security})
		}
		f.writeJSON(w, http.StatusOK, map[string]any{"value": page, "@odata.nextLink": f.graph.URL + "/v1.0/me/memberOf?$skiptoken=page2"})
	default:
		f.writeJSON(w, http.StatusNotFound, map[string]any{"error": map[string]any{"code": "Request_ResourceNotFound", "message": "Resource not found."}})
	}
}

func (f *fakeEntra) graphAsks() []entraGraphAsk {
	f.mu.Lock()
	defer f.mu.Unlock()
	return append([]entraGraphAsk(nil), f.asked...)
}

func (f *fakeEntra) sourceAsks() int {
	f.mu.Lock()
	defer f.mu.Unlock()
	return f.sourced
}

// signIn walks the login and the callback for the person the key names; where the browser ends up, and whether a
// session was set.
func (f *fakeEntra) signIn(key string) (string, bool) {
	f.t.Helper()
	login := httptest.NewRecorder()
	f.router.ServeHTTP(login, httptest.NewRequest(http.MethodGet, "/oidc/login?next=/", nil))
	if login.Code != http.StatusFound {
		f.t.Fatalf("login: %d %s", login.Code, login.Body.String())
	}
	to, err := url.Parse(login.Header().Get("Location"))
	if err != nil {
		f.t.Fatal(err)
	}
	if !strings.HasPrefix(to.String(), f.login.URL+"/"+entraTenantID+"/oauth2/v2.0/authorize?") {
		f.t.Fatalf("login sent the browser to %s, not the tenant's authorize endpoint", to)
	}
	f.mu.Lock()
	f.nonce = to.Query().Get("nonce")
	f.mu.Unlock()
	req := httptest.NewRequest(http.MethodGet, "/oidc/callback?code="+url.QueryEscape(key)+"&state="+url.QueryEscape(to.Query().Get("state")), nil)
	for _, c := range login.Result().Cookies() {
		req.AddCookie(c)
	}
	w := httptest.NewRecorder()
	f.router.ServeHTTP(w, req)
	if w.Code != http.StatusFound {
		f.t.Fatalf("callback: %d %s", w.Code, w.Body.String())
	}
	session := false
	for _, c := range w.Result().Cookies() {
		session = session || (c.Name == "kubeast.token" && c.Value != "")
	}
	return w.Header().Get("Location"), session
}

// lookedUpRole is the role name the first sign-in asked the database for (the statement text holds its argument).
func (f *fakeEntra) lookedUpRole() string {
	sql := f.db.statement("FROM roles WHERE name =")
	_, rest, _ := strings.Cut(sql, "FROM roles WHERE name =")
	if _, quoted, ok := strings.Cut(rest, "'"); ok {
		name, _, _ := strings.Cut(quoted, "'")
		return name
	}
	return ""
}

// directoryGroups makes n security groups and m Microsoft 365 groups with stable object IDs.
func directoryGroups(prefix string, n, m int) []entraGroup {
	var out []entraGroup
	for i := 0; i < n+m; i++ {
		out = append(out, entraGroup{id: fmt.Sprintf("%s%04x-0000-4000-8000-%012x", prefix, i, i), security: i < n})
	}
	return out
}

const (
	entraAdmins = "a0d1c2b3-0000-4000-8000-0000000000ad" // a security group roleMapping makes Admin
	entraM365   = "b4e5f6a7-0000-4000-8000-000000000365" // a Microsoft 365 group (not a security group) roleMapping makes Admin
)

// entraPeople: alice is in 251 groups (overage), among them the admins security group and the Microsoft 365 group;
// carol is in 230 (overage) and in neither; bob is in 12 (the token carries them) and in the admins group; dave has no
// mailbox and is in 3 groups.
func entraPeople() map[string]*entraPerson {
	alice := append(directoryGroups("a1", 230, 19), entraGroup{entraAdmins, true}, entraGroup{entraM365, false})
	bob := append(directoryGroups("b2", 11, 0), entraGroup{entraAdmins, true})
	return map[string]*entraPerson{
		"alice": {oid: "11111111-aaaa-4aaa-8aaa-aaaaaaaaaaaa", upn: "alice@contoso.example", name: "Alice", mail: "alice@contoso.example", groups: alice},
		"bob":   {oid: "22222222-bbbb-4bbb-8bbb-bbbbbbbbbbbb", upn: "bob@contoso.example", name: "Bob", mail: "bob@contoso.example", groups: bob},
		"carol": {oid: "33333333-cccc-4ccc-8ccc-cccccccccccc", upn: "carol@contoso.example", name: "Carol", mail: "carol@contoso.example", groups: directoryGroups("c3", 200, 30)},
		"dave":  {oid: "44444444-dddd-4ddd-8ddd-dddddddddddd", upn: "dave@contoso.example", name: "Dave", groups: directoryGroups("d4", 3, 0)},
	}
}

// entraRoles maps the admins security group, or with m365 the Microsoft 365 group instead, to Admin, and syncs roles;
// Graph's read is on with securityGroupsOnly as given, at the fake Graph's address.
func entraRoles(on, securityOnly, m365 bool) func(*config.OIDCConfig, string) {
	return func(o *config.OIDCConfig, graphURL string) {
		o.SyncRoles = true
		o.RoleMapping = map[string]string{entraAdmins: "Admin"}
		if m365 {
			o.RoleMapping = map[string]string{entraM365: "Admin"}
		}
		if on {
			o.EntraGroups = config.EntraGroupsConfig{Enabled: true, GraphURL: graphURL, SecurityGroupsOnly: securityOnly}
		}
	}
}

// onlyGetMemberGroups fails the test on a Graph request other than getMemberGroups (memberOf pages, which Kubeast does
// not read, included).
func onlyGetMemberGroups(t *testing.T, asks []entraGraphAsk) {
	t.Helper()
	for _, a := range asks {
		if a.method != http.MethodPost || a.path != "/v1.0/me/getMemberGroups" {
			t.Errorf("Graph was asked %s %s", a.method, a.path)
		}
	}
}

// A person in 251 groups signs in through the tenant with the Graph read on and securityGroupsOnly as the chart sets
// it: Kubeast asks the configured Graph address once, with this sign-in's own access token and
// {"securityEnabledOnly": true}, never the address the token's _claim_sources names, keeps the one mapped group of
// the 231 security groups Graph gives, makes the account with the mapped role and says so in the login row.
// Proves: the request Kubeast builds and how it reads Graph's documented answer. Only a real tenant: that Graph
// gives these groups for such a person and takes this token.
func TestFakeEntraTenantSignsInAPersonInMoreThan200GroupsThroughGraph(t *testing.T) {
	f := startFakeEntra(t, entraPeople(), entraRoles(true, true, false), pgRule{match: "WHERE u.email ="})
	to, session := f.signIn("alice")
	if to != "/" || !session {
		t.Fatalf("sent to %q, session %v, want / with a session", to, session)
	}
	asks := f.graphAsks()
	onlyGetMemberGroups(t, asks)
	if len(asks) != 1 || asks[0].person != "alice" || len(asks[0].body) != 1 || asks[0].body["securityEnabledOnly"] != true {
		t.Fatalf("Graph asked %+v, want once with alice's access token and securityEnabledOnly true", asks)
	}
	if n := f.sourceAsks(); n != 0 {
		t.Errorf("the address in _claim_sources was asked %d times", n)
	}
	if role := f.lookedUpRole(); role != "Admin" {
		t.Errorf("the first sign-in looked up role %q, want Admin from the admins group Graph gave", role)
	}
	rows := f.store.successes("user.login.success")
	if len(rows) != 1 {
		t.Fatalf("success rows = %+v", rows)
	}
	after := afterOf(t, rows[0].After)
	if after["groups_lookup"] != "microsoft graph ok: 231 read, 1 mapped" || after["issuer"] != f.issuer {
		t.Errorf("success row after = %v", after)
	}
	if raw := string(rows[0].After); strings.Contains(raw, "graph-access-") || strings.Contains(raw, entraM365) {
		t.Errorf("the success row holds the access token or a group no mapping uses: %s", raw)
	}
}

// With the Graph read off, the chart's default, the same person's sign-in through the tenant is refused as an
// overage: nothing is asked of Graph or of the _claim_sources address, no account is made, the failure row names the
// claim. Proves: the default keeps the overage refusal against a token in Entra's shape.
func TestFakeEntraTenantRefusesAnOverageWithTheGraphReadOff(t *testing.T) {
	f := startFakeEntra(t, entraPeople(), entraRoles(false, true, false), pgRule{match: "WHERE u.email ="})
	to, session := f.signIn("alice")
	if to != overageRefused || session {
		t.Fatalf("sent to %q, session %v, want %q and no session", to, session, overageRefused)
	}
	if n, m := len(f.graphAsks()), f.sourceAsks(); n != 0 || m != 0 {
		t.Errorf("Graph asked %d times, the _claim_sources address %d times", n, m)
	}
	if w := f.db.wrote(); len(w) != 0 {
		t.Errorf("the refused sign-in changed the database: %q", w)
	}
	rows := f.store.failures("user.login.failed")
	if len(rows) != 1 || rows[0].Error != "oidc_groups_overage" {
		t.Fatalf("failure rows = %+v", rows)
	}
	if after := afterOf(t, rows[0].After); after["claim"] != "groups" || after["groups_lookup"] != nil {
		t.Errorf("failure row after = %v", after)
	}
}

// securityGroupsOnly decides whether a role mapped to a Microsoft 365 group (not a security group) applies to a
// person whose groups come from Graph: Graph's securityEnabledOnly true leaves such groups out, so the person gets
// defaultRole; false gives every group and the mapping applies. Proves: Kubeast sends the setting through and maps
// what comes back. Only a real tenant: which of a person's groups Graph counts as security groups.
func TestFakeEntraTenantSecurityGroupsOnlyLeavesOutMicrosoft365Groups(t *testing.T) {
	for _, c := range []struct {
		securityOnly bool
		lookup, role string
	}{
		{true, "microsoft graph ok: 231 read, 0 mapped", "Member"},
		{false, "microsoft graph ok: 251 read, 1 mapped", "Admin"},
	} {
		t.Run(fmt.Sprintf("securityGroupsOnly %v", c.securityOnly), func(t *testing.T) {
			f := startFakeEntra(t, entraPeople(), entraRoles(true, c.securityOnly, true), pgRule{match: "WHERE u.email ="})
			if to, session := f.signIn("alice"); to != "/" || !session {
				t.Fatalf("sent to %q, session %v", to, session)
			}
			if asks := f.graphAsks(); len(asks) != 1 || asks[0].body["securityEnabledOnly"] != c.securityOnly {
				t.Fatalf("Graph asked %+v", asks)
			}
			if role := f.lookedUpRole(); role != c.role {
				t.Errorf("role %q, want %q", role, c.role)
			}
			if rows := f.store.successes("user.login.success"); len(rows) != 1 || afterOf(t, rows[0].After)["groups_lookup"] != c.lookup {
				t.Errorf("success rows = %+v, want groups_lookup %q", rows, c.lookup)
			}
		})
	}
}

// People signing in one after another each have Graph asked with their own access token and get their own groups;
// a person whose token carries the groups (12) asks Graph nothing. Proves: no person's token or groups reach
// another's sign-in, and Graph is asked only for an overage.
func TestFakeEntraTenantGraphGetsEachPersonsOwnToken(t *testing.T) {
	f := startFakeEntra(t, entraPeople(), entraRoles(true, true, false), pgRule{match: "WHERE u.email ="})
	for _, c := range []struct {
		key, lookup string
		asks        int
	}{
		{"alice", "microsoft graph ok: 231 read, 1 mapped", 1},
		{"carol", "microsoft graph ok: 200 read, 0 mapped", 2},
		{"bob", "", 2},
	} {
		if to, session := f.signIn(c.key); to != "/" || !session {
			t.Fatalf("%s: sent to %q, session %v", c.key, to, session)
		}
		asks := f.graphAsks()
		if len(asks) != c.asks || (c.lookup != "" && asks[len(asks)-1].person != c.key) {
			t.Fatalf("%s: Graph asked %+v", c.key, asks)
		}
		rows := f.store.successes("user.login.success")
		got, _ := afterOf(t, rows[len(rows)-1].After)["groups_lookup"].(string)
		if got != c.lookup {
			t.Errorf("%s: groups_lookup %q, want %q", c.key, got, c.lookup)
		}
	}
	onlyGetMemberGroups(t, f.graphAsks())
}

// Graph throttling the read (429 with Retry-After, Graph's documented throttling answer) refuses the sign-in as an
// overage, with the status in the failure row; the sign-in asks once and does not wait or ask again. Proves: what a
// person sees while Graph throttles. Only a real tenant: when Graph throttles getMemberGroups.
func TestFakeEntraTenantGraphThrottlingRefusesTheSignIn(t *testing.T) {
	f := startFakeEntra(t, entraPeople(), entraRoles(true, true, false), storedLinkAccount("alice@contoso.example", "oidc", "Admin"))
	f.graphOK = func(w http.ResponseWriter) bool {
		w.Header().Set("Retry-After", "10")
		f.writeJSON(w, http.StatusTooManyRequests, map[string]any{"error": map[string]any{"code": "TooManyRequests", "message": "Too many requests are being made. Please try again later."}})
		return false
	}
	start := time.Now()
	to, session := f.signIn("alice")
	if to != overageRefused || session {
		t.Fatalf("sent to %q, session %v, want %q and no session", to, session, overageRefused)
	}
	if took := time.Since(start); took > 5*time.Second {
		t.Errorf("the refused sign-in took %v", took)
	}
	if asks := f.graphAsks(); len(asks) != 1 {
		t.Errorf("Graph asked %d times, want once", len(asks))
	}
	if w := f.db.wrote(); len(w) != 0 {
		t.Errorf("the refused sign-in changed the database: %q", w)
	}
	rows := f.store.failures("user.login.failed")
	if len(rows) != 1 || rows[0].Error != "oidc_groups_overage" {
		t.Fatalf("failure rows = %+v", rows)
	}
	if lookup, _ := afterOf(t, rows[0].After)["groups_lookup"].(string); !strings.HasPrefix(lookup, "failed: getMemberGroups: HTTP 429: ") {
		t.Errorf("groups_lookup %q", lookup)
	}
}

// An account with no mailbox gets no email claim in Entra's ID token, only preferred_username: with the default
// claims the sign-in is refused oidc_no_email; with auth.oidc.claims.email set to preferred_username and
// allowedDomains, as docs/oidc.md advises, it signs in. Proves: the documented setting works against a token of that
// shape. Only a real tenant: which accounts get an email claim with the email scope.
func TestFakeEntraTenantAccountWithNoMailboxNeedsTheUsernameClaim(t *testing.T) {
	f := startFakeEntra(t, entraPeople(), entraRoles(false, true, false), pgRule{match: "WHERE u.email ="})
	if to, session := f.signIn("dave"); to != "/login?error=oidc_no_email" || session {
		t.Fatalf("default claims: sent to %q, session %v, want oidc_no_email", to, session)
	}
	if rows := f.store.failures("user.login.failed"); len(rows) != 1 || rows[0].Error != "oidc_no_email" {
		t.Fatalf("failure rows = %+v", rows)
	}
	g := startFakeEntra(t, entraPeople(), func(o *config.OIDCConfig, graphURL string) {
		entraRoles(false, true, false)(o, graphURL)
		o.EmailClaim, o.AllowedDomains = "preferred_username", []string{"contoso.example"}
	}, pgRule{match: "WHERE u.email ="})
	if to, session := g.signIn("dave"); to != "/" || !session {
		t.Fatalf("preferred_username: sent to %q, session %v", to, session)
	}
	if len(g.graphAsks()) != 0 {
		t.Error("Graph was asked for a token that carries its groups")
	}
}
