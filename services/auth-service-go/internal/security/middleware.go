package security

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"net/http"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"github.com/junginho0901/kubeast/services/pkg/auth"
	"github.com/junginho0901/kubeast/services/pkg/response"
)

// TokenVersionLookup returns the user's current revocation counter and
// signed-out sign-ins (auth.SessionStateQuery), as an auth.VersionLookup does.
// auth.ErrSubjectGone (unknown user, or for a token an API key was exchanged
// for, a key revoked or expired since) revokes the token: 401. Any other error
// is a read that failed (auth.ReadFailed): the token is refused with 503, to be
// asked again, since a 401 signs the console out.
type TokenVersionLookup func(ctx context.Context, userID, apiKeyID string) (auth.SessionState, error)

// TokenVersionReadTimeout bounds each read of the token version (ReadTokenVersion): one not answered by then fails as
// any other, refused with 503, so a slow database counts as one that cannot be read (audit-log-plan D4).
var TokenVersionReadTimeout = 2 * time.Second

// tokenVersionCutLogEvery bounds the log of reads the timeout cut: while the database does not answer, every request
// to auth-service's own routes is one.
const tokenVersionCutLogEvery = 10 * time.Second

// paceEpoch is the time the log pacing counts from: a difference of two time.Now() readings is taken on the monotonic
// clock, which a step of the wall clock does not move.
var paceEpoch = time.Now()

// errTokenVersionReadCut is the cause ReadTokenVersion's timeout gives the read, so a cut is told apart from the end of
// the caller's own context (a client that left, a deadline of its own).
var errTokenVersionReadCut = errors.New("token version read cut at its timeout")

// TokenVersionReadPlace is where a token version is read, named in the log of the reads the timeout cut (where). Each
// place paces its own line, in the process: each pod logs its own cuts.
type TokenVersionReadPlace struct {
	where   string
	cuts    atomic.Int64 // reads cut since the last line
	nextLog atomic.Int64 // time since paceEpoch, in nanoseconds, before which no line is written
}

var (
	// ReadInMiddleware is the middleware of auth-service's own routes.
	ReadInMiddleware = &TokenVersionReadPlace{where: "middleware"}
	// ReadForInternalRoute is the internal token-version route the other services' validators ask.
	ReadForInternalRoute = &TokenVersionReadPlace{where: "internal"}
)

// ReadTokenVersion reads with lookup within TokenVersionReadTimeout, for the middleware and the internal token-version
// route, and logs a read the timeout cut, whose 503 is otherwise the same as any other.
func ReadTokenVersion(ctx context.Context, at *TokenVersionReadPlace, lookup TokenVersionLookup, userID, apiKeyID string) (auth.SessionState, error) {
	readCtx, cancel := context.WithTimeoutCause(ctx, TokenVersionReadTimeout, errTokenVersionReadCut)
	defer cancel()
	state, err := lookup(readCtx, userID, apiKeyID)
	at.NoteCut(readCtx, err)
	return state, err
}

// WithTokenVersionReadLimit is ctx with one TokenVersionReadTimeout for everything a token's session takes from the
// database: the version (ReadTokenVersion) and the grants read after it share it, so a slow database cuts the second
// read too (503 at the limit, not at the request's own) instead of holding a marked token for the whole request.
func WithTokenVersionReadLimit(ctx context.Context) (context.Context, context.CancelFunc) {
	return context.WithTimeoutCause(ctx, TokenVersionReadTimeout, errTokenVersionReadCut)
}

// NoteCut logs a read of readCtx (or of a context under it) that failed because the limit cut it; any other error, or
// none, is not noted.
func (p *TokenVersionReadPlace) NoteCut(readCtx context.Context, err error) {
	if err != nil && errors.Is(context.Cause(readCtx), errTokenVersionReadCut) {
		p.noteCut(time.Now(), TokenVersionReadTimeout, err)
	}
}

