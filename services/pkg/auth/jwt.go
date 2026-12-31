package auth

import (
	"context"
	"crypto/rsa"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"math/big"
	"net/http"
	"strings"
	"sync"
	"time"

	"github.com/golang-jwt/jwt/v5"

	"github.com/junginho0901/kubeast/services/pkg/response"
)

// ErrUnknownKid is returned when the token's kid is not in the JWKS.
var ErrUnknownKid = errors.New("signing key not found")

// jwksRefetchMinInterval bounds how often an unknown kid or a bad signature can
// trigger a JWKS fetch, so a flood of garbage tokens cannot hammer auth-service.
const jwksRefetchMinInterval = 10 * time.Second

// minRSAKeyBits is the smallest JWKS key a token is checked with, as auth-service signs only with keys of 2048 bits or
// more (NIST SP 800-57 Part 1). A smaller one is left out of the cached keys and logged at each fetch.
const minRSAKeyBits = 2048

// TokenPayload contains the validated JWT claims.
type TokenPayload struct {
	UserID string
	Email  string            // populated from "email" claim (for audit logs)
	Role   string            // 하위호환 유지
	Perms  PermissionMatrix  // per-cluster permission matrix (cluster id → perms, "*" = all)
	Roles  map[string]string // "roles" claim: cluster id → role name, for impersonation groups
	// Namespaces is the "ns" claim: cluster id → the namespaces the grant there
	// is limited to. A cluster with no entry is unrestricted (the whole cluster).
	Namespaces map[string][]string
	// TokenVersion is the "tv" claim: the user's token_version when the token
	// was issued. auth-service bumps the stored version to revoke tokens.
	TokenVersion int
	// AuthTime is the "auth_time" claim (unix seconds): when the user last
	// proved their identity (password or SSO login). A refresh carries it over
	// unchanged so auth-service can cap the session's absolute lifetime
	// (OWASP Session Management: absolute timeout). Falls back to "iat".
	AuthTime int64
	// ExpiresAt is the "exp" claim (unix seconds): when this token stops being accepted on a new request.
	ExpiresAt int64
	// APIKeyID is the "akid" claim: set when the token was issued for an API
	// key (POST /auth/token) rather than a sign-in. Such a token cannot be
	// refreshed; the client exchanges the key again.
	APIKeyID string
	// ProvedAt is when the person last proved who they are ("proved_at"), as ProvedAt reads it; 0 = not known.
	ProvedAt int64
	// System is the "sys" claim: set only on tokens auth-service issues to a
	// non-human principal (SystemInvestigator), never on a sign-in.
	System string
}

// ProvedAtClaim says when the person of a session last proved who they are. It is written only where that time is
// known, and is never filled from "iat" or "auth_time".
const ProvedAtClaim = "proved_at"

// provedAtSkew is how far ahead of this process's clock a proved_at may be: the pod that wrote it may run ahead.
const provedAtSkew = 60 * time.Second

// ProvedAt is the proved_at of a token's claims read at now: 0 (not known) when the claim is absent, is no number, is
// 0 or less or is more than provedAtSkew ahead; a time less far ahead counts as now.
func ProvedAt(claims map[string]any, now time.Time) int64 {
	f, ok := claims[ProvedAtClaim].(float64)
	if !ok || f < 1 || f > float64(now.Add(provedAtSkew).Unix()) {
		return 0
	}
	if at := int64(f); at < now.Unix() {
		return at
	}
	return now.Unix()
}

// SignIn names the sign-in a token belongs to: its AuthTime, which every refresh carries over, so together with UserID
// it is one sign-in (two sign-ins of one user in the same second share it). A token an API key was exchanged for and a
// system token belong to no sign-in: 0.
func (p TokenPayload) SignIn() int64 {
	if p.APIKeyID != "" || p.System != "" {
		return 0
	}
	return p.AuthTime
}

// PendingAllowedPaths are the only paths a token with the "pending" role may
// call: the account exists but no administrator has granted a role yet, so it
// must not reach anything beyond seeing its own state, keeping the session
// alive and signing out (second review L15).
var PendingAllowedPaths = map[string]struct{}{
	"/api/v1/auth/me":              {},
	"/api/v1/auth/refresh":         {},
	"/api/v1/auth/logout":          {},
	"/api/v1/auth/change-password": {},
}

// pendingAllowed reports whether a pending account may call this request.
func pendingAllowed(r *http.Request) bool {
	_, ok := PendingAllowedPaths[r.URL.Path]
	return ok
}

