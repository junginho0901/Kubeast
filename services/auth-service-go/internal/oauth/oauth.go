// Package oauth is the authorization server MCP clients sign in through
// (chart mcp.oauth.enabled): OAuth 2.1 authorization code with PKCE S256,
// public clients, a token endpoint apart from the API key exchange, refresh
// tokens used once, and a grant a person narrows to some clusters and a role
// ceiling and can revoke.
//
// The package holds the rules and the state machine over a Store; the HTTP
// side and the access token itself (the same kind an API key is exchanged
// for) are in the handler package.
package oauth

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"crypto/subtle"
	"encoding/base64"
	"encoding/hex"
	"errors"
	"fmt"
	"net"
	"net/url"
	"regexp"
	"strings"
	"time"

	"github.com/google/uuid"
)

// Errors a caller maps to an OAuth error code.
var (
	ErrNotFound       = errors.New("oauth: not found")
	ErrInvalidClient  = errors.New("oauth: unknown client")
	ErrInvalidRequest = errors.New("oauth: invalid request")
	ErrInvalidGrant   = errors.New("oauth: invalid grant")
	ErrInvalidTarget  = errors.New("oauth: invalid resource")
	ErrInvalidScope   = errors.New("oauth: invalid scope")
	// ErrCodeReused: a code that was already used came back. The grant it made is revoked.
	ErrCodeReused = errors.New("oauth: code already used")
	// ErrRefreshReused: a refresh token that was already used came back. The grant is revoked.
	ErrRefreshReused = errors.New("oauth: refresh token already used")
	// ErrTooManyClients: the registry is full (dynamic registration is open to anyone who can reach the gateway).
	ErrTooManyClients = errors.New("oauth: too many registered clients")
)

const (
	// Scopes: what a grant's role ceiling is named in a request and an answer.
	ScopeRead  = "mcp:read"
	ScopeWrite = "mcp:write"

	CodeTTL = 60 * time.Second
	// MaxClients is how many registrations that no grant has been made for, made in the last RegisterWindow, are
	// taken. The gateway lets one address register 6 a minute (burst 5), 365 in the first hour, so one address cannot
	// fill it, and the window is short so a few addresses cannot keep it full for long: the number is a rate, never a
	// permanent fill. A client nobody signed in with is deleted once it is older than UnusedClientTTL.
	MaxClients      = 500
	RegisterWindow  = time.Hour
	UnusedClientTTL = 24 * time.Hour
	EndedGrantKeep  = 30 * 24 * time.Hour
	sweepBatch      = 500
	MaxRedirects    = 5
	MaxClientName   = 64
	MaxRedirectLen  = 512
	MaxStateLen     = 512
)

// Client is a registered MCP client (public: it holds no secret).
type Client struct {
	ID           string
	Name         string
	RedirectURIs []string
	CreatedAt    time.Time
}

// Grant is what a person agreed to: which client, which clusters, up to which
// role, until when.
type Grant struct {
	ID          string     `json:"id"`
	ClientID    string     `json:"client_id"`
	ClientName  string     `json:"client_name"`
	UserID      string     `json:"-"`
	Resource    string     `json:"resource"`
	ClusterIDs  []string   `json:"cluster_ids"`
	RoleCeiling string     `json:"role_ceiling"`
	ExpiresAt   time.Time  `json:"expires_at"`
	CreatedAt   time.Time  `json:"created_at"`
	LastUsedAt  *time.Time `json:"last_used_at,omitempty"`
	RevokedAt   *time.Time `json:"revoked_at,omitempty"`
}

// Scope is the grant's scope string, from its role ceiling.
func (g *Grant) Scope() string {
	return ScopeForCeiling(g.RoleCeiling)
}

// ScopeForCeiling is the scope string of a role ceiling: Read is mcp:read, anything higher also mcp:write.
func ScopeForCeiling(ceiling string) string {
	if ceiling == "Read" {
		return ScopeRead
	}
	return ScopeRead + " " + ScopeWrite
}

// Active: not revoked and not past its expiry.
func (g *Grant) Active(now time.Time) bool {
	return g.RevokedAt == nil && now.Before(g.ExpiresAt)
}