// noteCut counts a cut read and logs the first at once, then at most one line every tokenVersionCutLogEvery with the
// reads cut since the last line, this one included. The line carries fixed values only: the read's error text can
// name the database's user, name and host (a connection that failed at the timeout).
func (p *TokenVersionReadPlace) noteCut(now time.Time, limit time.Duration, err error) {
	p.cuts.Add(1)
	at := int64(now.Sub(paceEpoch))
	next := p.nextLog.Load()
	if at < next || !p.nextLog.CompareAndSwap(next, at+int64(tokenVersionCutLogEvery)) {
		return
	}
	reason := "deadline_exceeded"
	if !errors.Is(err, context.DeadlineExceeded) && !errors.Is(err, errTokenVersionReadCut) {
		reason = "other_error"
	}
	slog.Warn("token version reads cut at their timeout", "where", p.where, "timeout", limit.String(),
		"cuts_since_last_line", p.cuts.Swap(0), "reason", reason)
}

// RefreshPath is the one route a token of a signed-out sign-in reaches: the
// middleware marks it (SignedOut) and Refresh refuses it as it refuses a
// session past its absolute lifetime, with an audit row.
const RefreshPath = "/api/v1/auth/refresh"

type signedOutKey struct{}

// SignedOut reports whether the middleware found the request's sign-in signed out (RefreshPath only).
func SignedOut(ctx context.Context) bool {
	v, _ := ctx.Value(signedOutKey{}).(bool)
	return v
}

// checkVersion reads what a token's claims are checked against: revoked (another token_version, or a user or key
// that is gone) and signed out (its sign-in ended). err is a read that failed.
func checkVersion(ctx context.Context, lookup TokenVersionLookup, claims map[string]any, userID string) (signedOut, revoked bool, err error) {
	claimed, _ := claims["tv"].(float64) // JSON numbers decode as float64; missing claim = 0
	akid, _ := claims["akid"].(string)
	current, err := ReadTokenVersion(ctx, ReadInMiddleware, lookup, userID, akid)
	if auth.ReadFailed(err) {
		return false, false, err
	}
	if err != nil || int(claimed) != current.Version {
		return false, true, nil
	}
	return current.SignedOutAt(SignInTime(claims)), false, nil
}

// LiveSignIn is the person and the sign-in of the session cookie of r, for a route that runs without the auth
// middleware. ok is false without a session: no cookie, a token that does not verify or is revoked or signed out, one
// of an API key or the system, a pending account's, or one that could not be checked.
func LiveSignIn(r *http.Request, jwtMgr *JWTManager, lookup TokenVersionLookup, cookieName string) (userID string, authTime int64, ok bool) {
	token, err := auth.SessionCookieToken(r, cookieName)
	if err != nil || token == "" || auth.IsOAuthMarked(token) {
		return "", 0, false
	}
	claims, err := jwtMgr.ValidateToken(token)
	if err != nil {
		return "", 0, false
	}
	userID, _ = claims["sub"].(string)
	sys, _ := claims["sys"].(string)
	akid, _ := claims["akid"].(string)
	if userID == "" || sys != "" || akid != "" || claims["role"] == "Pending" {
		return "", 0, false
	}
	ctx, cancel := WithTokenVersionReadLimit(r.Context())
	defer cancel()
	signedOut, revoked, err := checkVersion(ctx, lookup, claims, userID)
	if err != nil || revoked || signedOut {
		return "", 0, false
	}
	authTime = SignInTime(claims)
	return userID, authTime, authTime > 0
}

// SignInTime is the sign-in a token's claims belong to, as auth.TokenPayload.SignIn reads it: "auth_time", or "iat"
// for a token issued before that claim; 0 for a token an API key was exchanged for or a system token.
func SignInTime(claims map[string]any) int64 {
	if akid, _ := claims["akid"].(string); akid != "" {
		return 0
	}
	if sys, _ := claims["sys"].(string); sys != "" {
		return 0
	}
	return authTimeOf(claims)
}

func authTimeOf(claims map[string]any) int64 {
	if f, ok := claims["auth_time"].(float64); ok && f > 0 {
		return int64(f)
	}
	if f, ok := claims["iat"].(float64); ok && f > 0 {
		return int64(f)
	}
	return 0
}

