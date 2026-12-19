package auth

import (
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"slices"
	"strings"
	"time"
)

// OAuthGrantAkidPrefix starts the "akid" of a token made for an OAuth grant. Its answer is not served from the cache:
// a grant ended by a reused refresh token or by its person must stop its access token at the next request, so each
// request of such a token asks auth-service (one lookup per MCP request; other tokens keep the cache). When
// auth-service cannot answer, such a token is refused as unreadable instead of being bridged for the stale TTL.
const OAuthGrantAkidPrefix = "oauth:"

// Token revocation. auth-service keeps a token_version per user and bumps it
// when a role or cluster grant changes, a password is reset or the user
// signs out everywhere; tokens carry the version they were issued with as
// "tv". A sign-out ends one sign-in: auth-service keeps the user and the
// auth_time its tokens carry in ended_sign_ins. auth-service checks both on
// its own routes; every other service reads them from auth-service here, in
// the same answer, so a revoked or signed-out token stops working within
// TokenVersionCacheTTL instead of at expiry.

// ErrTokenRevoked is returned when the token's "tv" is behind the user's
// current token_version, its sign-in was signed out, or the user no longer
// exists.
var ErrTokenRevoked = errors.New("token revoked")

// SessionState is what a service reads for one user to say whether that user's tokens still stand: the current
// token_version and the sign-ins that were signed out, each named by the auth_time its tokens carry.
type SessionState struct {
	Version   int
	SignedOut []int64
	// Grants is what the person may do, which auth-service adds to the answer for a token that carries
	// GrantsByLookupClaim: the token holds none of it. Nil for every other token.
	Grants *TokenGrants
}

// GrantsByLookupClaim is the claim ("gl": 1) of a sign-in token whose grants did not fit the 3800 bytes a browser cookie
// leaves it: the token then holds no permissions ("permissions": {}, no "roles", no "ns"), and a service takes them from
// the answer of its token-version lookup (SessionState.Grants), which it makes for the user every
// TokenVersionCacheTTL anyway. A sign-in token and the token of an API key or an OAuth grant (its answer is the key's or
// the grant's, cached by "akid") carry it when they do not fit; the investigator's keeps its grants inside.
const GrantsByLookupClaim = "gl"

// TokenGrants is the permission matrix, the cluster roles ("roles" claim) and the namespaces ("ns" claim) of a person,
// as a token holds them or as auth-service's token-version answer gives them.
type TokenGrants struct {
	Perms      PermissionMatrix    `json:"permissions"`
	Roles      map[string]string   `json:"roles"`
	Namespaces map[string][]string `json:"ns"`
}

// GrantsByLookup reports whether claims mark a token whose grants are read from the lookup: a sign-in token with the
// claim. A token of a system principal never is, whatever it says.
func GrantsByLookup(claims map[string]any) bool {
	if sys, _ := claims["sys"].(string); sys != "" {
		return false
	}
	switch v := claims[GrantsByLookupClaim].(type) {
	case float64:
		return v == 1
	case int:
		return v == 1
	case bool:
		return v
	}
	return false
}

// SignedOutAt reports whether the sign-in at signIn (TokenPayload.SignIn; 0 for a token of no sign-in) was signed out.
func (s SessionState) SignedOutAt(signIn int64) bool {
	return signIn > 0 && slices.Contains(s.SignedOut, signIn)
}

// SessionStateQuery reads a SessionState in one statement, $1 the user's id; no row means the user is gone.
// auth-service's token-version route and its own routes answer from it, and k8s-service's open connections read it
// from the shared database (internal/sessioncheck). The signed-out sign-ins come from the primary key's index.
const SessionStateQuery = `SELECT token_version, ARRAY(SELECT auth_time FROM ended_sign_ins WHERE user_id = $1 ORDER BY auth_time) FROM auth_users WHERE id = $1`

type tokenVersionEntry struct {
	version   int
	signedOut []int64
	grants    *TokenGrants
	fetched   time.Time
}

func (e tokenVersionEntry) state() SessionState {
	return SessionState{Version: e.version, SignedOut: e.signedOut}
}

