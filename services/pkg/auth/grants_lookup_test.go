package auth

import (
	"errors"
	"net/http"
	"net/http/httptest"
	"strconv"
	"sync/atomic"
	"testing"
	"time"

	"github.com/golang-jwt/jwt/v5"
)

// A sign-in token marked GrantsByLookupClaim holds none of its grants (the 4 KB a browser keeps of a cookie cannot hold
// those of a person with many clusters): the services read them from the answer of the token-version lookup they make
// for the user anyway. These tests hold the conditions that keep that from granting more than the person has:
//  1. the answer's grants are the only grants of such a token, never joined with the token's;
//  2. a token with no mark and the investigator's never take grants from the answer (a marked API-key token takes those of its own key);
//  3. a marked token with no answer that has grants (an older auth-service, the lookup off) is granted nothing;
//  4. an outage is bridged by an answer read within the stale TTL that had the grants, and by nothing else.

// grantsServer stands in for auth-service's token-version lookup, answering with the grants it is given.
type grantsServer struct {
	srv     *httptest.Server
	version atomic.Int32
	grants  atomic.Value // string: the JSON of the "grants" object, "" for an answer without it
	status  atomic.Int32 // 0 = 200
	calls   atomic.Int32
}

func newGrantsServer(t *testing.T, version int, grants string) *grantsServer {
	t.Helper()
	s := &grantsServer{}
	s.version.Store(int32(version))
	s.grants.Store(grants)
	s.srv = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		s.calls.Add(1)
		if st := s.status.Load(); st != 0 {
			w.WriteHeader(int(st))
			return
		}
		body := `{"tv":` + strconv.Itoa(int(s.version.Load())) + `,"signed_out":[]`
		if g, _ := s.grants.Load().(string); g != "" {
			body += `,"grants":` + g
		}
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(body + `}`))
	}))
	t.Cleanup(s.srv.Close)
	return s
}

func (s *grantsServer) validator(j *jwksServer, cacheTTL, staleTTL time.Duration) *JWTValidator {
	return NewJWTValidator(JWKSConfig{
		JWKSURL: j.srv.URL, Issuer: "iss", Audience: "aud",
		TokenVersionURL: s.srv.URL, TokenVersionCacheTTL: cacheTTL, TokenVersionStaleTTL: staleTTL,
		TokenVersionFailurePause: -1,
	})
}

const answerGrants = `{"permissions":{"c1":["resource.*.read"],"c2":["menu.dashboard"]},"roles":{"c1":"Read","c2":"Read"},"ns":{"c2":["web"]}}`

// lookupMarkedToken is a sign-in token that holds none of its grants; extra can add what a forger would.
func lookupMarkedToken(t *testing.T, j *jwksServer, extra jwt.MapClaims) string {
	t.Helper()
	claims := jwt.MapClaims{"tv": 3, "auth_time": time.Now().Unix(), "permissions": map[string][]string{}, GrantsByLookupClaim: 1}
	for k, v := range extra {
		claims[k] = v
	}
	return signClaims(t, j.key, "k1", claims)
}

func TestGrantsByLookup_ClaimTable(t *testing.T) {
	for _, c := range []struct {
		name   string
		claims map[string]any
		want   bool
	}{
		{"number 1 as JSON gives it", map[string]any{"gl": float64(1)}, true},
		{"true", map[string]any{"gl": true}, true},
		{"absent", map[string]any{}, false},
		{"another number", map[string]any{"gl": float64(2)}, false},
		{"a string", map[string]any{"gl": "1"}, false},
		{"false", map[string]any{"gl": false}, false},
		{"an API key's token is, when marked", map[string]any{"gl": float64(1), "akid": "key-1"}, true},
		{"an OAuth grant's token is, when marked", map[string]any{"gl": float64(1), "akid": "oauth:g1"}, true},
		{"a token of a key with no mark is not", map[string]any{"akid": "key-1"}, false},
		{"a system token never is", map[string]any{"gl": float64(1), "sys": "investigator"}, false},
	} {
		if got := GrantsByLookup(c.claims); got != c.want {
			t.Errorf("%s: %v, want %v", c.name, got, c.want)
		}
	}
}