// Code is a stored authorization code (by hash) with what it was issued against.
type Code struct {
	Grant         Grant
	CodeChallenge string
	RedirectURI   string
	ExpiresAt     time.Time
}

// Store keeps the state. Codes and refresh tokens are stored as SHA-256 hashes only.
type Store interface {
	// CountUnusedClients counts the clients registered since a time that no grant has been made for.
	CountUnusedClients(ctx context.Context, since time.Time) (int, error)
	CreateClient(ctx context.Context, c Client) error
	// DeleteClient removes a client with its grants, codes and refresh tokens; an unknown id is ErrNotFound.
	DeleteClient(ctx context.Context, id string) error
	// DeleteStale removes, at most batch rows a statement, the clients registered before unusedBefore that no grant was
	// made for, the grants that ended (revoked or expired) before endedBefore, and the codes that expired before
	// endedBefore. It returns how many rows went.
	DeleteStale(ctx context.Context, unusedBefore, endedBefore time.Time, batch int) (int64, error)
	GetClient(ctx context.Context, id string) (*Client, error)
	// CreateGrantWithCode stores the grant and its one-use code together.
	CreateGrantWithCode(ctx context.Context, g Grant, codeHash, challenge, redirectURI string, codeExpires time.Time) error
	// UseCode marks the code used and returns it. A code used before answers ErrCodeReused with the code (its grant id
	// is what is revoked); an unknown one ErrNotFound.
	UseCode(ctx context.Context, codeHash string, now time.Time) (*Code, error)
	StoreRefresh(ctx context.Context, tokenHash, grantID string, expires time.Time) error
	// UseRefresh marks the refresh token used and returns its grant id. A token used before answers
	// ErrRefreshReused with the grant id; an unknown one ErrNotFound.
	UseRefresh(ctx context.Context, tokenHash string, now time.Time) (grantID string, expires time.Time, err error)
	// GrantOfRefresh names the grant a refresh token belongs to, used or not.
	GrantOfRefresh(ctx context.Context, tokenHash string) (string, error)
	GetGrant(ctx context.Context, id string) (*Grant, error)
	// RevokeGrant revokes grant id; a set userID limits it to that person's grant. It returns the grant as it was, or
	// ErrNotFound.
	RevokeGrant(ctx context.Context, id, userID string, now time.Time) (*Grant, error)
	ListGrants(ctx context.Context, userID string) ([]Grant, error)
	TouchGrant(ctx context.Context, id string, now time.Time) error
}

// Config of the server.
type Config struct {
	// Issuer is the gateway's public origin, "https://host" (no path, no trailing slash).
	Issuer string
	// Resource is the MCP server's canonical address, Issuer + "/api/v1/ai/mcp".
	Resource string
	// WriteTools: the MCP server offers write tools (chart mcp.writeTools). Off, no grant is made above Read and the
	// write scope is not offered, since a Write token reaches more than the MCP tools.
	WriteTools bool
}

// Service is the state machine.
type Service struct {
	cfg   Config
	store Store
	now   func() time.Time
}

// New makes a Service. now may be nil.
func New(cfg Config, store Store, now func() time.Time) *Service {
	if now == nil {
		now = time.Now
	}
	return &Service{cfg: cfg, store: store, now: now}
}

// Config returns the server's addresses.
func (s *Service) Config() Config { return s.cfg }

// HashSecret is how a code or a refresh token is stored.
func HashSecret(v string) string {
	sum := sha256.Sum256([]byte(v))
	return hex.EncodeToString(sum[:])
}

func newSecret(prefix string) (string, error) {
	raw := make([]byte, 32)
	if _, err := rand.Read(raw); err != nil {
		return "", err
	}
	return prefix + base64.RawURLEncoding.EncodeToString(raw), nil
}

// ---- registration ----

