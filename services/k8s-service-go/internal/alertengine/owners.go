package alertengine

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"slices"
	"sync"
	"time"

	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/alertrules"
	"github.com/junginho0901/kubeast/services/pkg/auth"
	"github.com/junginho0901/kubeast/services/pkg/internalauth"
)

const (
	ownerFresh      = 10 * time.Second
	ownerStaleUse   = 5 * time.Minute
	ownerBatch      = 500
	ownerTimeout    = 5 * time.Second
	ownerLocksWait  = 2 * time.Second
	ownerAnswerCap  = 16 << 20
	ownerGrantsPath = "/api/v1/auth/internal/owner-grants"
)

// errNoOwnerAnswer is an owner auth-service did not answer for, which is neither a yes nor a no.
var errNoOwnerAnswer = errors.New("owner check unavailable")

// Owner is auth-service's answer about the owner of a rule.
type Owner struct {
	Exists        bool `json:"exists"`
	Pending       bool `json:"pending"`
	DormantLocked bool `json:"dormant_locked"`
	Grants        struct {
		Perms      auth.PermissionMatrix `json:"perms"`
		Namespaces map[string][]string   `json:"namespaces"`
	} `json:"grants"`
}

// judgeOwner is why the owner can no longer hold a rule, "" while they can. A locked dormant account goes on.
func judgeOwner(rule alertrules.Rule, o Owner) string {
	if !o.Exists || o.Pending {
		return alertrules.DisabledOwnerGone
	}
	p := auth.TokenPayload{Perms: o.Grants.Perms}
	if !p.HasPermissionForCluster("resource.alertrule.write", rule.ClusterID) ||
		!p.HasPermissionForCluster("resource.pod.read", rule.ClusterID) || len(o.Grants.Namespaces[rule.ClusterID]) > 0 ||
		rule.Kind == alertrules.KindEvent && !p.HasPermissionForCluster(auth.PermObjectsRead, rule.ClusterID) {
		return alertrules.DisabledOwnerGrant
	}
	return ""
}

// ownerChecks asks auth-service for the owners of the rules, all of them in one call at most every ownerFresh.
type ownerChecks struct {
	url, token string
	client     *http.Client
	now        func() time.Time

	mu      sync.Mutex
	wanted  []string
	answers map[string]ownerAnswer
	asked   time.Time
	// stale says whether the last failure was one the earlier answers may stand in for.
	stale bool
}

type ownerAnswer struct {
	owner Owner
	at    time.Time
}

func newOwnerChecks(authURL, token string, now func() time.Time) *ownerChecks {
	return &ownerChecks{url: authURL + ownerGrantsPath, token: token, now: now, answers: map[string]ownerAnswer{},
		// the internal token goes to auth-service and nowhere a redirect names
		client: &http.Client{Timeout: ownerTimeout, CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}}
}

// Want names the owners the next call asks about.
func (c *ownerChecks) Want(ids []string) {
	c.mu.Lock()
	defer c.mu.Unlock()
	c.wanted = slices.Compact(slices.Sorted(slices.Values(ids)))
}

// peek is the last answer about an owner, without asking; false while there is none.
func (c *ownerChecks) peek(id string) (Owner, bool) {
	c.mu.Lock()
	defer c.mu.Unlock()
	a, known := c.answers[id]
	return a.owner, known
}

// Owner answers for one owner: an answer younger than ownerFresh, else a new one. While auth-service times out or
// answers 503 the last answer stands for ownerStaleUse.
func (c *ownerChecks) Owner(ctx context.Context, id string) (Owner, error) {
	c.mu.Lock()
	defer c.mu.Unlock()
	now := c.now()
	a, known := c.answers[id]
	if known && now.Sub(a.at) < ownerFresh {
		return a.owner, nil
	}
	if now.Sub(c.asked) >= ownerFresh || !known && !slices.Contains(c.wanted, id) {
		if !slices.Contains(c.wanted, id) {
			c.wanted = append(c.wanted, id)
			slices.Sort(c.wanted)
		}
		c.asked = now
		c.refresh(ctx)
		a, known = c.answers[id]
	}
	switch {
	case known && now.Sub(a.at) < ownerFresh:
		return a.owner, nil
	case known && c.stale && now.Sub(a.at) <= ownerStaleUse:
		return a.owner, nil
	}
	return Owner{}, errNoOwnerAnswer
}