// Condition 1.
func TestValidate_AMarkedTokenTakesOnlyTheAnswersGrants(t *testing.T) {
	j := newJWKSServer(t, "k1")
	s := newGrantsServer(t, 3, answerGrants)
	v := s.validator(j, 30*time.Second, 5*time.Minute)
	// the token a forger would have signed with grants of its own: they are not taken, nor joined with the answer's
	token := lookupMarkedToken(t, j, jwt.MapClaims{
		"permissions": map[string][]string{"evil": {"*"}, "c1": {"resource.pod.delete"}},
		"roles":       map[string]string{"evil": "Admin"},
		"ns":          map[string][]string{"evil": {"kube-system"}},
	})
	p, err := v.Validate(token)
	if err != nil {
		t.Fatal(err)
	}
	if len(p.Perms) != 2 || !p.Perms.HasForCluster("resource.pod.read", "c1") || !p.Perms.HasForCluster("menu.dashboard", "c2") {
		t.Fatalf("the answer's grants: %v", p.Perms)
	}
	if p.Perms.HasForCluster("resource.pod.delete", "c1") || p.Perms.HasForCluster("anything", "evil") {
		t.Fatalf("the token's own grants were taken: %v", p.Perms)
	}
	if p.Roles["c1"] != "Read" || p.Roles["evil"] != "" || len(p.Namespaces) != 1 || p.Namespaces["c2"][0] != "web" {
		t.Fatalf("roles %v namespaces %v", p.Roles, p.Namespaces)
	}
	// a second request is served from the cache and gives the same
	p2, err := v.Validate(token)
	if err != nil || !p2.Perms.HasForCluster("resource.pod.read", "c1") || s.calls.Load() != 1 {
		t.Fatalf("cached: %v perms %v lookups %d", err, p2.Perms, s.calls.Load())
	}
}

// Condition 1, for the answer that changes: the next lookup's grants replace the cache's, none of the old stay.
func TestValidate_TheNextAnswersGrantsReplaceTheOldOnes(t *testing.T) {
	j := newJWKSServer(t, "k1")
	s := newGrantsServer(t, 3, answerGrants)
	v := s.validator(j, time.Millisecond, 5*time.Minute)
	token := lookupMarkedToken(t, j, nil)
	if _, err := v.Validate(token); err != nil {
		t.Fatal(err)
	}
	time.Sleep(3 * time.Millisecond)
	s.grants.Store(`{"permissions":{"c3":["menu.dashboard"]},"roles":{"c3":"Read"},"ns":{}}`)
	p, err := v.Validate(token)
	if err != nil {
		t.Fatal(err)
	}
	if len(p.Perms) != 1 || !p.Perms.HasForCluster("menu.dashboard", "c3") || p.Perms.HasForCluster("menu.dashboard", "c1") {
		t.Fatalf("grants after the change: %v", p.Perms)
	}
}