// checkTokenVersion compares claimed with the user's current version, asking
// auth-service at most once per cache TTL. Versions only grow, so a token
// claiming more than the cached version was issued after the cache entry
// (sign-in right after a role change): that refreshes the cache instead of
// waiting for it to expire. When auth-service cannot be reached, a version
// fetched within the stale TTL still counts; with nothing cached the token is
// refused rather than trusted, as ErrSessionUnreadable, not as revoked. A
// lookup that failed is not made again for that user within
// TokenVersionFailurePause: the requests in between get the same answer.
//
// A token an API key was exchanged for (akid) is cached apart from the user's
// other tokens: auth-service answers "revoked" for it once the key is deleted
// or expired, and a sign-in token of the same user must not keep refreshing a
// shared entry that lets the key's token through.
//
// The answer also lists the user's signed-out sign-ins, so one lookup per
// user serves every sign-in of that user: signIn is the token's
// (TokenPayload.SignIn), 0 for a token of no sign-in.
func (v *JWTValidator) checkTokenVersion(tokenStr, userID, akid string, claimed int, signIn int64) error {
	_, err := v.checkSession(tokenStr, userID, akid, claimed, signIn, false)
	return err
}

// checkSession is checkTokenVersion for a token that may hold none of its grants (needGrants, a token marked
// GrantsByLookupClaim): it also gives the grants of the answer it stood on, which only an answer that carried them
// serves — a cached entry made for a token with no mark has none and is read again, and an outage is bridged only by
// an entry that has them. nil with no error means the answer held none (an auth-service that does not send them).
func (v *JWTValidator) checkSession(tokenStr, userID, akid string, claimed int, signIn int64, needGrants bool) (*TokenGrants, error) {
	now := time.Now()
	key := userID
	if akid != "" {
		key = userID + "|" + akid
	}
	v.tvMu.Lock()
	entry, cached := v.tv[key]
	pausedUntil := v.tvPaused[key]
	v.tvMu.Unlock()
	if needGrants && entry.grants == nil {
		// what the token needs is not in the entry: it is read again, and an outage cannot be bridged by it
		cached = false
	}
	if cached && !strings.HasPrefix(akid, OAuthGrantAkidPrefix) && now.Sub(entry.fetched) < v.cfg.TokenVersionCacheTTL && claimed <= entry.version {
		return entry.grants, compareSession(claimed, signIn, entry.state())
	}
	// A token made for an OAuth grant is not bridged over an outage: with no answer from auth-service it is refused.
	bridgeable := cached && !strings.HasPrefix(akid, OAuthGrantAkidPrefix)
	if now.Before(pausedUntil) {
		// auth-service could not read this user's version a moment ago: answered as that failure, not asked again yet.
		return v.outageGrants(claimed, signIn, entry, bridgeable, now, errLookupPaused, needGrants)
	}

	current, fetched, err := v.fetchTokenVersionShared(tokenStr, userID, now)
	switch {
	case err == nil:
		// only a token that needs them keeps the answer's grants: an entry without them is read again by one that does
		var grants *TokenGrants
		if needGrants {
			grants = current.Grants
		}
		v.tvMu.Lock()
		// An entry past the stale window bridges nothing, and a token of an OAuth grant is never answered from an entry
		// nor bridged by one: neither is kept, so the cache holds the people and keys connected lately.
		keep := max(v.cfg.TokenVersionStaleTTL, v.cfg.TokenVersionCacheTTL)
		for k, e := range v.tv {
			if now.Sub(e.fetched) >= keep {
				delete(v.tv, k)
			}
		}
		if !strings.HasPrefix(akid, OAuthGrantAkidPrefix) {
			v.tv[key] = tokenVersionEntry{version: current.Version, signedOut: current.SignedOut, grants: grants, fetched: fetched}
		}
		delete(v.tvPaused, key)
		v.tvMu.Unlock()
		return grants, compareSession(claimed, signIn, current)
	case errors.Is(err, ErrTokenRevoked):
		v.tvMu.Lock()
		delete(v.tv, key)
		delete(v.tvPaused, key)
		v.tvMu.Unlock()
		return nil, err
	case errors.Is(err, errUnmarkedNotFound):
		// Neither a verdict nor bridged: an auth-service before 0.7.8 answers a user that is gone and a read that
		// failed alike, so the token is refused as unreadable, not passed on the version read before.
		return nil, fmt.Errorf("%w: token version unavailable: %w", ErrSessionUnreadable, err)
	default:
		v.pauseAfterFailure(key)
		return v.outageGrants(claimed, signIn, entry, bridgeable, now, err, needGrants)
	}
}

