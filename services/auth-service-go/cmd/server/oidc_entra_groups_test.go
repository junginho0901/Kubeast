package main

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"sync/atomic"
	"testing"

	"github.com/junginho0901/kubeast/services/auth-service-go/internal/config"
)

// fakeGraph answers POST /v1.0/me/getMemberGroups as Microsoft Graph does and keeps what it was asked.
type fakeGraph struct {
	srv      *httptest.Server
	status   int
	groups   []string
	location string // a redirect it answers with instead, when set
	mu       sync.Mutex
	asked    []graphAsk
}

type graphAsk struct {
	method, path, auth string
	body               map[string]any
}

func startFakeGraph(t *testing.T, status int, groups ...string) *fakeGraph {
	t.Helper()
	g := &fakeGraph{status: status, groups: groups}
	g.srv = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var body map[string]any
		_ = json.NewDecoder(r.Body).Decode(&body)
		g.mu.Lock()
		g.asked = append(g.asked, graphAsk{r.Method, r.URL.Path, r.Header.Get("Authorization"), body})
		g.mu.Unlock()
		if g.location != "" {
			http.Redirect(w, r, g.location, http.StatusTemporaryRedirect)
			return
		}
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(g.status)
		if g.status == http.StatusOK {
			_ = json.NewEncoder(w).Encode(map[string]any{"@odata.context": "https://graph.microsoft.com/v1.0/$metadata#Collection(Edm.String)", "value": g.groups})
			return
		}
		_, _ = w.Write([]byte(`{"error":{"code":"Authorization_RequestDenied","message":"The token may not read the member groups."}}`))
	}))
	t.Cleanup(g.srv.Close)
	return g
}

func (g *fakeGraph) asks() []graphAsk {
	g.mu.Lock()
	defer g.mu.Unlock()
	return append([]graphAsk(nil), g.asked...)
}

const (
	adminsGroup = "6e1c2d1a-0b7e-4f55-9c1d-3a9f8e2b7c10"
	otherGroup  = "0d6f3b52-1111-4c2a-8e0e-5b7a9c3d2e41"
)

// graphGroups is adminsByGroup with the groups of an overage read from Microsoft Graph at url.
func graphGroups(url string, securityOnly bool) func(*config.OIDCConfig) {
	return func(o *config.OIDCConfig) {
		adminsByGroup(o)
		o.EntraGroups = config.EntraGroupsConfig{Enabled: true, GraphURL: url, SecurityGroupsOnly: securityOnly}
	}
}

func afterOf(t *testing.T, raw []byte) map[string]any {
	t.Helper()
	var after map[string]any
	if err := json.Unmarshal(raw, &after); err != nil {
		t.Fatal(err)
	}
	return after
}

// With auth.oidc.entraGroups on, a sign-in whose ID token names its groups in _claim_names takes them from Microsoft
// Graph with the sign-in's access token and goes on as a sign-in with those groups in its token would: a first sign-in
// is made by the mapping, a stored account's role is synced, and only the mapped groups are kept.
func TestSignInWhoseGroupsAreElsewhereReadsThemFromGraphWhenOn(t *testing.T) {
	for _, c := range []struct {
		name         string
		securityOnly bool
		groups       []string
		account      pgRule
		roleSync     bool
		madeAnew     bool
		lookup       string
	}{
		{"a first sign-in in the admins group", true, []string{otherGroup, adminsGroup}, pgRule{match: "WHERE u.email ="}, false, true, "microsoft graph ok: 2 read, 1 mapped"},
		{"a stored Admin no longer in the admins group", true, []string{otherGroup}, storedLinkAccount("alice@example.com", "oidc", "Admin"), true, false, "microsoft graph ok: 1 read, 0 mapped"},
		{"a stored Admin still in it, every kind of group asked", false, []string{adminsGroup}, storedLinkAccount("alice@example.com", "oidc", "Admin"), false, false, "microsoft graph ok: 1 read, 1 mapped"},
	} {
		t.Run(c.name, func(t *testing.T) {
			graph := startFakeGraph(t, http.StatusOK, c.groups...)
			p := startLinkProvider(t, graphGroups(graph.srv.URL, c.securityOnly), c.account)
			to, session := p.signIn(entraOverage(nil))
			if to != "/" || !session {
				t.Fatalf("sent to %q, session %v, want / with a session", to, session)
			}
			asks := graph.asks()
			if len(asks) != 1 {
				t.Fatalf("Graph asked %d times, want once", len(asks))
			}
			if a := asks[0]; a.method != http.MethodPost || a.path != "/v1.0/me/getMemberGroups" || a.auth != "Bearer not-a-real-token" ||
				len(a.body) != 1 || a.body["securityEnabledOnly"] != c.securityOnly {
				t.Errorf("Graph asked %+v, want POST /v1.0/me/getMemberGroups with the access token and securityEnabledOnly %v", a, c.securityOnly)
			}
			if got := p.db.ran(endsTokens); got != c.roleSync {
				t.Errorf("role changed and tokens ended = %v, want %v", got, c.roleSync)
			}
			if got := p.db.ran("INSERT INTO auth_users"); got != c.madeAnew {
				t.Errorf("account made = %v, want %v", got, c.madeAnew)
			}
			rows := p.store.successes("user.login.success")
			if len(rows) != 1 {
				t.Fatalf("success rows = %+v", rows)
			}
			if after := afterOf(t, rows[0].After); after["groups_lookup"] != c.lookup {
				t.Errorf("success row after = %v, want groups_lookup %q", after, c.lookup)
			}
			if raw := string(rows[0].After); strings.Contains(raw, otherGroup) {
				t.Errorf("the success row names a group no mapping uses: %s", raw)
			}
		})
	}
}