// ParseRoles converts the raw "roles" claim ({cluster: roleName}) into a map;
// a missing or malformed claim yields nil (no cluster roles).
func ParseRoles(raw any) map[string]string {
	m, ok := raw.(map[string]any)
	if !ok {
		return nil
	}
	out := make(map[string]string, len(m))
	for cid, v := range m {
		if s, ok := v.(string); ok && s != "" {
			out[cid] = s
		}
	}
	return out
}

// ParseNamespaces converts the raw "ns" claim ({cluster: [namespace, …]})
// into a map; a missing or malformed claim yields nil (no namespace scope).
// Empty lists are dropped: they would mean "no namespace", which no grant is.
func ParseNamespaces(raw any) map[string][]string {
	m, ok := raw.(map[string]any)
	if !ok {
		return nil
	}
	out := make(map[string][]string, len(m))
	for cid, v := range m {
		list, ok := v.([]any)
		if !ok {
			continue
		}
		var names []string
		for _, n := range list {
			if s, ok := n.(string); ok && s != "" {
				names = append(names, s)
			}
		}
		if len(names) > 0 {
			out[cid] = names
		}
	}
	if len(out) == 0 {
		return nil
	}
	return out
}

// AllowedIn reports whether the caller's grant on clusterID reaches namespace:
// true when the grant is not namespace-scoped, otherwise only for a listed
// namespace — so a cluster-scoped or all-namespaces call ("") is refused for
// a scoped grant and the caller must name one of its namespaces.
func (p TokenPayload) AllowedIn(clusterID, namespace string) bool {
	scope := p.Namespaces[clusterID]
	if len(scope) == 0 {
		return true
	}
	for _, n := range scope {
		if n == namespace {
			return true
		}
	}
	return false
}

// HasPermissionIn is HasPermissionForCluster narrowed to a namespace: the
// permission must be granted in clusterID and the grant must reach namespace.
func (p TokenPayload) HasPermissionIn(perm, clusterID, namespace string) bool {
	return p.HasPermissionForCluster(perm, clusterID) && p.AllowedIn(clusterID, namespace)
}

// ReachesCluster reports whether the caller may act on clusterID at all: the global admin ("*") or a grant there. The
// "*" entry also holds admin.* keys, which open pages and not clusters.
func (p TokenPayload) ReachesCluster(clusterID string) bool {
	return matchAny(p.Perms["*"], "*") || len(p.Perms[clusterID]) > 0
}

// HasPermission checks a GLOBAL permission (cluster-agnostic) — i.e. the "*"
// entry only. Use it for admin.* checks that are not scoped to a cluster. For
// cluster-scoped resource access use HasPermissionForCluster.
func (p TokenPayload) HasPermission(perm string) bool {
	return p.Perms.HasForCluster(perm, "*")
}

// HasPermissionForCluster checks whether perm is granted in clusterID (honoring
// the all-cluster "*" entry).
func (p TokenPayload) HasPermissionForCluster(perm, clusterID string) bool {
	return p.Perms.HasForCluster(perm, clusterID)
}

type contextKey string

const tokenPayloadKey contextKey = "tokenPayload"

// FromContext extracts TokenPayload from request context.
func FromContext(ctx context.Context) (TokenPayload, bool) {
	p, ok := ctx.Value(tokenPayloadKey).(TokenPayload)
	return p, ok
}

// TokenPayloadContextKey returns the context key used for storing TokenPayload.
// This allows other packages to set the value directly (e.g., auth-service validating its own tokens).
func TokenPayloadContextKey() contextKey {
	return tokenPayloadKey
}

// JWKSConfig holds configuration for JWKS-based JWT validation.
type JWKSConfig struct {
	JWKSURL  string
	Issuer   string
	Audience string
	// TokenVersionURL is auth-service's token-version lookup
	// (…/internal/token-version); "<url>/<sub>" answers {"tv": n,
	// "signed_out": [auth_time…]} for the bearer's own subject. Empty disables
	// the check (token_version.go).
	TokenVersionURL string
	// TokenVersionCacheTTL is how long a fetched version is trusted without
	// asking again (default 30s); TokenVersionStaleTTL is how long a cached
	// version still counts when auth-service cannot be reached (default 5m).
	TokenVersionCacheTTL time.Duration
	TokenVersionStaleTTL time.Duration
	// TokenVersionFailurePause is how long a user whose version auth-service could not read is answered from that
	// failure without asking again (default 2s, below auth-service's Retry-After; negative asks every time), so an
	// outage does not send every request of the user to auth-service and its database.
	TokenVersionFailurePause time.Duration
	// CookieName is the session cookie's name (AUTH_COOKIE_NAME); empty is DefaultSessionCookie.
	CookieName string
}