// ValidateRedirectURI is the rule for an address a client may be sent back to:
// https, or http on a loopback address (a native client's local listener);
// absolute, no fragment, no user info.
func ValidateRedirectURI(raw string) error {
	if raw == "" || len(raw) > MaxRedirectLen {
		return fmt.Errorf("%w: redirect_uri is empty or longer than %d", ErrInvalidRequest, MaxRedirectLen)
	}
	u, err := url.Parse(raw)
	if err != nil || !u.IsAbs() || u.Host == "" {
		return fmt.Errorf("%w: redirect_uri is not an absolute address", ErrInvalidRequest)
	}
	if u.Fragment != "" || strings.Contains(raw, "#") || u.User != nil {
		return fmt.Errorf("%w: redirect_uri has a fragment or user info", ErrInvalidRequest)
	}
	switch u.Scheme {
	case "https":
		return nil
	case "http":
		if isLoopbackHost(u.Hostname()) {
			return nil
		}
	}
	return fmt.Errorf("%w: redirect_uri must be https, or http on a loopback address", ErrInvalidRequest)
}

func isLoopbackHost(h string) bool {
	if h == "localhost" {
		return true
	}
	ip := net.ParseIP(h)
	return ip != nil && ip.IsLoopback()
}

// redirectMatches: the presented address equals a registered one exactly; for
// a loopback http address the port may differ (OAuth 2.1 §2.3.1), nothing else.
func redirectMatches(registered []string, presented string) bool {
	pu, err := url.Parse(presented)
	if err != nil {
		return false
	}
	for _, reg := range registered {
		if subtle.ConstantTimeCompare([]byte(reg), []byte(presented)) == 1 {
			return true
		}
		ru, err := url.Parse(reg)
		if err != nil || ru.Scheme != "http" || pu.Scheme != "http" {
			continue
		}
		if !isLoopbackHost(ru.Hostname()) || ru.Hostname() != pu.Hostname() {
			continue
		}
		if ru.Path == pu.Path && ru.RawQuery == pu.RawQuery {
			return true
		}
	}
	return false
}

// Register stores a new public client (RFC 7591) and returns it.
func (s *Service) Register(ctx context.Context, name string, redirectURIs []string) (*Client, error) {
	name = strings.TrimSpace(name)
	if name == "" || len([]rune(name)) > MaxClientName {
		return nil, fmt.Errorf("%w: client_name is required (up to %d characters)", ErrInvalidRequest, MaxClientName)
	}
	if len(redirectURIs) == 0 || len(redirectURIs) > MaxRedirects {
		return nil, fmt.Errorf("%w: redirect_uris takes 1 to %d addresses", ErrInvalidRequest, MaxRedirects)
	}
	seen := map[string]bool{}
	var uris []string
	for _, r := range redirectURIs {
		if err := ValidateRedirectURI(r); err != nil {
			return nil, err
		}
		if !seen[r] {
			seen[r] = true
			uris = append(uris, r)
		}
	}
	n, err := s.store.CountUnusedClients(ctx, s.now().UTC().Add(-RegisterWindow))
	if err != nil {
		return nil, err
	}
	if n >= MaxClients {
		return nil, ErrTooManyClients
	}
	c := Client{ID: "kbo_" + uuid.NewString(), Name: name, RedirectURIs: uris, CreatedAt: s.now().UTC()}
	if err := s.store.CreateClient(ctx, c); err != nil {
		return nil, err
	}
	return &c, nil
}

// ---- authorization ----

// AuthorizeParams are the query of /authorize.
type AuthorizeParams struct {
	ResponseType        string
	ClientID            string
	RedirectURI         string
	CodeChallenge       string
	CodeChallengeMethod string
	State               string
	Resource            string
	Scope               string
}

var challengeRe = regexp.MustCompile(`^[A-Za-z0-9_-]{43}$`)
var verifierRe = regexp.MustCompile(`^[A-Za-z0-9._~-]{43,128}$`)

// ReusedError: a spent code or refresh token came back and its grant was revoked. It reads as ErrInvalidGrant to a
// client; the caller audits it.
type ReusedError struct {
	GrantID string
	Refresh bool
}

func (e *ReusedError) Error() string   { return ErrInvalidGrant.Error() + " (reused, grant revoked)" }
func (e *ReusedError) Is(t error) bool { return t == ErrInvalidGrant }