// Condition 2: the token of a key or an OAuth grant takes the answer's grants only when it is marked, as the answer
// for its akid (which auth-service makes of the key's row as exchange does), cached by user and akid; one with no mark
// keeps its own, and the investigator's token (sys) is never read through the lookup.
func TestValidate_AMarkedKeyTokenTakesTheAnswersGrantsAndAnUnmarkedOneKeepsItsOwn(t *testing.T) {
	j := newJWKSServer(t, "k1")
	s := newGrantsServer(t, 3, answerGrants)
	v := s.validator(j, 30*time.Second, 5*time.Minute)
	for _, akid := range []string{"key-1", "oauth:g1"} {
		forged := map[string][]string{"c9": {"*"}}
		p, err := v.Validate(lookupMarkedToken(t, j, jwt.MapClaims{"akid": akid, "permissions": forged}))
		if err != nil {
			t.Fatalf("%s: %v", akid, err)
		}
		if len(p.Perms) != 2 || !p.Perms.HasForCluster("resource.pod.read", "c1") || p.Perms.HasForCluster("anything", "c9") {
			t.Fatalf("%s: only the answer's grants: %v", akid, p.Perms)
		}
		own := signClaims(t, j.key, "k1", jwt.MapClaims{"tv": 3, "akid": akid, "permissions": map[string][]string{"c9": {"menu.dashboard"}}})
		p, err = v.Validate(own)
		if err != nil || len(p.Perms) != 1 || !p.Perms.HasForCluster("menu.dashboard", "c9") || p.Perms.HasForCluster("menu.dashboard", "c1") {
			t.Fatalf("%s: a token with no mark keeps its own: %v %v", akid, err, p.Perms)
		}
	}
	// a key's answer is kept apart from the person's: the sign-in token of the same user asks for itself
	before := s.calls.Load()
	if _, err := v.Validate(lookupMarkedToken(t, j, nil)); err != nil || s.calls.Load() != before+1 {
		t.Fatalf("the person's own entry: %v lookups %d", err, s.calls.Load()-before)
	}
	// an OAuth grant's token is asked about at each request, a key's from the cache
	oauthToken := lookupMarkedToken(t, j, jwt.MapClaims{"akid": "oauth:g2"})
	before = s.calls.Load()
	_, _ = v.Validate(oauthToken)
	_, _ = v.Validate(oauthToken)
	if s.calls.Load() != before+2 {
		t.Fatalf("OAuth token lookups %d", s.calls.Load()-before)
	}
	keyToken := lookupMarkedToken(t, j, jwt.MapClaims{"akid": "key-2"})
	before = s.calls.Load()
	_, _ = v.Validate(keyToken)
	_, _ = v.Validate(keyToken)
	if s.calls.Load() != before+1 {
		t.Fatalf("key token lookups %d", s.calls.Load()-before)
	}
}

func TestValidate_ASystemTokenIsNeverReadThroughTheLookupWhateverItSays(t *testing.T) {
	j := newJWKSServer(t, "k1")
	s := newGrantsServer(t, 3, answerGrants)
	v := s.validator(j, 30*time.Second, 5*time.Minute)
	tok := signClaims(t, j.key, "k1", jwt.MapClaims{"tv": 3, "sys": "investigator", "gl": 1, "permissions": map[string][]string{"c9": {"menu.dashboard"}}})
	p, err := v.Validate(tok)
	if err != nil || len(p.Perms) != 1 || !p.Perms.HasForCluster("menu.dashboard", "c9") {
		t.Fatalf("%v %v", err, p.Perms)
	}
}

// Everyone who has no mark is as before: the answer's grants, if an auth-service sent them, change nothing.
func TestValidate_ATokenWithNoMarkKeepsItsOwnGrants(t *testing.T) {
	j := newJWKSServer(t, "k1")
	s := newGrantsServer(t, 3, answerGrants)
	v := s.validator(j, 30*time.Second, 5*time.Minute)
	token := signClaims(t, j.key, "k1", jwt.MapClaims{"tv": 3, "permissions": map[string][]string{"c9": {"menu.dashboard"}}, "roles": map[string]string{"c9": "Read"}})
	p, err := v.Validate(token)
	if err != nil {
		t.Fatal(err)
	}
	if len(p.Perms) != 1 || !p.Perms.HasForCluster("menu.dashboard", "c9") || p.Roles["c9"] != "Read" {
		t.Fatalf("grants: %v roles %v", p.Perms, p.Roles)
	}
}

