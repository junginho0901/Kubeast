package oauth

import (
	"context"
	"crypto/sha256"
	"encoding/base64"
	"errors"
	"net/url"
	"os"
	"regexp"
	"strconv"
	"sync"
	"testing"
	"time"
)

type memStore struct {
	mu      sync.Mutex
	clients map[string]Client
	grants  map[string]*Grant
	codes   map[string]*memCode
	refresh map[string]*memRefresh
}

type memCode struct {
	grantID, challenge, redirect string
	expires                      time.Time
	used                         bool
}

type memRefresh struct {
	grantID string
	expires time.Time
	used    bool
}

func newMem() *memStore {
	return &memStore{clients: map[string]Client{}, grants: map[string]*Grant{}, codes: map[string]*memCode{}, refresh: map[string]*memRefresh{}}
}

func (m *memStore) CountUnusedClients(_ context.Context, since time.Time) (int, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	n := 0
	for id, c := range m.clients {
		if c.CreatedAt.Before(since) || m.clientUsed(id) {
			continue
		}
		n++
	}
	return n, nil
}

func (m *memStore) clientUsed(id string) bool {
	for _, g := range m.grants {
		if g.ClientID == id {
			return true
		}
	}
	return false
}

func (m *memStore) DeleteClient(_ context.Context, id string) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	if _, ok := m.clients[id]; !ok {
		return ErrNotFound
	}
	delete(m.clients, id)
	return nil
}

func (m *memStore) DeleteStale(_ context.Context, unusedBefore, endedBefore time.Time, _ int) (int64, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	var n int64
	for id, c := range m.clients {
		if c.CreatedAt.Before(unusedBefore) && !m.clientUsed(id) {
			delete(m.clients, id)
			n++
		}
	}
	for id, g := range m.grants {
		if g.RevokedAt != nil && g.RevokedAt.Before(endedBefore) {
			delete(m.grants, id)
			n++
		}
	}
	return n, nil
}
func (m *memStore) CreateClient(_ context.Context, c Client) error {
	m.clients[c.ID] = c
	return nil
}
func (m *memStore) GetClient(_ context.Context, id string) (*Client, error) {
	c, ok := m.clients[id]
	if !ok {
		return nil, ErrNotFound
	}
	return &c, nil
}
func (m *memStore) CreateGrantWithCode(_ context.Context, g Grant, codeHash, challenge, redirectURI string, exp time.Time) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	m.grants[g.ID] = &g
	m.codes[codeHash] = &memCode{grantID: g.ID, challenge: challenge, redirect: redirectURI, expires: exp}
	return nil
}
func (m *memStore) UseCode(_ context.Context, h string, _ time.Time) (*Code, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	c, ok := m.codes[h]
	if !ok {
		return nil, ErrNotFound
	}
	out := &Code{Grant: *m.grants[c.grantID], CodeChallenge: c.challenge, RedirectURI: c.redirect, ExpiresAt: c.expires}
	if c.used {
		return out, ErrCodeReused
	}
	c.used = true
	return out, nil
}
func (m *memStore) StoreRefresh(_ context.Context, h, gid string, exp time.Time) error {
	m.refresh[h] = &memRefresh{grantID: gid, expires: exp}
	return nil
}
func (m *memStore) UseRefresh(_ context.Context, h string, now time.Time) (string, time.Time, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	r, ok := m.refresh[h]
	if !ok {
		return "", time.Time{}, ErrNotFound
	}
	if r.used {
		return r.grantID, r.expires, ErrRefreshReused
	}
	if !now.Before(r.expires) {
		return "", time.Time{}, ErrNotFound
	}
	r.used = true
	return r.grantID, r.expires, nil
}
func (m *memStore) GrantOfRefresh(_ context.Context, h string) (string, error) {
	r, ok := m.refresh[h]
	if !ok {
		return "", ErrNotFound
	}
	return r.grantID, nil
}
func (m *memStore) GetGrant(_ context.Context, id string) (*Grant, error) {
	g, ok := m.grants[id]
	if !ok {
		return nil, ErrNotFound
	}
	c := *g
	return &c, nil
}
func (m *memStore) RevokeGrant(_ context.Context, id, userID string, now time.Time) (*Grant, error) {
	g, ok := m.grants[id]
	if !ok || (userID != "" && g.UserID != userID) {
		return nil, ErrNotFound
	}
	c := *g
	if g.RevokedAt == nil {
		g.RevokedAt = &now
	}
	return &c, nil
}
func (m *memStore) ListGrants(_ context.Context, userID string) ([]Grant, error) {
	var out []Grant
	for _, g := range m.grants {
		if g.UserID == userID {
			out = append(out, *g)
		}
	}
	return out, nil
}
func (m *memStore) TouchGrant(context.Context, string, time.Time) error { return nil }