// RedirectError is a request fault the client is sent back with (the client and
// the address were fine).
type RedirectError struct {
	Code        string
	Description string
}

func (e *RedirectError) Error() string { return e.Code + ": " + e.Description }

// ResolveClient is the first check of an authorization request: the client is
// registered and the address is one of its own. A fault here is shown to the
// person, never redirected to.
func (s *Service) ResolveClient(ctx context.Context, clientID, redirectURI string) (*Client, error) {
	if clientID == "" || redirectURI == "" {
		return nil, fmt.Errorf("%w: client_id and redirect_uri are required", ErrInvalidRequest)
	}
	c, err := s.store.GetClient(ctx, clientID)
	if errors.Is(err, ErrNotFound) {
		return nil, ErrInvalidClient
	}
	if err != nil {
		return nil, err
	}
	if !redirectMatches(c.RedirectURIs, redirectURI) {
		return nil, fmt.Errorf("%w: redirect_uri is not one the client registered", ErrInvalidRequest)
	}
	return c, nil
}

// CheckAuthorize is the rest of the request, once the client and address are
// right. A fault comes back as a *RedirectError.
func (s *Service) CheckAuthorize(p AuthorizeParams) (resource, scope string, err error) {
	if p.ResponseType != "code" {
		return "", "", &RedirectError{"unsupported_response_type", "only response_type=code"}
	}
	if p.CodeChallengeMethod != "S256" {
		return "", "", &RedirectError{"invalid_request", "code_challenge_method must be S256"}
	}
	if !challengeRe.MatchString(p.CodeChallenge) {
		return "", "", &RedirectError{"invalid_request", "code_challenge is missing or not an S256 challenge"}
	}
	if len(p.State) > MaxStateLen {
		return "", "", &RedirectError{"invalid_request", "state is too long"}
	}
	resource, err = s.checkResource(p.Resource)
	if err != nil {
		return "", "", &RedirectError{"invalid_target", "resource is not this server's MCP address"}
	}
	scope, err = parseScope(p.Scope)
	if err != nil {
		return "", "", &RedirectError{"invalid_scope", "scope is mcp:read or mcp:write"}
	}
	if scope == ScopeWrite && !s.cfg.WriteTools {
		return "", "", &RedirectError{"invalid_scope", "the write scope is not offered by this server"}
	}
	return resource, scope, nil
}

func (s *Service) checkResource(r string) (string, error) {
	r = strings.TrimSpace(r)
	if r == "" {
		return s.cfg.Resource, nil
	}
	if strings.TrimRight(r, "/") != s.cfg.Resource {
		return "", ErrInvalidTarget
	}
	return s.cfg.Resource, nil
}

// parseScope returns the highest scope asked for ("" asks for the read scope).
func parseScope(raw string) (string, error) {
	out := ScopeRead
	for _, f := range strings.Fields(raw) {
		switch f {
		case ScopeRead:
		case ScopeWrite:
			out = ScopeWrite
		default:
			return "", ErrInvalidScope
		}
	}
	return out, nil
}

// Approval is what a person chose on the consent page.
type Approval struct {
	UserID        string
	Client        *Client
	RedirectURI   string
	CodeChallenge string
	State         string
	Resource      string
	ClusterIDs    []string
	RoleCeiling   string // Read or Write
	ExpiresAt     time.Time
}

// Approve stores the grant and a code and returns the grant's id and the address to send the person's browser to.
func (s *Service) Approve(ctx context.Context, a Approval) (grantID, to string, err error) {
	if len(a.ClusterIDs) == 0 {
		return "", "", fmt.Errorf("%w: pick at least one cluster", ErrInvalidRequest)
	}
	if a.RoleCeiling != "Read" && a.RoleCeiling != "Write" {
		return "", "", fmt.Errorf("%w: role_ceiling is Read or Write", ErrInvalidRequest)
	}
	if a.RoleCeiling == "Write" && !s.cfg.WriteTools {
		return "", "", fmt.Errorf("%w: this server grants Read only", ErrInvalidRequest)
	}
	code, err := newSecret("kbc_")
	if err != nil {
		return "", "", err
	}
	now := s.now().UTC()
	g := Grant{ID: uuid.NewString(), ClientID: a.Client.ID, UserID: a.UserID, Resource: a.Resource,
		ClusterIDs: a.ClusterIDs, RoleCeiling: a.RoleCeiling, ExpiresAt: a.ExpiresAt.UTC(), CreatedAt: now}
	if err := s.store.CreateGrantWithCode(ctx, g, HashSecret(code), a.CodeChallenge, a.RedirectURI, now.Add(CodeTTL)); err != nil {
		return "", "", err
	}
	to, err = s.callback(a.RedirectURI, url.Values{"code": {code}}, a.State)
	return g.ID, to, err
}