// AuthMiddleware validates JWTs using the local JWTManager's public key directly.
// This avoids the self-referencing JWKS issue where auth-service tries to fetch
// its own JWKS endpoint before the server starts. When tokenVersion is set, the
// token's "tv" claim must equal the stored counter, so a bump revokes it at once,
// and a token of a signed-out sign-in is refused (on RefreshPath it is marked
// for the handler instead) — the same statement answers both.
// The token comes from the Authorization header (API clients) or, for the
// browser, from the HttpOnly session cookie named cookieName; cookie-authenticated
// state changes must carry the X-Requested-With header (CSRF). A system token
// ("sys") has no account and is refused.
//
// A sign-in token marked auth.GrantsByLookupClaim holds none of its grants: this service reads them with grants (given
// last; with none a marked token is granted nothing).
func AuthMiddleware(jwtMgr *JWTManager, tokenVersion TokenVersionLookup, cookieName string, grants ...GrantsLookup) func(http.Handler) http.Handler {
	return tokenMiddleware(jwtMgr, tokenVersion, cookieName, false, firstGrants(grants))
}

// GrantsLookup reads what a token marked auth.GrantsByLookupClaim may do (handler.AuthHandler.TokenGrants): a person's,
// or, with akid, those of the token the API key or OAuth grant akid made; tv is the token's version, which a cache of the
// reads is keyed by.
type GrantsLookup func(ctx context.Context, userID, akid string, tv int) (auth.TokenGrants, error)

// GrantsCacheTTL is how long CachedGrants keeps what it read: as long as the other services keep the token-version answer.
const GrantsCacheTTL = 30 * time.Second

// CachedGrants keeps what lookup read for GrantsCacheTTL by person, key and token version, so a marked token's requests to
// auth-service's own routes do not each read the database; a new version (a grant changed) reads again at once. A read
// that failed is not kept.
func CachedGrants(lookup GrantsLookup, ttl time.Duration) GrantsLookup {
	type kept struct {
		grants auth.TokenGrants
		until  time.Time
	}
	var mu sync.Mutex
	entries := map[string]kept{}
	return func(ctx context.Context, userID, akid string, tv int) (auth.TokenGrants, error) {
		key := userID + "|" + akid + "|" + strconv.Itoa(tv)
		now := time.Now()
		mu.Lock()
		if e, ok := entries[key]; ok && now.Before(e.until) {
			mu.Unlock()
			return e.grants, nil
		}
		mu.Unlock()
		grants, err := lookup(ctx, userID, akid, tv)
		if err != nil {
			return auth.TokenGrants{}, err
		}
		mu.Lock()
		for k, e := range entries {
			if !now.Before(e.until) {
				delete(entries, k)
			}
		}
		entries[key] = kept{grants: grants, until: now.Add(ttl)}
		mu.Unlock()
		return grants, nil
	}
}

func firstGrants(g []GrantsLookup) GrantsLookup {
	if len(g) == 0 {
		return nil
	}
	return g[0]
}

// InvestigatorReadMiddleware is AuthMiddleware for a read route an alert
// investigation calls: while investigations are enabled it also takes the
// investigator's token, as the token-version route does. That token has no account
// row to check; its signature, expiry and permissions hold as for any other.
func InvestigatorReadMiddleware(jwtMgr *JWTManager, tokenVersion TokenVersionLookup, cookieName string, enabled bool, grants ...GrantsLookup) func(http.Handler) http.Handler {
	return tokenMiddleware(jwtMgr, tokenVersion, cookieName, enabled, firstGrants(grants))
}