// JWTValidator validates JWTs using JWKS public keys.
type JWTValidator struct {
	cfg        JWKSConfig
	mu         sync.RWMutex
	keys       map[string]*rsa.PublicKey
	lastFetch  time.Time
	fetchMu    sync.Mutex // serializes refetches
	httpClient *http.Client

	tvMu     sync.Mutex
	tv       map[string]tokenVersionEntry // per subject (token_version.go)
	tvCalls  map[string]*tokenVersionCall // per token, the lookups under way
	tvPaused map[string]time.Time         // per subject, until when a failed lookup is not asked again
}

// NewJWTValidator creates a new validator.
func NewJWTValidator(cfg JWKSConfig) *JWTValidator {
	if cfg.TokenVersionCacheTTL <= 0 {
		cfg.TokenVersionCacheTTL = 30 * time.Second
	}
	if cfg.TokenVersionStaleTTL <= 0 {
		cfg.TokenVersionStaleTTL = 5 * time.Minute
	}
	if cfg.TokenVersionFailurePause == 0 {
		cfg.TokenVersionFailurePause = 2 * time.Second
	}
	return &JWTValidator{
		cfg:        cfg,
		keys:       make(map[string]*rsa.PublicKey),
		httpClient: &http.Client{Timeout: 10 * time.Second},
		tv:         make(map[string]tokenVersionEntry),
		tvCalls:    make(map[string]*tokenVersionCall),
		tvPaused:   make(map[string]time.Time),
	}
}

// jwksResponse represents the JWKS endpoint response.
type jwksResponse struct {
	Keys []jwkKey `json:"keys"`
}

type jwkKey struct {
	Kty string `json:"kty"`
	Kid string `json:"kid"`
	Use string `json:"use"`
	N   string `json:"n"`
	E   string `json:"e"`
	Alg string `json:"alg"`
}

func (v *JWTValidator) fetchKeys() error {
	resp, err := v.httpClient.Get(v.cfg.JWKSURL)
	if err != nil {
		return fmt.Errorf("failed to fetch JWKS: %w", err)
	}
	defer resp.Body.Close()

	if resp.StatusCode != http.StatusOK {
		return fmt.Errorf("JWKS endpoint returned status %d", resp.StatusCode)
	}

	var jwks jwksResponse
	if err := json.NewDecoder(resp.Body).Decode(&jwks); err != nil {
		return fmt.Errorf("failed to decode JWKS: %w", err)
	}

	keys := make(map[string]*rsa.PublicKey)
	for _, k := range jwks.Keys {
		if k.Kty != "RSA" {
			continue
		}
		pubKey, err := parseRSAPublicKey(k.N, k.E)
		if err != nil {
			continue
		}
		if bits := pubKey.N.BitLen(); bits < minRSAKeyBits {
			slog.Warn("JWKS: an RSA key under 2048 bits is not used; tokens it signed are refused as signed with an unknown key",
				"jwks_url", v.cfg.JWKSURL, "kid", k.Kid, "bits", bits)
			continue
		}
		keys[k.Kid] = pubKey
	}

	v.mu.Lock()
	v.keys = keys
	v.lastFetch = time.Now()
	v.mu.Unlock()

	return nil
}

func parseRSAPublicKey(nStr, eStr string) (*rsa.PublicKey, error) {
	nBytes, err := base64.RawURLEncoding.DecodeString(nStr)
	if err != nil {
		return nil, err
	}
	eBytes, err := base64.RawURLEncoding.DecodeString(eStr)
	if err != nil {
		return nil, err
	}

	n := new(big.Int).SetBytes(nBytes)
	e := new(big.Int).SetBytes(eBytes)

	return &rsa.PublicKey{
		N: n,
		E: int(e.Int64()),
	}, nil
}

// refetchKeys fetches the JWKS unless one was fetched less than
// jwksRefetchMinInterval ago. Returns (fetched, error).
func (v *JWTValidator) refetchKeys() (bool, error) {
	v.fetchMu.Lock()
	defer v.fetchMu.Unlock()
	v.mu.RLock()
	last := v.lastFetch
	v.mu.RUnlock()
	if time.Since(last) < jwksRefetchMinInterval {
		return false, nil
	}
	return true, v.fetchKeys()
}