// Sweep deletes what no one can use any more: clients nobody signed in with for UnusedClientTTL, grants that ended
// EndedGrantKeep ago (their codes and refresh tokens go with them) and expired codes. It returns how many rows went.
func (s *Service) Sweep(ctx context.Context) (int64, error) {
	now := s.now().UTC()
	var total int64
	for ctx.Err() == nil {
		n, err := s.store.DeleteStale(ctx, now.Add(-UnusedClientTTL), now.Add(-EndedGrantKeep), sweepBatch)
		total += n
		if err != nil {
			return total, err
		}
		if n < sweepBatch {
			break
		}
	}
	return total, ctx.Err()
}

// DeleteClient removes a client and everything made for it (an administrator's way to empty the registry).
func (s *Service) DeleteClient(ctx context.Context, id string) error {
	return s.store.DeleteClient(ctx, id)
}

// DenyURL is the address a refusal sends the browser to.
func (s *Service) DenyURL(redirectURI, state string) (string, error) {
	return s.callback(redirectURI, url.Values{"error": {"access_denied"}}, state)
}

// ErrorURL sends a RedirectError back to the client.
func (s *Service) ErrorURL(redirectURI, state string, e *RedirectError) (string, error) {
	return s.callback(redirectURI, url.Values{"error": {e.Code}, "error_description": {e.Description}}, state)
}

// callback adds the answer, the state and iss (RFC 9207) to the client's address.
func (s *Service) callback(redirectURI string, v url.Values, state string) (string, error) {
	u, err := url.Parse(redirectURI)
	if err != nil {
		return "", err
	}
	q := u.Query()
	for k, vals := range v {
		q[k] = vals
	}
	if state != "" {
		q.Set("state", state)
	}
	q.Set("iss", s.cfg.Issuer)
	u.RawQuery = q.Encode()
	return u.String(), nil
}

// ---- token endpoint ----

// Issued is the result of a code or a refresh exchange: the grant to mint an
// access token for, and a new refresh token.
type Issued struct {
	Grant        *Grant
	RefreshToken string
}

// ExchangeCode trades a code for the grant. The checks, in the order a
// stolen code fails them: the code is known and unused (a used one revokes
// its grant), the client and address are the ones it was issued to, and the
// verifier hashes to the challenge.
func (s *Service) ExchangeCode(ctx context.Context, clientID, code, verifier, redirectURI, resource string) (*Issued, error) {
	now := s.now()
	if code == "" || !verifierRe.MatchString(verifier) {
		return nil, fmt.Errorf("%w: code and a code_verifier of 43 to 128 characters are required", ErrInvalidGrant)
	}
	c, err := s.store.UseCode(ctx, HashSecret(code), now)
	switch {
	case errors.Is(err, ErrCodeReused):
		if c != nil {
			_, _ = s.store.RevokeGrant(ctx, c.Grant.ID, "", now)
			return nil, &ReusedError{GrantID: c.Grant.ID}
		}
		return nil, ErrInvalidGrant
	case errors.Is(err, ErrNotFound):
		return nil, ErrInvalidGrant
	case err != nil:
		return nil, err
	}
	if !now.Before(c.ExpiresAt) || !c.Grant.Active(now) {
		return nil, ErrInvalidGrant
	}
	if c.Grant.ClientID != clientID || subtle.ConstantTimeCompare([]byte(c.RedirectURI), []byte(redirectURI)) != 1 {
		return nil, ErrInvalidGrant
	}
	sum := sha256.Sum256([]byte(verifier))
	want := base64.RawURLEncoding.EncodeToString(sum[:])
	if subtle.ConstantTimeCompare([]byte(want), []byte(c.CodeChallenge)) != 1 {
		return nil, ErrInvalidGrant
	}
	if _, err := s.checkResource(resource); err != nil {
		return nil, ErrInvalidTarget
	}
	return s.newRefresh(ctx, &c.Grant)
}