// refresh asks about every wanted owner; the caller holds mu. An owner an answer leaves out, or gives as null, loses
// what was kept of them: that is not an owner who does not exist.
func (c *ownerChecks) refresh(ctx context.Context) {
	for ids := range slices.Chunk(c.wanted, ownerBatch) {
		answer, retryable, err := c.ask(ctx, ids)
		if err != nil {
			c.stale = retryable
			if !retryable {
				clear(c.answers)
			}
			return
		}
		c.stale = false
		at := c.now()
		for _, id := range ids {
			if o := answer[id]; o != nil {
				c.answers[id] = ownerAnswer{*o, at}
			} else {
				delete(c.answers, id)
			}
		}
	}
}

func (c *ownerChecks) ask(ctx context.Context, ids []string) (answer map[string]*Owner, retryable bool, err error) {
	body, err := json.Marshal(map[string][]string{"user_ids": ids})
	if err != nil {
		return nil, false, err
	}
	// one caller's cancel must not fail the answer the others wait for
	ctx, cancel := context.WithTimeout(context.WithoutCancel(ctx), ownerTimeout)
	defer cancel()
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, c.url, bytes.NewReader(body))
	if err != nil {
		return nil, false, err
	}
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set(internalauth.Header, c.token)
	resp, err := c.client.Do(req)
	if err != nil {
		return nil, true, err
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		switch resp.StatusCode {
		case http.StatusBadGateway, http.StatusServiceUnavailable, http.StatusGatewayTimeout:
			return nil, true, fmt.Errorf("owner check: status %d", resp.StatusCode)
		}
		return nil, false, fmt.Errorf("owner check: status %d", resp.StatusCode)
	}
	// an answer that stops part way or runs out of time may come whole the next time; a wrong one will not
	data, err := io.ReadAll(io.LimitReader(resp.Body, ownerAnswerCap))
	if err != nil {
		return nil, true, fmt.Errorf("owner check: %w", err)
	}
	if err := json.Unmarshal(data, &answer); err != nil {
		return nil, false, fmt.Errorf("owner check: %w", err)
	}
	return answer, false, nil
}

// OwnerLocks says which users are dormant locked accounts, for the rule list of the API's own process. Answers stand
// for ownerFresh; while auth-service does not answer no one is said to be locked anew.
type OwnerLocks struct {
	checks *ownerChecks
}

// NewOwnerLocks asks the auth-service at authURL with the internal token.
func NewOwnerLocks(authURL, token string) *OwnerLocks {
	c := newOwnerChecks(authURL, token, time.Now)
	// a list waits this long for the locks and no longer
	c.client.Timeout = ownerLocksWait
	return &OwnerLocks{checks: c}
}

// Locked is which of the users are dormant locked. One request at a time asks; the others take what is kept.
func (o *OwnerLocks) Locked(ctx context.Context, userIDs []string) map[string]bool {
	c := o.checks
	c.mu.Lock()
	now := c.now()
	var ask []string
	for _, id := range slices.Compact(slices.Sorted(slices.Values(userIDs))) {
		if a, ok := c.answers[id]; id != "" && (!ok || now.Sub(a.at) >= ownerFresh) {
			ask = append(ask, id)
		}
	}
	if len(ask) > 0 && now.Sub(c.asked) >= time.Second {
		c.asked = now
		// the lock is let go while auth-service is asked, so a slow one holds up no other list
		c.mu.Unlock()
		answer, _, err := c.ask(ctx, ask[:min(len(ask), ownerBatch)])
		c.mu.Lock()
		if err == nil {
			at := c.now()
			for id, owner := range answer {
				if owner != nil {
					c.answers[id] = ownerAnswer{*owner, at}
				}
			}
		}
	}
	defer c.mu.Unlock()
	out := map[string]bool{}
	for _, id := range userIDs {
		if a, ok := c.answers[id]; ok && a.owner.DormantLocked && c.now().Sub(a.at) < ownerStaleUse {
			out[id] = true
		}
	}
	return out
}