const testIssuer = "https://kubeast.example.com"
const testResource = testIssuer + "/api/v1/ai/mcp"

func verifierAndChallenge() (string, string) {
	v := "dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk"
	sum := sha256.Sum256([]byte(v))
	return v, base64.RawURLEncoding.EncodeToString(sum[:])
}

type fixture struct {
	svc    *Service
	store  *memStore
	client *Client
	clock  *time.Time
}

func newFixture(t *testing.T) *fixture {
	t.Helper()
	now := time.Date(2026, 12, 10, 9, 0, 0, 0, time.UTC)
	f := &fixture{store: newMem(), clock: &now}
	f.svc = New(Config{Issuer: testIssuer, Resource: testResource}, f.store, func() time.Time { return *f.clock })
	c, err := f.svc.Register(context.Background(), "Test MCP", []string{"http://127.0.0.1:3000/cb", "https://app.example.com/cb"})
	if err != nil {
		t.Fatal(err)
	}
	f.client = c
	return f
}

func (f *fixture) approve(t *testing.T, redirect, challenge string) string {
	t.Helper()
	_, to, err := f.svc.Approve(context.Background(), Approval{UserID: "u1", Client: f.client, RedirectURI: redirect, CodeChallenge: challenge,
		State: "st", Resource: testResource, ClusterIDs: []string{"c1"}, RoleCeiling: "Read", ExpiresAt: f.clock.Add(24 * time.Hour)})
	if err != nil {
		t.Fatal(err)
	}
	u, _ := url.Parse(to)
	if u.Query().Get("state") != "st" || u.Query().Get("iss") != testIssuer {
		t.Fatalf("callback lacks state or iss: %s", to)
	}
	return u.Query().Get("code")
}

func TestCodeFlowRefreshRotates(t *testing.T) {
	f := newFixture(t)
	ctx := context.Background()
	v, ch := verifierAndChallenge()
	code := f.approve(t, "https://app.example.com/cb", ch)
	iss, err := f.svc.ExchangeCode(ctx, f.client.ID, code, v, "https://app.example.com/cb", testResource)
	if err != nil {
		t.Fatal(err)
	}
	r2, err := f.svc.Refresh(ctx, f.client.ID, iss.RefreshToken, "", testResource)
	if err != nil || r2.RefreshToken == iss.RefreshToken {
		t.Fatalf("refresh: %v", err)
	}
}

func TestWrongVerifierIsRefused(t *testing.T) {
	f := newFixture(t)
	_, ch := verifierAndChallenge()
	code := f.approve(t, "https://app.example.com/cb", ch)
	_, err := f.svc.ExchangeCode(context.Background(), f.client.ID, code, "A"+"dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjX", "https://app.example.com/cb", testResource)
	if !errors.Is(err, ErrInvalidGrant) {
		t.Fatalf("want invalid grant, got %v", err)
	}
}

func TestRedirectURIMustMatchAtExchange(t *testing.T) {
	f := newFixture(t)
	v, ch := verifierAndChallenge()
	code := f.approve(t, "https://app.example.com/cb", ch)
	_, err := f.svc.ExchangeCode(context.Background(), f.client.ID, code, v, "https://app.example.com/other", testResource)
	if !errors.Is(err, ErrInvalidGrant) {
		t.Fatalf("want invalid grant, got %v", err)
	}
}

func TestCodeUsedTwiceRevokesTheGrant(t *testing.T) {
	f := newFixture(t)
	ctx := context.Background()
	v, ch := verifierAndChallenge()
	code := f.approve(t, "https://app.example.com/cb", ch)
	iss, err := f.svc.ExchangeCode(ctx, f.client.ID, code, v, "https://app.example.com/cb", testResource)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := f.svc.ExchangeCode(ctx, f.client.ID, code, v, "https://app.example.com/cb", testResource); !errors.Is(err, ErrInvalidGrant) {
		t.Fatalf("second use: %v", err)
	}
	g, ok, _ := f.svc.MayMint(ctx, iss.Grant.ID)
	if ok || g.RevokedAt == nil {
		t.Fatal("grant should be revoked after a code was used twice")
	}
	if _, err := f.svc.Refresh(ctx, f.client.ID, iss.RefreshToken, "", ""); !errors.Is(err, ErrInvalidGrant) {
		t.Fatalf("refresh of a revoked grant: %v", err)
	}
}