// When Graph does not give the groups the sign-in is refused as with the read off, and the failure row says why;
// Graph's redirect is not followed, so the token goes to no other address.
func TestSignInIsRefusedWhenGraphDoesNotGiveTheGroups(t *testing.T) {
	var elsewhere atomic.Int32
	other := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) { elsewhere.Add(1) }))
	t.Cleanup(other.Close)
	for _, c := range []struct {
		name   string
		graph  func(t *testing.T) string
		lookup string
	}{
		{"Graph refuses the token", func(t *testing.T) string { return startFakeGraph(t, http.StatusForbidden).srv.URL }, "failed: getMemberGroups: HTTP 403: "},
		{"Graph answers with a redirect", func(t *testing.T) string {
			g := startFakeGraph(t, http.StatusOK, adminsGroup)
			g.location = other.URL + "/v1.0/me/getMemberGroups"
			return g.srv.URL
		}, "failed: getMemberGroups: HTTP 307: "},
		{"Graph cannot be reached", func(t *testing.T) string {
			g := startFakeGraph(t, http.StatusOK, adminsGroup)
			g.srv.Close()
			return g.srv.URL
		}, "failed: Post "},
	} {
		t.Run(c.name, func(t *testing.T) {
			p := startLinkProvider(t, graphGroups(c.graph(t), true), storedLinkAccount("alice@example.com", "oidc", "Admin"))
			to, session := p.signIn(entraOverage(nil))
			if to != overageRefused || session {
				t.Fatalf("sent to %q, session %v, want %q and no session", to, session, overageRefused)
			}
			if w := p.db.wrote(); len(w) != 0 {
				t.Errorf("the refused sign-in changed the database: %q", w)
			}
			rows := p.store.failures("user.login.failed")
			if len(rows) != 1 || rows[0].Error != "oidc_groups_overage" {
				t.Fatalf("failure rows = %+v", rows)
			}
			after := afterOf(t, rows[0].After)
			if lookup, _ := after["groups_lookup"].(string); after["claim"] != "groups" || !strings.HasPrefix(lookup, c.lookup) || strings.Contains(lookup, "not-a-real-token") {
				t.Errorf("failure row after = %v, want claim groups and groups_lookup starting %q", after, c.lookup)
			}
		})
	}
	if n := elsewhere.Load(); n != 0 {
		t.Errorf("the redirect's address was asked %d times", n)
	}
}

// A token that carries its groups asks Graph nothing, with the read on.
func TestGraphIsNotAskedForATokenThatCarriesItsGroups(t *testing.T) {
	graph := startFakeGraph(t, http.StatusOK, adminsGroup)
	p := startLinkProvider(t, graphGroups(graph.srv.URL, true), storedLinkAccount("alice@example.com", "oidc", "Admin"))
	to, session := p.signIn(map[string]any{"email": "alice@example.com", "groups": []any{adminsGroup}})
	if to != "/" || !session {
		t.Fatalf("sent to %q, session %v, want / with a session", to, session)
	}
	if n := len(graph.asks()); n != 0 {
		t.Errorf("Graph asked %d times", n)
	}
	if rows := p.store.successes("user.login.success"); len(rows) != 1 || afterOf(t, rows[0].After)["groups_lookup"] != nil {
		t.Errorf("success rows = %+v", rows)
	}
}
