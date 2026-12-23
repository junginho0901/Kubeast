package handler

import (
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"

	"github.com/go-chi/chi/v5"

	"github.com/junginho0901/kubeast/services/pkg/audit"
	"github.com/junginho0901/kubeast/services/pkg/auth"
)

const evictionPath = "/api/v1/namespaces/shop/pods/web-1/eviction"

// evictAPI answers an eviction with a fixed Status and records every request: an eviction that a budget refused must not
// be followed by anything else (no delete).
type evictAPI struct {
	mu     sync.Mutex
	seen   []string
	status int
	body   string
	// the pod a read answers (a creation time the screen names is checked against it) and the eviction the cluster got
	pod       string
	evictBody string
}

func (a *evictAPI) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	a.mu.Lock()
	a.seen = append(a.seen, r.Method+" "+r.URL.Path)
	a.mu.Unlock()
	w.Header().Set("Content-Type", "application/json")
	if r.Method == http.MethodGet && r.URL.Path == "/api/v1/namespaces/shop/pods/web-1" && a.pod != "" {
		_, _ = w.Write([]byte(a.pod))
		return
	}
	if r.Method == http.MethodPost && r.URL.Path == evictionPath {
		raw, _ := io.ReadAll(r.Body)
		a.mu.Lock()
		a.evictBody = string(raw)
		a.mu.Unlock()
	}
	if r.Method != http.MethodPost || r.URL.Path != evictionPath {
		w.WriteHeader(http.StatusNotFound)
		_, _ = w.Write([]byte(`{"kind":"Status","apiVersion":"v1","status":"Failure","reason":"NotFound","code":404}`))
		return
	}
	w.WriteHeader(a.status)
	_, _ = w.Write([]byte(a.body))
}

func askEvict(t *testing.T, a *evictAPI, perms auth.PermissionMatrix) (*httptest.ResponseRecorder, *memAudit) {
	t.Helper()
	return askEvictQuery(t, a, perms, "")
}

func askEvictQuery(t *testing.T, a *evictAPI, perms auth.PermissionMatrix, extra string) (*httptest.ResponseRecorder, *memAudit) {
	t.Helper()
	srv := httptest.NewServer(a)
	t.Cleanup(srv.Close)
	h := metricsHandler(t, srv.URL)
	rows := &memAudit{}
	h.auditStore = rows
	r := chi.NewRouter()
	r.Group(func(r chi.Router) {
		r.Use(PathParams)
		r.Use(h.ClusterMiddleware)
		r.Post("/api/v1/namespaces/{namespace}/pods/{name}/evict", h.EvictPod)
	})
	req := httptest.NewRequest(http.MethodPost, "/api/v1/namespaces/shop/pods/web-1/evict?cluster=c1"+extra, nil)
	req = req.WithContext(auth.WithPayload(req.Context(), auth.TokenPayload{UserID: "u1", Perms: perms}))
	rec := httptest.NewRecorder()
	r.ServeHTTP(rec, req)
	return rec, rows
}

var allPerms = auth.PermissionMatrix{"*": {"*"}}

const budgetStatus = `{"kind":"Status","apiVersion":"v1","status":"Failure","message":"Cannot evict pod as it would violate the pod's disruption budget.","reason":"TooManyRequests","details":{"causes":[{"reason":"DisruptionBudget","message":"The disruption budget web-pdb needs 2 healthy pods and has 2 currently"}]},"code":429}`

// The API server answers 429 for a budget's refusal and for its own overload: the budget's is 409 with a code the screen
// reads, the API server's words as they are, and nothing else is asked of the cluster (no delete after a refusal).
func TestEvictRefusedByABudgetIsAConflictWithItsReasonAndNothingIsDeleted(t *testing.T) {
	// the cause type of a PDB in policy/v1 is DisruptionBudget: the API server sets it as the cause's `reason` field
	a := &evictAPI{status: http.StatusTooManyRequests, body: budgetStatus}
	rec, rows := askEvict(t, a, allPerms)
	if rec.Code != http.StatusConflict {
		t.Fatalf("status %d: %s", rec.Code, rec.Body)
	}
	var got map[string]string
	if err := json.Unmarshal(rec.Body.Bytes(), &got); err != nil {
		t.Fatal(err)
	}
	if got["code"] != "pdb_blocked" || got["pdb"] != "web-pdb" || !strings.Contains(got["detail"], "needs 2 healthy pods and has 2 currently") {
		t.Fatalf("answer = %v", got)
	}
	if len(a.seen) != 1 || a.seen[0] != "POST "+evictionPath {
		t.Fatalf("the cluster was asked %v, want the one eviction", a.seen)
	}
	if len(rows.rows) != 1 || rows.rows[0].Action != "k8s.pod.evict" || rows.rows[0].Result != audit.ResultFailure || rows.rows[0].TargetID != "web-1" {
		t.Fatalf("audit = %+v", rows.rows)
	}
}