func TestCodeExpires(t *testing.T) {
	f := newFixture(t)
	v, ch := verifierAndChallenge()
	code := f.approve(t, "https://app.example.com/cb", ch)
	*f.clock = f.clock.Add(CodeTTL + time.Second)
	if _, err := f.svc.ExchangeCode(context.Background(), f.client.ID, code, v, "https://app.example.com/cb", testResource); !errors.Is(err, ErrInvalidGrant) {
		t.Fatalf("expired code: %v", err)
	}
}

func TestRefreshReuseRevokesTheWholeGrant(t *testing.T) {
	f := newFixture(t)
	ctx := context.Background()
	v, ch := verifierAndChallenge()
	code := f.approve(t, "https://app.example.com/cb", ch)
	first, _ := f.svc.ExchangeCode(ctx, f.client.ID, code, v, "https://app.example.com/cb", testResource)
	second, err := f.svc.Refresh(ctx, f.client.ID, first.RefreshToken, "", "")
	if err != nil {
		t.Fatal(err)
	}
	// the spent token comes back (a copy used it)
	if _, err := f.svc.Refresh(ctx, f.client.ID, first.RefreshToken, "", ""); !errors.Is(err, ErrInvalidGrant) {
		t.Fatalf("reuse: %v", err)
	}
	// the newest token of the same grant is dead too
	if _, err := f.svc.Refresh(ctx, f.client.ID, second.RefreshToken, "", ""); !errors.Is(err, ErrInvalidGrant) {
		t.Fatalf("the grant should be revoked: %v", err)
	}
	if _, ok, _ := f.svc.MayMint(ctx, first.Grant.ID); ok {
		t.Fatal("no access token may be minted for a revoked grant")
	}
}

func TestRefreshCannotWidenScopeOrResource(t *testing.T) {
	f := newFixture(t)
	ctx := context.Background()
	v, ch := verifierAndChallenge()
	code := f.approve(t, "https://app.example.com/cb", ch)
	first, _ := f.svc.ExchangeCode(ctx, f.client.ID, code, v, "https://app.example.com/cb", testResource)
	if _, err := f.svc.Refresh(ctx, f.client.ID, first.RefreshToken, ScopeRead+" "+ScopeWrite, ""); !errors.Is(err, ErrInvalidScope) {
		t.Fatalf("widening the scope: %v", err)
	}
	// the refused request used the token up; take a new grant for the next case
	code = f.approve(t, "https://app.example.com/cb", ch)
	second, _ := f.svc.ExchangeCode(ctx, f.client.ID, code, v, "https://app.example.com/cb", testResource)
	if _, err := f.svc.Refresh(ctx, f.client.ID, second.RefreshToken, "", "https://other.example.com/mcp"); !errors.Is(err, ErrInvalidTarget) {
		t.Fatalf("another resource: %v", err)
	}
}

func TestRefreshByAnotherClientIsRefused(t *testing.T) {
	f := newFixture(t)
	ctx := context.Background()
	v, ch := verifierAndChallenge()
	code := f.approve(t, "https://app.example.com/cb", ch)
	first, _ := f.svc.ExchangeCode(ctx, f.client.ID, code, v, "https://app.example.com/cb", testResource)
	if _, err := f.svc.Refresh(ctx, "kbo_other", first.RefreshToken, "", ""); !errors.Is(err, ErrInvalidGrant) {
		t.Fatalf("another client: %v", err)
	}
}

