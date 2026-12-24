package handler

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"io"
	"net/http"
	"net/url"
	"regexp"
	"strings"
	"sync"
	"time"

	"github.com/junginho0901/kubeast/services/pkg/auth"
)

// A log read on the query pool takes the pool's own minute and folds its audit rows (decision Q6) only when it is made
// for a dashboard the person may read: its ?dashboard= names one that dashboards-service gives them. Every other log
// read on the pool — a person calling /api/v1/obs/logsearch/* by hand with no dashboard, or naming one they may not
// read — keeps the console's rules, the log search's minute and a row a read, so the pool is not a cheaper way to read
// logs than the console (the review of 12-04, M2) — but for the one case below. The id is checked only for being readable, not for the query being
// that dashboard's: a person who may read any one dashboard gets the pool's rules for any query they send with its id
// (accepted, decision of 12-04), so the pool is cheaper than the console for them.

// dashboardReadTTL is how long an answer of dashboards-service stands for a person's grant, a dashboard and a cluster
// (dashboardReadKey).
const dashboardReadTTL = time.Minute

// dashboardReadFailTTL is how long a question dashboards-service did not answer stands as a no for the same: a 5xx, no
// answer in dashboardReadWait, or an answer that is not a dashboard's scope.
const dashboardReadFailTTL = 10 * time.Second

// dashboardReadMax is how many answers are kept; past it a new one is asked each time until the old expire.
const dashboardReadMax = 10000

// dashboardReadWait bounds the question to dashboards-service; past it the read keeps the console's rules.
const dashboardReadWait = 2 * time.Second

// dashboardReadBody bounds what is read of the answer: a dashboard's id and scope.
const dashboardReadBody = 64 << 10