func (v *JWTValidator) lookupKey(kid string) (*rsa.PublicKey, bool) {
	v.mu.RLock()
	defer v.mu.RUnlock()
	key, ok := v.keys[kid]
	return key, ok
}

// getKey returns the public key for kid, refetching the JWKS (rate-limited)
// when the kid is not cached — a rotated auth-service key has a new kid.
func (v *JWTValidator) getKey(kid string) (*rsa.PublicKey, error) {
	if key, ok := v.lookupKey(kid); ok {
		return key, nil
	}
	if _, err := v.refetchKeys(); err != nil {
		return nil, err
	}
	if key, ok := v.lookupKey(kid); ok {
		return key, nil
	}
	return nil, fmt.Errorf("%w for kid: %s", ErrUnknownKid, kid)
}

func (v *JWTValidator) parse(tokenStr string) (*jwt.Token, error) {
	parser := jwt.NewParser(
		jwt.WithValidMethods([]string{"RS256"}),
		jwt.WithIssuer(v.cfg.Issuer),
		jwt.WithAudience(v.cfg.Audience),
	)
	return parser.Parse(tokenStr, func(token *jwt.Token) (interface{}, error) {
		kid, ok := token.Header["kid"].(string)
		if !ok {
			return nil, fmt.Errorf("missing kid in token header")
		}
		return v.getKey(kid)
	})
}

// Validate validates a JWT token and returns the payload.
//
// A signature failure on a cached kid triggers one rate-limited JWKS refetch
// and a second parse: auth-service may have been restarted with a new key
// while this process still caches the old one.
func (v *JWTValidator) Validate(tokenStr string) (TokenPayload, error) {
	token, err := v.parse(tokenStr)
	if err != nil && errors.Is(err, jwt.ErrTokenSignatureInvalid) {
		if fetched, ferr := v.refetchKeys(); ferr == nil && fetched {
			token, err = v.parse(tokenStr)
		}
	}
	if err != nil {
		return TokenPayload{}, fmt.Errorf("invalid token: %w", err)
	}

	claims, ok := token.Claims.(jwt.MapClaims)
	if !ok || !token.Valid {
		return TokenPayload{}, fmt.Errorf("invalid token claims")
	}

	userID := strings.TrimSpace(fmt.Sprintf("%v", claims["sub"]))
	if userID == "" || userID == "<nil>" {
		return TokenPayload{}, fmt.Errorf("missing sub claim")
	}

	email := strings.TrimSpace(fmt.Sprintf("%v", claims["email"]))
	if email == "<nil>" {
		email = ""
	}

	// The account level's name as stored: a built-in is known by its exact name (IsBuiltinRole).
	role := strings.TrimSpace(fmt.Sprintf("%v", claims["role"]))
	if role == "" || role == "<nil>" {
		role = "read"
	}

	// Per-cluster permission matrix. The legacy flat-array claim parses to nil,
	// which we reject so a stale token forces a one-time re-login after the
	// format switch (00-COMMON §2-3).
	perms := ParsePermissions(claims["permissions"])
	if perms == nil {
		return TokenPayload{}, fmt.Errorf("invalid token: permissions claim must be a per-cluster map (re-login required)")
	}

	// "tv" is the user's token_version at issue time (auth-service bumps it to
	// revoke every issued token). Missing = 0, like auth-service reads it.
	claimedTV := 0
	if f, ok := claims["tv"].(float64); ok {
		claimedTV = int(f)
	}
	akid, _ := claims["akid"].(string)
	var authTime int64
	if f, ok := claims["auth_time"].(float64); ok && f > 0 {
		authTime = int64(f)
	} else if f, ok := claims["iat"].(float64); ok && f > 0 {
		authTime = int64(f)
	}
	var expiresAt int64
	if f, ok := claims["exp"].(float64); ok && f > 0 {
		expiresAt = int64(f)
	}
	// Only the investigator has a token: the alert engine's identity is made inside its process (WithAlertEngine).
	sys, _ := claims["sys"].(string)
	if sys != "" && sys != SystemInvestigator {
		return TokenPayload{}, fmt.Errorf("invalid token: unknown system identity")
	}
	payload := TokenPayload{UserID: userID, Email: email, Role: role, Perms: perms, Roles: ParseRoles(claims["roles"]), Namespaces: ParseNamespaces(claims["ns"]), TokenVersion: claimedTV, AuthTime: authTime, ExpiresAt: expiresAt, APIKeyID: akid, ProvedAt: ProvedAt(claims, time.Now()), System: sys}
	byLookup := GrantsByLookup(claims)
	if byLookup {
		// the token holds none of its grants: what it may do is what the lookup answers, and nothing before that
		payload.Perms, payload.Roles, payload.Namespaces = PermissionMatrix{}, nil, nil
	}
	if v.cfg.TokenVersionURL != "" {
		grants, err := v.checkSession(tokenStr, userID, akid, claimedTV, payload.SignIn(), byLookup)
		if err != nil {
			return TokenPayload{}, err
		}
		if byLookup && grants != nil {
			// only the answer's grants, never joined with the token's
			payload.Perms, payload.Roles, payload.Namespaces = grants.Perms, grants.Roles, grants.Namespaces
			if payload.Perms == nil {
				payload.Perms = PermissionMatrix{}
			}
		}
	}
	return payload, nil
}