func TestRevokeEndsTheGrant(t *testing.T) {
	f := newFixture(t)
	ctx := context.Background()
	v, ch := verifierAndChallenge()
	code := f.approve(t, "https://app.example.com/cb", ch)
	first, _ := f.svc.ExchangeCode(ctx, f.client.ID, code, v, "https://app.example.com/cb", testResource)
	g, err := f.svc.Revoke(ctx, f.client.ID, first.RefreshToken)
	if err != nil || g == nil {
		t.Fatalf("revoke: %v %v", g, err)
	}
	if _, ok, _ := f.svc.MayMint(ctx, first.Grant.ID); ok {
		t.Fatal("revoked grant still mints")
	}
	if g, err := f.svc.Revoke(ctx, f.client.ID, "kbr_unknown"); g != nil || err != nil {
		t.Fatalf("an unknown token is no error: %v %v", g, err)
	}
}

func TestRedirectRules(t *testing.T) {
	for _, ok := range []string{"https://a.example.com/cb", "http://127.0.0.1:8080/cb", "http://localhost/cb", "http://[::1]:9/cb"} {
		if err := ValidateRedirectURI(ok); err != nil {
			t.Errorf("%s: %v", ok, err)
		}
	}
	for _, bad := range []string{"", "http://example.com/cb", "https://a.example.com/cb#x", "https://u:p@a.example.com/cb", "/cb", "myapp://cb", "javascript:alert(1)"} {
		if err := ValidateRedirectURI(bad); err == nil {
			t.Errorf("%q should be refused", bad)
		}
	}
}

func TestRedirectMatching(t *testing.T) {
	reg := []string{"http://127.0.0.1:3000/cb", "https://app.example.com/cb"}
	for want, in := range map[bool][]string{
		true:  {"http://127.0.0.1:3000/cb", "http://127.0.0.1:51234/cb", "https://app.example.com/cb"},
		false: {"http://127.0.0.1:3000/other", "https://app.example.com:444/cb", "https://app.example.com/cb/", "https://app.example.com/cb?x=1", "http://localhost:3000/cb", "http://app.example.com/cb", "https://evil.example.com/cb"},
	} {
		for _, p := range in {
			if got := redirectMatches(reg, p); got != want {
				t.Errorf("%s: got %v want %v", p, got, want)
			}
		}
	}
}

func TestAuthorizeChecks(t *testing.T) {
	f := newFixture(t)
	_, ch := verifierAndChallenge()
	good := AuthorizeParams{ResponseType: "code", ClientID: f.client.ID, RedirectURI: "https://app.example.com/cb", CodeChallenge: ch, CodeChallengeMethod: "S256", Resource: testResource}
	if _, _, err := f.svc.CheckAuthorize(good); err != nil {
		t.Fatal(err)
	}
	cases := map[string]func(p *AuthorizeParams){
		"plain PKCE":     func(p *AuthorizeParams) { p.CodeChallengeMethod = "plain" },
		"no PKCE":        func(p *AuthorizeParams) { p.CodeChallenge = ""; p.CodeChallengeMethod = "" },
		"short":          func(p *AuthorizeParams) { p.CodeChallenge = "abc" },
		"token response": func(p *AuthorizeParams) { p.ResponseType = "token" },
		"other resource": func(p *AuthorizeParams) { p.Resource = "https://evil.example.com/mcp" },
		"odd scope":      func(p *AuthorizeParams) { p.Scope = "admin" },
	}
	for name, mut := range cases {
		p := good
		mut(&p)
		_, _, err := f.svc.CheckAuthorize(p)
		var re *RedirectError
		if !errors.As(err, &re) {
			t.Errorf("%s: want a redirect error, got %v", name, err)
		}
	}
	if _, err := f.svc.ResolveClient(context.Background(), f.client.ID, "https://evil.example.com/cb"); err == nil {
		t.Error("an address the client did not register must be refused before any redirect")
	}
	if _, err := f.svc.ResolveClient(context.Background(), "kbo_nope", "https://app.example.com/cb"); !errors.Is(err, ErrInvalidClient) {
		t.Errorf("unknown client: %v", err)
	}
}

func TestRegisterRules(t *testing.T) {
	f := newFixture(t)
	ctx := context.Background()
	if _, err := f.svc.Register(ctx, "", []string{"https://a.example.com/cb"}); err == nil {
		t.Error("a name is required")
	}
	if _, err := f.svc.Register(ctx, "x", nil); err == nil {
		t.Error("an address is required")
	}
	if _, err := f.svc.Register(ctx, "x", []string{"http://evil.example.com/cb"}); err == nil {
		t.Error("plain http off loopback")
	}
	for i := len(f.store.clients); i < MaxClients; i++ {
		f.store.clients["kbo_fill"+time.Duration(i).String()] = Client{ID: "kbo_fill" + time.Duration(i).String(), CreatedAt: *f.clock}
	}
	if _, err := f.svc.Register(ctx, "x", []string{"https://a.example.com/cb"}); !errors.Is(err, ErrTooManyClients) {
		t.Errorf("the registry is capped: %v", err)
	}
}