// errLookupPaused stands for the failed lookup of a user within TokenVersionFailurePause of it.
var errLookupPaused = errors.New("auth-service could not read this version a moment ago")

// outageGrants is outageVerdict for a token that may hold none of its grants, and the grants it is then bridged with. A
// token that holds none is bridged only by an answer of its own version: a newer token can carry a narrower grant than
// an older answer in the entry (a permission taken away raised the version), and would otherwise take the older one's;
// it is refused as unreadable (503) as with no answer at all, where a token behind the version stays revoked.
func (v *JWTValidator) outageGrants(claimed int, signIn int64, entry tokenVersionEntry, cached bool, now time.Time, err error, needGrants bool) (*TokenGrants, error) {
	if verr := v.outageVerdict(claimed, signIn, entry, cached, now, err); verr != nil {
		return nil, verr
	}
	if needGrants && claimed != entry.version {
		return nil, fmt.Errorf("%w: token version unavailable: %w", ErrSessionUnreadable, err)
	}
	return entry.grants, nil
}

// outageVerdict answers a token whose version auth-service could not read. The signature proves auth-service issued
// the token at version claimed, so with a version read within the stale TTL anything not older than it passes; an
// older one was revoked before the outage, and a sign-in seen signed out stays so. With none, the token is refused as
// ErrSessionUnreadable.
func (v *JWTValidator) outageVerdict(claimed int, signIn int64, entry tokenVersionEntry, cached bool, now time.Time, err error) error {
	if cached && now.Sub(entry.fetched) < v.cfg.TokenVersionStaleTTL {
		if claimed < entry.version || entry.state().SignedOutAt(signIn) {
			return fmt.Errorf("invalid token: %w", ErrTokenRevoked)
		}
		return nil
	}
	return fmt.Errorf("%w: token version unavailable: %w", ErrSessionUnreadable, err)
}

// pauseAfterFailure keeps key from asking auth-service again for TokenVersionFailurePause, and lets go of the pauses
// that have ended. A revocation is not held back by it: none can be read while the lookup fails, and the first lookup
// after the pause reads it.
func (v *JWTValidator) pauseAfterFailure(key string) {
	if v.cfg.TokenVersionFailurePause < 0 {
		return
	}
	now := time.Now()
	v.tvMu.Lock()
	defer v.tvMu.Unlock()
	for k, until := range v.tvPaused {
		if !now.Before(until) {
			delete(v.tvPaused, k)
		}
	}
	v.tvPaused[key] = now.Add(v.cfg.TokenVersionFailurePause)
}

type tokenVersionCall struct {
	done    chan struct{}
	started time.Time
	state   SessionState
	err     error
}

var errTokenVersionUnfinished = errors.New("token version lookup did not finish")

// fetchTokenVersionShared is one lookup for a token's requests at one moment, keyed by the token: auth-service answers for the token itself.
func (v *JWTValidator) fetchTokenVersionShared(tokenStr, userID string, now time.Time) (state SessionState, fetched time.Time, err error) {
	v.tvMu.Lock()
	if c, ok := v.tvCalls[tokenStr]; ok {
		v.tvMu.Unlock()
		<-c.done
		return c.state, c.started, c.err
	}
	c := &tokenVersionCall{done: make(chan struct{}), started: now, err: errTokenVersionUnfinished}
	v.tvCalls[tokenStr] = c
	v.tvMu.Unlock()
	defer func() {
		v.tvMu.Lock()
		delete(v.tvCalls, tokenStr)
		v.tvMu.Unlock()
		close(c.done)
	}()
	c.state, c.err = v.fetchTokenVersion(tokenStr, userID)
	return c.state, c.started, c.err
}