func tokenMiddleware(jwtMgr *JWTManager, tokenVersion TokenVersionLookup, cookieName string, takesInvestigator bool, grantsFor GrantsLookup) func(http.Handler) http.Handler {
	return func(next http.Handler) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			tokenStr := ""
			fromCookie := false
			if authHeader := r.Header.Get("Authorization"); authHeader != "" {
				parts := strings.SplitN(authHeader, " ", 2)
				if len(parts) != 2 || !strings.EqualFold(parts[0], "bearer") {
					response.Error(w, http.StatusUnauthorized, "Invalid Authorization header")
					return
				}
				tokenStr = strings.TrimSpace(parts[1])
			} else {
				cookie, err := auth.SessionCookieToken(r, cookieName)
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
			if !fromCookie && auth.IsOAuthMarked(tokenStr) && !auth.MarkedTokenHopAllowed(r) {
				response.Error(w, http.StatusUnauthorized, "Invalid token")
				return
			}
			if !auth.CSRFSafe(r, fromCookie) {
				response.Error(w, http.StatusForbidden, "Missing X-Requested-With header")
				return
			}

			claims, err := jwtMgr.ValidateToken(tokenStr)
			if err != nil {
				response.Error(w, http.StatusUnauthorized, "Invalid token")
				return
			}

			userID := strings.TrimSpace(fmt.Sprintf("%v", claims["sub"]))
			if userID == "" || userID == "<nil>" {
				response.Error(w, http.StatusUnauthorized, "Invalid token")
				return
			}

			sys, _ := claims["sys"].(string)
			if sys != "" && (!takesInvestigator || fromCookie || sys != auth.SystemInvestigator || userID != InvestigatorSubject) {
				response.Error(w, http.StatusForbidden, "This route does not take a system token")
				return
			}

			ctx := r.Context()
			// one limit for the version and the grants a marked token reads after it
			readCtx, cancelRead := WithTokenVersionReadLimit(r.Context())
			defer cancelRead()
			if tokenVersion != nil && sys == "" {
				signedOut, revoked, err := checkVersion(readCtx, tokenVersion, claims, userID)
				if err != nil {
					auth.RefuseSessionUnreadable(w)
					return
				}
				if revoked {
					response.Error(w, http.StatusUnauthorized, "Token revoked")
					return
				}
				if signedOut {
					if r.URL.Path != RefreshPath {
						response.Error(w, http.StatusUnauthorized, "Session expired; sign in again")
						return
					}
					ctx = context.WithValue(ctx, signedOutKey{}, true)
				}
			}

			email := strings.TrimSpace(fmt.Sprintf("%v", claims["email"]))
			if email == "<nil>" {
				email = ""
			}

			// The account level's name as stored: a built-in is known by its exact name (auth.IsBuiltinRole).
			role := strings.TrimSpace(fmt.Sprintf("%v", claims["role"]))
			if role == "" || role == "<nil>" {
				role = "read"
			}

			// Per-cluster permission matrix. A legacy flat-array claim parses
			// to nil → reject so the stale token forces a re-login.
			perms := auth.ParsePermissions(claims["permissions"])
			if perms == nil {
				response.Error(w, http.StatusUnauthorized, "Invalid token")
				return
			}

			// auth_time: when the user last signed in (refresh keeps it); older
			// tokens without it count from iat. Refresh enforces the absolute
			// session lifetime from this value.
			authTime := authTimeOf(claims)

			// A pending account may only see its own state, keep its session and
			// sign out (same rule as pkg/auth's middleware in the other services).
			if role == "Pending" {
				if _, allowed := auth.PendingAllowedPaths[r.URL.Path]; !allowed {
					response.Error(w, http.StatusForbidden, "Account pending approval")
					return
				}
			}

			akid, _ := claims["akid"].(string)
			tv, _ := claims["tv"].(float64)
			payload := auth.TokenPayload{UserID: userID, Email: email, Role: role, Perms: perms, Roles: auth.ParseRoles(claims["roles"]), Namespaces: auth.ParseNamespaces(claims["ns"]), TokenVersion: int(tv), AuthTime: authTime, APIKeyID: akid, ProvedAt: auth.ProvedAt(claims, time.Now()), System: sys}
			if auth.GrantsByLookup(claims) {
				// the token holds none of its grants: only what the database says counts, none of it joined with the token's
				payload.Perms, payload.Roles, payload.Namespaces = auth.PermissionMatrix{}, nil, nil
				if grantsFor != nil {
					grants, err := grantsFor(readCtx, userID, akid, int(tv))
					if err != nil {
						ReadInMiddleware.NoteCut(readCtx, err)
						auth.RefuseSessionUnreadable(w)
						return
					}
					payload.Perms, payload.Roles, payload.Namespaces = grants.Perms, grants.Roles, grants.Namespaces
					if payload.Perms == nil {
						payload.Perms = auth.PermissionMatrix{}
					}
				}
			}
			ctx = context.WithValue(ctx, auth.TokenPayloadContextKey(), payload)
			next.ServeHTTP(w, r.WithContext(ctx))
		})
	}
}