// Condition 3.
func TestValidate_AMarkedTokenWithNoGrantsToTakeIsGrantedNothing(t *testing.T) {
	j := newJWKSServer(t, "k1")
	// an auth-service that answers without grants
	s := newGrantsServer(t, 3, "")
	v := s.validator(j, 30*time.Second, 5*time.Minute)
	p, err := v.Validate(lookupMarkedToken(t, j, jwt.MapClaims{"permissions": map[string][]string{"evil": {"*"}}}))
	if err != nil {
		t.Fatal(err)
	}
	if len(p.Perms) != 0 || len(p.Roles) != 0 || len(p.Namespaces) != 0 {
		t.Fatalf("no answer with grants: perms %v roles %v ns %v", p.Perms, p.Roles, p.Namespaces)
	}
	// the lookup off (no URL): nothing either
	off := NewJWTValidator(JWKSConfig{JWKSURL: j.srv.URL, Issuer: "iss", Audience: "aud"})
	p, err = off.Validate(lookupMarkedToken(t, j, jwt.MapClaims{"permissions": map[string][]string{"evil": {"*"}}}))
	if err != nil || len(p.Perms) != 0 {
		t.Fatalf("lookup off: %v perms %v", err, p.Perms)
	}
}

// Condition 3, for the entry a token with no mark left: it has no grants, so a marked token reads again.
func TestValidate_AnEntryMadeForATokenWithNoMarkDoesNotServeAMarkedOne(t *testing.T) {
	j := newJWKSServer(t, "k1")
	s := newGrantsServer(t, 3, answerGrants)
	v := s.validator(j, 30*time.Second, 5*time.Minute)
	plain := signClaims(t, j.key, "k1", jwt.MapClaims{"tv": 3})
	if _, err := v.Validate(plain); err != nil {
		t.Fatal(err)
	}
	// that answer had grants here only because the stand-in always sends them; the validator keeps none for a token that
	// needs none, so the marked one asks for itself
	before := s.calls.Load()
	p, err := v.Validate(lookupMarkedToken(t, j, nil))
	if err != nil || !p.Perms.HasForCluster("resource.pod.read", "c1") {
		t.Fatalf("%v perms %v", err, p.Perms)
	}
	if s.calls.Load() != before+1 {
		t.Fatalf("lookups %d, want %d: the entry of a token with no mark must not serve a marked one", s.calls.Load(), before+1)
	}
}

// Condition 4.
func TestValidate_AnOutageIsBridgedByTheGrantsOfAnAnswerReadWithinTheStaleTTL(t *testing.T) {
	j := newJWKSServer(t, "k1")
	s := newGrantsServer(t, 3, answerGrants)
	v := s.validator(j, time.Millisecond, 5*time.Minute)
	token := lookupMarkedToken(t, j, nil)
	if _, err := v.Validate(token); err != nil {
		t.Fatal(err)
	}
	time.Sleep(3 * time.Millisecond)
	s.status.Store(http.StatusBadGateway)
	p, err := v.Validate(token)
	if err != nil {
		t.Fatalf("bridged: %v", err)
	}
	if !p.Perms.HasForCluster("resource.pod.read", "c1") || p.Perms.HasForCluster("resource.pod.delete", "c1") || len(p.Perms) != 2 {
		t.Fatalf("bridged grants: %v", p.Perms)
	}
	// past the stale TTL the answer no longer stands
	stale := s.validator(j, time.Millisecond, 2*time.Millisecond)
	s.status.Store(0)
	if _, err := stale.Validate(token); err != nil {
		t.Fatal(err)
	}
	time.Sleep(10 * time.Millisecond)
	s.status.Store(http.StatusBadGateway)
	if _, err := stale.Validate(token); !errors.Is(err, ErrSessionUnreadable) {
		t.Fatalf("past the stale TTL: %v", err)
	}
}