func TestTheCapIsNotAPermanentLockOut(t *testing.T) {
	f := newFixture(t)
	ctx := context.Background()
	for i := 0; i < MaxClients; i++ {
		id := "kbo_fill" + time.Duration(i).String()
		f.store.clients[id] = Client{ID: id, CreatedAt: *f.clock}
	}
	if _, err := f.svc.Register(ctx, "x", []string{"https://a.example.com/cb"}); !errors.Is(err, ErrTooManyClients) {
		t.Fatalf("full: %v", err)
	}
	*f.clock = f.clock.Add(RegisterWindow + time.Minute)
	if _, err := f.svc.Register(ctx, "x", []string{"https://a.example.com/cb"}); err != nil {
		t.Errorf("registrations nobody used stop counting after the window: %v", err)
	}
}

// One address at the gateway's registration rate makes fewer than the cap in the window, so it cannot keep the registry
// full alone. The rate and the burst are read from the chart's gateway template, so a change there is held to the cap.
func TestOneAddressAtTheGatewayRateStaysUnderTheCap(t *testing.T) {
	chart, err := os.ReadFile("../../../../helm/kubeast/templates/_helpers.tpl")
	if err != nil {
		t.Fatal(err)
	}
	rate := regexp.MustCompile(`zone=oauth_register:\w+ rate=(\d+)r/m`).FindSubmatch(chart)
	burst := regexp.MustCompile(`limit_req zone=oauth_register burst=(\d+)`).FindSubmatch(chart)
	if rate == nil || burst == nil {
		t.Fatal("the chart's gateway has no oauth_register rate and burst to read")
	}
	perMinute, _ := strconv.Atoi(string(rate[1]))
	extra, _ := strconv.Atoi(string(burst[1]))
	if got := extra + perMinute*int(RegisterWindow/time.Minute); got >= MaxClients {
		t.Errorf("one address makes %d registrations in %v, the cap is %d", got, RegisterWindow, MaxClients)
	}
}

func TestSweepRemovesUnusedClientsAndKeepsUsedOnes(t *testing.T) {
	f := newFixture(t)
	ctx := context.Background()
	_, ch := verifierAndChallenge()
	f.approve(t, "https://app.example.com/cb", ch)
	f.store.clients["kbo_old"] = Client{ID: "kbo_old", CreatedAt: f.clock.Add(-2 * UnusedClientTTL)}
	f.store.clients["kbo_new"] = Client{ID: "kbo_new", CreatedAt: *f.clock}
	n, err := f.svc.Sweep(ctx)
	if err != nil || n != 1 {
		t.Fatalf("swept %d, %v", n, err)
	}
	if _, ok := f.store.clients["kbo_old"]; ok {
		t.Error("an old unused client is removed")
	}
	if _, ok := f.store.clients["kbo_new"]; !ok {
		t.Error("a new client stays")
	}
	if _, ok := f.store.clients[f.client.ID]; !ok {
		t.Error("a client with a grant stays")
	}
}

func TestAdministratorDeleteClient(t *testing.T) {
	f := newFixture(t)
	if err := f.svc.DeleteClient(context.Background(), f.client.ID); err != nil {
		t.Fatal(err)
	}
	if err := f.svc.DeleteClient(context.Background(), f.client.ID); !errors.Is(err, ErrNotFound) {
		t.Errorf("a second delete: %v", err)
	}
}

func TestWriteIsNotOfferedOrGrantedWithTheWriteToolsOff(t *testing.T) {
	f := newFixture(t)
	_, ch := verifierAndChallenge()
	_, _, err := f.svc.Approve(context.Background(), Approval{UserID: "u1", Client: f.client, RedirectURI: "https://app.example.com/cb", CodeChallenge: ch,
		State: "st", Resource: testResource, ClusterIDs: []string{"c1"}, RoleCeiling: "Write", ExpiresAt: f.clock.Add(time.Hour)})
	if err == nil {
		t.Error("Write is refused while the MCP write tools are off")
	}
}