func (s *Service) newRefresh(ctx context.Context, g *Grant) (*Issued, error) {
	rt, err := newSecret("kbr_")
	if err != nil {
		return nil, err
	}
	if err := s.store.StoreRefresh(ctx, HashSecret(rt), g.ID, g.ExpiresAt); err != nil {
		return nil, err
	}
	return &Issued{Grant: g, RefreshToken: rt}, nil
}

// Refresh trades a refresh token for a new one (the old one is used up). A
// refresh token presented a second time revokes the whole grant: either the
// client or whoever copied the token is using a spent one. scope and resource
// may only repeat or narrow what the grant has.
func (s *Service) Refresh(ctx context.Context, clientID, refreshToken, scope, resource string) (*Issued, error) {
	now := s.now()
	if refreshToken == "" {
		return nil, ErrInvalidGrant
	}
	gid, _, err := s.store.UseRefresh(ctx, HashSecret(refreshToken), now)
	switch {
	case errors.Is(err, ErrRefreshReused):
		if gid != "" {
			_, _ = s.store.RevokeGrant(ctx, gid, "", now)
			return nil, &ReusedError{GrantID: gid, Refresh: true}
		}
		return nil, ErrInvalidGrant
	case errors.Is(err, ErrNotFound):
		return nil, ErrInvalidGrant
	case err != nil:
		return nil, err
	}
	g, err := s.store.GetGrant(ctx, gid)
	if errors.Is(err, ErrNotFound) {
		return nil, ErrInvalidGrant
	}
	if err != nil {
		return nil, err
	}
	if g.ClientID != clientID || !g.Active(now) {
		return nil, ErrInvalidGrant
	}
	if _, err := s.checkResource(resource); err != nil || (resource != "" && g.Resource != s.cfg.Resource) {
		return nil, ErrInvalidTarget
	}
	if strings.TrimSpace(scope) != "" {
		asked, err := parseScope(scope)
		if err != nil {
			return nil, ErrInvalidScope
		}
		if asked == ScopeWrite && g.RoleCeiling == "Read" {
			return nil, ErrInvalidScope
		}
	}
	return s.newRefresh(ctx, g)
}

// Revoke ends the grant a refresh token belongs to (RFC 7009). An unknown token
// is no error. It returns the grant revoked, or nil.
func (s *Service) Revoke(ctx context.Context, clientID, token string) (*Grant, error) {
	now := s.now()
	gid, err := s.store.GrantOfRefresh(ctx, HashSecret(token))
	if errors.Is(err, ErrNotFound) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	g, err := s.store.GetGrant(ctx, gid)
	if err != nil || g.ClientID != clientID {
		return nil, nil
	}
	return s.store.RevokeGrant(ctx, gid, "", now)
}

// MayMint: the grant can still have an access token made for it.
func (s *Service) MayMint(ctx context.Context, id string) (*Grant, bool, error) {
	g, err := s.store.GetGrant(ctx, id)
	if errors.Is(err, ErrNotFound) {
		return nil, false, nil
	}
	if err != nil {
		return nil, false, err
	}
	return g, g.Active(s.now()), nil
}

// Touch records a use.
func (s *Service) Touch(ctx context.Context, id string) error {
	return s.store.TouchGrant(ctx, id, s.now().UTC())
}

// List is a person's grants.
func (s *Service) List(ctx context.Context, userID string) ([]Grant, error) {
	return s.store.ListGrants(ctx, userID)
}

// RevokeOwn ends one of the person's own grants.
func (s *Service) RevokeOwn(ctx context.Context, id, userID string) (*Grant, error) {
	return s.store.RevokeGrant(ctx, id, userID, s.now().UTC())
}