func TestValidate_AnOutageWithNoAnswerThatHadGrantsRefusesAMarkedTokenAs503(t *testing.T) {
	j := newJWKSServer(t, "k1")
	s := newGrantsServer(t, 3, answerGrants)
	v := s.validator(j, time.Millisecond, 5*time.Minute)
	// the entry is made by a token with no mark: it has no grants to bridge with
	plain := signClaims(t, j.key, "k1", jwt.MapClaims{"tv": 3})
	if _, err := v.Validate(plain); err != nil {
		t.Fatal(err)
	}
	time.Sleep(3 * time.Millisecond)
	s.status.Store(http.StatusBadGateway)
	if _, err := v.Validate(lookupMarkedToken(t, j, nil)); !errors.Is(err, ErrSessionUnreadable) {
		t.Fatalf("marked token, outage, no grants cached: %v", err)
	}
	if _, err := v.Validate(plain); err != nil {
		t.Fatalf("a token that needs no grants is bridged as it always was: %v", err)
	}
	// nothing cached at all
	cold := s.validator(j, time.Millisecond, 5*time.Minute)
	if _, err := cold.Validate(lookupMarkedToken(t, j, nil)); !errors.Is(err, ErrSessionUnreadable) {
		t.Fatalf("cold: %v", err)
	}
}

// Condition 4, for a newer token: a permission taken away raised the version, so an answer of the older version may hold a
// wider grant than the newer token's person has. During an outage the newer token is not bridged with it (503), on the
// way that asks and on the way that waits out a pause; the token of the answer's own version is, and an older one is revoked.
func TestValidate_ANewerMarkedTokenIsNotBridgedWithAnOlderVersionsGrants(t *testing.T) {
	j := newJWKSServer(t, "k1")
	wide := `{"permissions":{"c1":["resource.pod.delete","resource.*.read"]},"roles":{"c1":"Write"},"ns":{}}`
	for _, c := range []struct {
		name  string
		pause time.Duration
	}{{"the lookup is asked again", -1}, {"the lookup waits out a pause", time.Minute}} {
		s := newGrantsServer(t, 3, wide)
		v := NewJWTValidator(JWKSConfig{
			JWKSURL: j.srv.URL, Issuer: "iss", Audience: "aud",
			TokenVersionURL: s.srv.URL, TokenVersionCacheTTL: time.Millisecond, TokenVersionStaleTTL: 5 * time.Minute,
			TokenVersionFailurePause: c.pause,
		})
		older := lookupMarkedToken(t, j, nil)
		if p, err := v.Validate(older); err != nil || !p.Perms.HasForCluster("resource.pod.delete", "c1") {
			t.Fatalf("%s: %v %v", c.name, err, p.Perms)
		}
		time.Sleep(3 * time.Millisecond)
		s.status.Store(http.StatusBadGateway)
		// the token of the answer's own version is bridged, which also starts the pause where there is one
		if p, err := v.Validate(older); err != nil || !p.Perms.HasForCluster("resource.pod.delete", "c1") {
			t.Fatalf("%s: own version: %v %v", c.name, err, p.Perms)
		}
		newer := lookupMarkedToken(t, j, jwt.MapClaims{"tv": 4})
		p, err := v.Validate(newer)
		if !errors.Is(err, ErrSessionUnreadable) {
			t.Fatalf("%s: a newer token was bridged with the older answer: %v %v", c.name, err, p.Perms)
		}
		if p.Perms.HasForCluster("resource.pod.delete", "c1") {
			t.Fatalf("%s: WIDENED %v", c.name, p.Perms)
		}
		if _, err := v.Validate(lookupMarkedToken(t, j, jwt.MapClaims{"tv": 2})); !errors.Is(err, ErrTokenRevoked) {
			t.Fatalf("%s: an older token stays revoked: %v", c.name, err)
		}
	}
}

// A revoked marked token is as revoked as any.
func TestValidate_AMarkedTokenBehindTheVersionIsRevoked(t *testing.T) {
	j := newJWKSServer(t, "k1")
	s := newGrantsServer(t, 4, answerGrants)
	v := s.validator(j, 30*time.Second, 5*time.Minute)
	if _, err := v.Validate(lookupMarkedToken(t, j, nil)); !errors.Is(err, ErrTokenRevoked) {
		t.Fatalf("tv 3 against 4: %v", err)
	}
}