// compareSession says whether a token of version claimed and sign-in signIn stands against state.
func compareSession(claimed int, signIn int64, state SessionState) error {
	if claimed != state.Version {
		return fmt.Errorf("invalid token: %w", ErrTokenRevoked)
	}
	if state.SignedOutAt(signIn) {
		return fmt.Errorf("invalid token: signed out: %w", ErrTokenRevoked)
	}
	return nil
}

// fetchTokenVersion asks auth-service for the bearer's current version and
// signed-out sign-ins. The endpoint only answers for the token's own subject,
// so the token itself is the credential. 401/403 and a 404 marked
// SubjectGoneCode mean the token or user is gone (revoked); a 404 without the
// mark is errUnmarkedNotFound; any other failure is a transport problem the
// caller may bridge from cache. An answer without "signed_out" lists none.
func (v *JWTValidator) fetchTokenVersion(tokenStr, userID string) (SessionState, error) {
	req, err := http.NewRequest(http.MethodGet, v.cfg.TokenVersionURL+"/"+userID, nil)
	if err != nil {
		return SessionState{}, err
	}
	req.Header.Set("Authorization", "Bearer "+tokenStr)
	resp, err := v.httpClient.Do(req)
	if err != nil {
		return SessionState{}, tokenVersionUnreached(err)
	}
	defer resp.Body.Close()
	switch resp.StatusCode {
	case http.StatusOK:
	case http.StatusUnauthorized, http.StatusForbidden:
		return SessionState{}, fmt.Errorf("%w (auth-service %d)", ErrTokenRevoked, resp.StatusCode)
	case http.StatusNotFound:
		var gone struct {
			Code string `json:"code"`
		}
		if json.NewDecoder(io.LimitReader(resp.Body, 4096)).Decode(&gone) == nil && gone.Code == SubjectGoneCode {
			return SessionState{}, fmt.Errorf("%w (auth-service 404)", ErrTokenRevoked)
		}
		return SessionState{}, errUnmarkedNotFound
	default:
		return SessionState{}, fmt.Errorf("auth-service token-version: status %d", resp.StatusCode)
	}
	var body struct {
		TV        int          `json:"tv"`
		SignedOut []int64      `json:"signed_out"`
		Grants    *TokenGrants `json:"grants"`
	}
	if err := json.NewDecoder(resp.Body).Decode(&body); err != nil {
		return SessionState{}, tokenVersionUnreached(err)
	}
	return SessionState{Version: body.TV, SignedOut: body.SignedOut, Grants: body.Grants}, nil
}

// unreachedError is a token-version lookup that failed before or while its answer came: its text, which reaches the
// caller's answer, names no address (the transport error carries the service's IP and port); the cause is logged and
// stays for errors.Is.
type unreachedError struct{ cause error }

func (e *unreachedError) Error() string { return "auth-service: server unreachable" }
func (e *unreachedError) Unwrap() error { return e.cause }

func tokenVersionUnreached(cause error) error {
	slog.Warn("token version lookup failed", "err", cause)
	return &unreachedError{cause: cause}
}

// SubjectGoneCode marks auth-service's token-version answer for a user, an API key or a system token that is gone: a
// 404 with {"detail": …, "code": "subject_gone"}, the code beside detail as the API's other error codes are. An
// auth-service before 0.7.8 answered a read of its database that failed with the same 404 and no code, so a 404
// without it is a read that failed, not a verdict.
const SubjectGoneCode = "subject_gone"

// errUnmarkedNotFound is a 404 of the token-version lookup without SubjectGoneCode.
var errUnmarkedNotFound = errors.New("auth-service token-version: 404 without " + SubjectGoneCode)

// AnswerSubjectGone answers the token-version lookup of a subject that is gone, marked SubjectGoneCode.
func AnswerSubjectGone(w http.ResponseWriter, detail string) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(http.StatusNotFound)
	b, _ := json.Marshal(map[string]string{"detail": detail, "code": SubjectGoneCode})
	_, _ = w.Write(append(b, '\n'))
}