// A 429 with no budget in it (the API server's own overload) is not a budget's refusal: it takes the way any other
// failure takes.
func TestEvictRefusedWithoutABudgetCauseIsNotABudgetRefusal(t *testing.T) {
	a := &evictAPI{status: http.StatusTooManyRequests, body: `{"kind":"Status","apiVersion":"v1","status":"Failure","message":"too many requests, retry later","reason":"TooManyRequests","code":429}`}
	rec, rows := askEvict(t, a, allPerms)
	if rec.Code == http.StatusConflict || strings.Contains(rec.Body.String(), "pdb_blocked") {
		t.Fatalf("an overload read as a budget: %d %s", rec.Code, rec.Body)
	}
	if len(rows.rows) != 1 || rows.rows[0].Result != audit.ResultFailure {
		t.Fatalf("audit = %+v", rows.rows)
	}
}

// A caller the cluster does not allow pods/eviction is refused with the cluster's words, and the row says failed.
func TestEvictRefusedByTheClusterIsForbidden(t *testing.T) {
	a := &evictAPI{status: http.StatusForbidden, body: `{"kind":"Status","apiVersion":"v1","status":"Failure","message":"pods \"web-1\" is forbidden: User \"u1\" cannot create resource \"pods/eviction\"","reason":"Forbidden","code":403}`}
	rec, rows := askEvict(t, a, allPerms)
	if rec.Code != http.StatusForbidden || !strings.Contains(rec.Body.String(), "pods/eviction") {
		t.Fatalf("%d %s", rec.Code, rec.Body)
	}
	if len(rows.rows) != 1 || rows.rows[0].Result != audit.ResultFailure {
		t.Fatalf("audit = %+v", rows.rows)
	}
}

func TestEvictAnsweredSucceedsAndIsAudited(t *testing.T) {
	a := &evictAPI{status: http.StatusCreated, body: `{"kind":"Status","apiVersion":"v1","status":"Success","code":201}`}
	rec, rows := askEvict(t, a, allPerms)
	if rec.Code != http.StatusOK || !strings.Contains(rec.Body.String(), `"evicted":true`) {
		t.Fatalf("%d %s", rec.Code, rec.Body)
	}
	if len(rows.rows) != 1 || rows.rows[0].Action != "k8s.pod.evict" || rows.rows[0].Result == audit.ResultFailure {
		t.Fatalf("audit = %+v", rows.rows)
	}
}

// The pod delete's key is what an eviction needs: a caller without it never reaches the cluster.
func TestEvictNeedsThePodDeleteKey(t *testing.T) {
	a := &evictAPI{status: http.StatusCreated, body: `{}`}
	rec, _ := askEvict(t, a, auth.PermissionMatrix{"resource.pod": {"read"}})
	if rec.Code != http.StatusForbidden {
		t.Fatalf("%d %s", rec.Code, rec.Body)
	}
	if len(a.seen) != 0 {
		t.Fatalf("the cluster was asked %v", a.seen)
	}
}

const shownPod = `{"kind":"Pod","apiVersion":"v1","metadata":{"name":"web-1","namespace":"shop","uid":"uid-new","creationTimestamp":"2026-12-19T10:00:00Z"}}`

// The pod the screen was showing was replaced by one of the same name: the eviction is refused (409) and never sent.
func TestEvictOfAPodReplacedSinceIsRefusedAndNotSent(t *testing.T) {
	a := &evictAPI{status: http.StatusCreated, body: `{"kind":"Status","apiVersion":"v1","status":"Success","code":201}`, pod: shownPod}
	// 2026-12-19T09:00:00Z: the pod that was shown, not the one of the same name now
	rec, rows := askEvictQuery(t, a, allPerms, "&created=1797670800")
	if rec.Code != http.StatusConflict || !strings.Contains(rec.Body.String(), "replaced") {
		t.Fatalf("%d %s", rec.Code, rec.Body)
	}
	for _, s := range a.seen {
		if strings.HasPrefix(s, "POST") {
			t.Fatalf("the cluster was asked %v", a.seen)
		}
	}
	if len(rows.rows) != 1 || rows.rows[0].Result != audit.ResultFailure {
		t.Fatalf("audit = %+v", rows.rows)
	}
}

// The pod that was shown is evicted on its UID, so a pod made between the read and the eviction is not taken.
func TestEvictOfTheShownPodGoesOnItsUID(t *testing.T) {
	a := &evictAPI{status: http.StatusCreated, body: `{"kind":"Status","apiVersion":"v1","status":"Success","code":201}`, pod: shownPod}
	// 2026-12-19T10:00:00Z
	rec, _ := askEvictQuery(t, a, allPerms, "&created=1797674400")
	if rec.Code != http.StatusOK {
		t.Fatalf("%d %s", rec.Code, rec.Body)
	}
	if !strings.Contains(a.evictBody, `"uid":"uid-new"`) || !strings.Contains(a.evictBody, "preconditions") {
		t.Fatalf("eviction body = %s", a.evictBody)
	}
}

func TestEvictWithABadCreatedIsRefused(t *testing.T) {
	a := &evictAPI{status: http.StatusCreated, body: `{}`, pod: shownPod}
	rec, _ := askEvictQuery(t, a, allPerms, "&created=-5")
	if rec.Code != http.StatusBadRequest || len(a.seen) != 0 {
		t.Fatalf("%d %s seen=%v", rec.Code, rec.Body, a.seen)
	}
}