// CSRFHeader must accompany cookie-authenticated requests that can change
// state (anything but GET/HEAD/OPTIONS). A cross-site page cannot add a custom
// header without a CORS preflight, so its forged request is refused even
// though the browser attaches the session cookie (OWASP CSRF cheat sheet,
// "custom request headers"). Bearer-authenticated calls (API clients) are not
// subject to it.
const (
	CSRFHeader      = "X-Requested-With"
	CSRFHeaderValue = "XMLHttpRequest"
)

// CSRFSafe reports whether a request authenticated by cookie may proceed.
func CSRFSafe(r *http.Request, fromCookie bool) bool {
	if !fromCookie {
		return true
	}
	switch r.Method {
	case http.MethodGet, http.MethodHead, http.MethodOptions:
		return true
	}
	return r.Header.Get(CSRFHeader) == CSRFHeaderValue
}

// OAuthTokenMarker is the base64url text a token made for an OAuth grant carries at the start of its JWT header (the
// header's first key is Kubeast-Token-Use). The gateway matches it anywhere in the Authorization header and the Cookie
// header; a service refuses a token read from a cookie that holds it, since an agent's token travels in the
// Authorization header only.
const OAuthTokenMarker = "eyJLdWJlYXN0LVRva2VuLVVzZSI6Im9hdXRoIiwiYWxn"

// IsOAuthMarked reports whether a token read from a cookie is one made for an OAuth grant.
func IsOAuthMarked(token string) bool {
	return strings.Contains(token, OAuthTokenMarker)
}

// Middleware returns an HTTP middleware that validates JWT tokens.
// It checks the Authorization header first, then falls back to the session
// cookie named JWKSConfig.CookieName (needed for browser WebSocket connections
// which can't set custom headers).
func (v *JWTValidator) Middleware(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var tokenStr string

		// 1. Try Authorization header
		auth := r.Header.Get("Authorization")
		if auth != "" {
			parts := strings.SplitN(auth, " ", 2)
			if len(parts) == 2 && strings.EqualFold(parts[0], "bearer") {
				tokenStr = strings.TrimSpace(parts[1])
			}
		}

		// 2. Fallback to cookie — the browser's session (HttpOnly cookie set at
		//    login; also what WebSocket upgrades carry). A query-string token is
		//    not accepted: it ends up in access logs, history and Referer.
		fromCookie := false
		if tokenStr == "" {
			cookie, err := SessionCookieToken(r, v.cfg.CookieName)
			if err != nil {
				response.Error(w, http.StatusUnauthorized, "Invalid token")
				return
			}
			tokenStr, fromCookie = cookie, cookie != ""
		}

		if tokenStr == "" {
			response.Error(w, http.StatusUnauthorized, "Missing Authorization header")
			return
		}
		if !fromCookie && IsOAuthMarked(tokenStr) && !MarkedTokenHopAllowed(r) {
			response.Error(w, http.StatusUnauthorized, "Invalid token")
			return
		}
		if !CSRFSafe(r, fromCookie) {
			response.Error(w, http.StatusForbidden, "Missing X-Requested-With header")
			return
		}

		payload, err := v.Validate(tokenStr)
		if errors.Is(err, ErrSessionUnreadable) {
			RefuseSessionUnreadable(w)
			return
		}
		if err != nil {
			response.Error(w, http.StatusUnauthorized, "Invalid token")
			return
		}
		if payload.Role == "Pending" && !pendingAllowed(r) {
			response.Error(w, http.StatusForbidden, "Account pending approval")
			return
		}

		ctx := context.WithValue(r.Context(), tokenPayloadKey, payload)
		next.ServeHTTP(w, r.WithContext(ctx))
	})
}