// dashboardID is what a dashboard's id may be (dashboards-service makes UUIDs).
var dashboardID = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$`)

// dashboardReads asks dashboards-service whether a person may read a dashboard: GET /api/v1/dashboards/{id}/scope with
// the person's own token, which reads the dashboard's metadata alone and answers 200 with its scope for a dashboard they
// may read (shared or theirs, resource.dashboard.read on its cluster, a grant there limited to namespaces too), as GET
// /api/v1/dashboards/{id} decides; a yes is a scope of the read's cluster or of every cluster ("*"). The answer, yes or
// no, is kept dashboardReadTTL; a question that got no answer is kept as a no dashboardReadFailTTL, so a panel's reads
// in that time do not each ask again.
type dashboardReads struct {
	base   string
	cookie string
	client *http.Client
	now    func() time.Time

	mu    sync.Mutex
	kept  map[string]dashboardAnswer
	swept time.Time
}

type dashboardAnswer struct {
	ok    bool
	until time.Time
}

func newDashboardReads(base, cookie string) *dashboardReads {
	return &dashboardReads{base: base, cookie: cookie, client: &http.Client{Timeout: dashboardReadWait}, now: time.Now, kept: map[string]dashboardAnswer{}}
}

// readable says whether the person of r may read dashboard id made for clusterID.
func (d *dashboardReads) readable(r *http.Request, id, clusterID string) bool {
	if d == nil || !dashboardID.MatchString(id) {
		return false
	}
	payload, _ := auth.FromContext(r.Context())
	key, keyed := dashboardReadKey(payload, id, clusterID)
	now := d.now()
	if keyed {
		d.mu.Lock()
		a, ok := d.kept[key]
		d.mu.Unlock()
		if ok && now.Before(a.until) {
			return a.ok
		}
	}
	yes, kept := d.ask(r, id, clusterID)
	if kept > 0 && keyed {
		d.keep(key, yes, now, kept)
	}
	return yes
}

// dashboardReadKey is what an answer is kept under: the dashboard, the cluster, and what of the token dashboards-service
// answers by — the person (UserID: their private dashboards) and the grant this token holds (Perms, Namespaces, Roles,
// Role, and APIKeyID or System for a token of a key's ceiling or of a system), so two tokens of one person with other
// grants (a sign-in's and an API key's) never share an answer, and a token refreshed with the same grant does. Email,
// TokenVersion, AuthTime and ExpiresAt decide no answer (a revoked token is refused before the pool reads). The grant
// goes in as the digest of its JSON, whose maps are written in key order.
func dashboardReadKey(p auth.TokenPayload, id, clusterID string) (string, bool) {
	grant, err := json.Marshal(struct {
		UserID, Role, APIKeyID, System string
		Perms                          auth.PermissionMatrix
		Roles                          map[string]string
		Namespaces                     map[string][]string
	}{p.UserID, p.Role, p.APIKeyID, p.System, p.Perms, p.Roles, p.Namespaces})
	if err != nil {
		return "", false
	}
	sum := sha256.Sum256(grant)
	return hex.EncodeToString(sum[:]) + "\x00" + id + "\x00" + clusterID, true
}

func (d *dashboardReads) keep(key string, yes bool, now time.Time, ttl time.Duration) {
	d.mu.Lock()
	defer d.mu.Unlock()
	if now.Sub(d.swept) >= dashboardReadTTL {
		for k, a := range d.kept {
			if !now.Before(a.until) {
				delete(d.kept, k)
			}
		}
		d.swept = now
	}
	if len(d.kept) < dashboardReadMax {
		d.kept[key] = dashboardAnswer{ok: yes, until: now.Add(ttl)}
	}
}

// ask is dashboards-service's answer, yes or no, and how long it is kept: dashboardReadTTL for an answer (a refusal is
// one), dashboardReadFailTTL for a question it did not answer, and 0 when no question was asked (no token to ask with).
func (d *dashboardReads) ask(r *http.Request, id, clusterID string) (bool, time.Duration) {
	token := bearerOf(r, d.cookie)
	if token == "" {
		return false, 0
	}
	req, err := http.NewRequestWithContext(r.Context(), http.MethodGet, d.base+"/api/v1/dashboards/"+url.PathEscape(id)+"/scope", nil)
	if err != nil {
		return false, 0
	}
	req.Header.Set("Authorization", "Bearer "+token)
	req.Header.Set("Accept", "application/json")
	res, err := d.client.Do(req)
	if err != nil {
		if r.Context().Err() != nil {
			return false, 0
		}
		return false, dashboardReadFailTTL
	}
	defer res.Body.Close()
	if res.StatusCode >= 500 {
		return false, dashboardReadFailTTL
	}
	if res.StatusCode != http.StatusOK {
		_, _ = io.Copy(io.Discard, io.LimitReader(res.Body, dashboardReadBody))
		return false, dashboardReadTTL
	}
	var answer struct {
		Scope *struct {
			Cluster string `json:"cluster"`
		} `json:"scope"`
	}
	if err := json.NewDecoder(io.LimitReader(res.Body, dashboardReadBody)).Decode(&answer); err != nil || answer.Scope == nil {
		return false, dashboardReadFailTTL
	}
	// a dashboard of every cluster is "*" (dashboards-service reads "" as "*" too)
	c := answer.Scope.Cluster
	return c == "*" || c == "" || c == clusterID, dashboardReadTTL
}

// bearerOf is the token r was signed in with: its Authorization bearer, else its session cookie (as the sign-in check
// read it).
func bearerOf(r *http.Request, cookie string) string {
	if h := r.Header.Get("Authorization"); h != "" {
		if scheme, token, ok := strings.Cut(h, " "); ok && strings.EqualFold(scheme, "bearer") {
			return strings.TrimSpace(token)
		}
	}
	if cookie != "" {
		if c, err := r.Cookie(cookie); err == nil {
			return c.Value
		}
	}
	return ""
}

// authCookieName is the session cookie's name the sign-in check reads (AUTH_COOKIE_NAME).
func (h *Handler) authCookieName() string {
	if h == nil || h.cfg.AuthCookieName == "" {
		return "kubeast.token"
	}
	return h.cfg.AuthCookieName
}
