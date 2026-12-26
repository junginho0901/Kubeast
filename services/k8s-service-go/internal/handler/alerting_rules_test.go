package handler_test

// The alert engine's API by path: who may read and write which cluster's rules and silences, and what the answers and
// the audit rows hold. The database and the clusters are stand-ins.

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"net/url"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/go-chi/chi/v5"
	corev1 "k8s.io/api/core/v1"
	apierrors "k8s.io/apimachinery/pkg/api/errors"
	"k8s.io/apimachinery/pkg/runtime/schema"

	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/alertrules"
	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/handler"
	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/k8s"
	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/routes"
	"github.com/junginho0901/kubeast/services/pkg/audit"
	"github.com/junginho0901/kubeast/services/pkg/auth"
	"github.com/junginho0901/kubeast/services/pkg/cluster"
)

type engineRules struct {
	rules    map[string]alertrules.Listed
	silences map[string]alertrules.Silence
	writes   []string
	scopes   []alertrules.Scope
	full     bool
	counts   map[string]alertrules.SeriesCount
	counted  int
}

func (f *engineRules) SeriesCounts(_ context.Context, ids []string) (map[string]alertrules.SeriesCount, error) {
	f.counted++
	out := map[string]alertrules.SeriesCount{}
	for _, id := range ids {
		if n, ok := f.counts[id]; ok {
			out[id] = n
		}
	}
	return out, nil
}

func (f *engineRules) Page(_ context.Context, scope alertrules.Scope, _, _ int) ([]alertrules.Listed, int, error) {
	f.scopes = append(f.scopes, scope)
	var out []alertrules.Listed
	for _, r := range f.rules {
		if scope.Has(r.ClusterID) {
			out = append(out, r)
		}
	}
	return out, len(out), nil
}

func (f *engineRules) GetListed(_ context.Context, id string) (alertrules.Listed, error) {
	r, ok := f.rules[id]
	if !ok {
		return r, alertrules.ErrNotFound
	}
	return r, nil
}

func (f *engineRules) CreateCapped(_ context.Context, r alertrules.Rule, _ int) (alertrules.Rule, error) {
	if f.full {
		return alertrules.Rule{}, alertrules.ErrLimit
	}
	f.writes = append(f.writes, "create "+r.ClusterID)
	r.Version = 1
	return r, nil
}

func (f *engineRules) Update(_ context.Context, r alertrules.Rule) (alertrules.Rule, error) {
	f.writes = append(f.writes, fmt.Sprintf("update %s owner=%s enabled=%t", r.ID, r.OwnerUserID, r.Enabled))
	return r, nil
}

func (f *engineRules) Delete(_ context.Context, id string, _ int) error {
	f.writes = append(f.writes, "delete "+id)
	return nil
}

func (f *engineRules) InboxSeen(context.Context, string, string) (time.Time, bool, error) {
	return time.Time{}, false, nil
}

func (f *engineRules) CountByStore(context.Context, string, string, bool) (int, error) { return 0, nil }

func (f *engineRules) Instances(_ context.Context, scope alertrules.Scope, _, _ string, _, _ int) ([]alertrules.Instance, int, error) {
	f.scopes = append(f.scopes, scope)
	return nil, 0, nil
}

func (f *engineRules) History(_ context.Context, scope alertrules.Scope, _, _ string, _ *alertrules.HistoryCursor, _ int) ([]alertrules.HistoryRow, error) {
	f.scopes = append(f.scopes, scope)
	return nil, nil
}

func (f *engineRules) Status(context.Context) (alertrules.EngineStatus, error) {
	return alertrules.EngineStatus{Holder: "pod-1"}, nil
}

func (f *engineRules) Silences(_ context.Context, scope alertrules.Scope, _, _ int) ([]alertrules.Silence, int, error) {
	f.scopes = append(f.scopes, scope)
	return nil, 0, nil
}

func (f *engineRules) GetSilence(_ context.Context, id string) (alertrules.Silence, error) {
	s, ok := f.silences[id]
	if !ok {
		return s, alertrules.ErrNotFound
	}
	return s, nil
}

func (f *engineRules) CreateSilence(_ context.Context, s alertrules.Silence, _ time.Duration) (alertrules.Silence, error) {
	f.writes = append(f.writes, "silence "+s.ClusterID)
	return s, nil
}

func (f *engineRules) ExpireSilence(_ context.Context, id string) error {
	f.writes = append(f.writes, "expire "+id)
	return nil
}

type engineClusters struct {
	mu    sync.Mutex
	asked []string
	err   error
	// wait holds a cluster's answer back, so the checks of one save end in another order than they began
	wait map[string]time.Duration
	// hang answers only when the caller's time is over (or after 2 s, as a success); boom panics
	hang, boom string
	// what an event rule's save and preview are answered
	events      []corev1.Event
	eventsTotal int
	eventsErr   error
	// running and most count the checks under way at once
	running, most int
	// empty answers a check with no series
	empty bool
}

func (c *engineClusters) Known(context.Context, cluster.ID) error { return nil }

func (c *engineClusters) EventsReadable(_ context.Context, id cluster.ID) error {
	c.mu.Lock()
	defer c.mu.Unlock()
	c.asked = append(c.asked, "events "+string(id))
	return c.eventsErr
}

func (c *engineClusters) Events(context.Context, cluster.ID, int) ([]corev1.Event, int, error) {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.events, c.eventsTotal, c.eventsErr
}

func (c *engineClusters) Check(ctx context.Context, id cluster.ID, _, _, _ string) (k8s.RuleCheck, bool, error) {
	c.mu.Lock()
	c.asked = append(c.asked, string(id))
	wait := c.wait[string(id)]
	c.running++
	c.most = max(c.most, c.running)
	c.mu.Unlock()
	defer func() {
		c.mu.Lock()
		c.running--
		c.mu.Unlock()
	}()
	switch string(id) {
	case c.boom:
		panic("boom")
	case c.hang:
		select {
		case <-ctx.Done():
			// as a store's error that does not keep the deadline's
			return k8s.RuleCheck{}, false, errors.New("the read failed")
		case <-time.After(2 * time.Second):
		}
	}
	time.Sleep(wait)
	if c.empty {
		return k8s.RuleCheck{}, false, c.err
	}
	return k8s.RuleCheck{Series: 1}, false, c.err
}

type engineRows struct{ rows []audit.Record }

func (a *engineRows) Write(_ context.Context, rec audit.Record) (int64, error) {
	a.rows = append(a.rows, rec)
	return int64(len(a.rows)), nil
}

type engineRig struct {
	store    *engineRules
	clusters *engineClusters
	rows     *engineRows
	router   chi.Router
	handler  *handler.Handler
}

func newEngineRig() *engineRig {
	rule := func(id, clusterID string) alertrules.Listed {
		return alertrules.Listed{Rule: alertrules.Rule{ID: id, ClusterID: clusterID, Kind: alertrules.KindMetric, Name: id, Expr: "up == 0",
			IntervalS: 60, Threshold: 1, NoDataState: alertrules.NoDataOK, ErrorState: alertrules.ErrorError, OwnerUserID: "owner", Version: 1}}
	}
	rig := &engineRig{
		store: &engineRules{
			rules:    map[string]alertrules.Listed{"ra": rule("ra", "a"), "rb": rule("rb", "b")},
			silences: map[string]alertrules.Silence{"sa": {ID: "sa", ClusterID: "a"}, "sb": {ID: "sb", ClusterID: "b"}},
		},
		clusters: &engineClusters{},
		rows:     &engineRows{},
		router:   chi.NewRouter(),
	}
	rig.handler = handler.NewAlertEngineHandler(rig.store, rig.clusters, rig.rows)
	routes.RegisterAlertEngine(rig.router, rig.handler)
	return rig
}

func (rig *engineRig) do(p auth.TokenPayload, method, path, body string) *httptest.ResponseRecorder {
	req := httptest.NewRequest(method, path, strings.NewReader(body))
	req = req.WithContext(auth.WithPayload(req.Context(), p))
	w := httptest.NewRecorder()
	rig.router.ServeHTTP(w, req)
	return w
}

var engineWriter = []string{"resource.pod.read", "resource.alertrule.write", "resource.alert.silence"}

const engineSilenceBody = `{"cluster_id":"a","matchers":[{"name":"alertname","value":"X","isRegex":false,"isEqual":true}],"duration_minutes":60,"comment":"deploy"}`

func engineWrites() [][3]string {
	return [][3]string{
		{"POST", "/api/v1/alertengine/rules", `{"cluster_ids":["a"],"name":"r","expr":"up == 0"}`},
		{"POST", "/api/v1/alertengine/rules/preview", `{"cluster_id":"a","name":"r","expr":"up == 0"}`},
		{"PUT", "/api/v1/alertengine/rules/ra", `{"version":1,"name":"r","expr":"up == 0"}`},
		{"PUT", "/api/v1/alertengine/rules/ra/enabled", `{"enabled":true,"version":1}`},
		{"DELETE", "/api/v1/alertengine/rules/ra?version=1", ""},
		{"POST", "/api/v1/alertengine/silences", engineSilenceBody},
		{"DELETE", "/api/v1/alertengine/silences/sa", ""},
	}
}

func engineReads() []string {
	return []string{"/api/v1/alertengine/rules", "/api/v1/alertengine/rules?cluster=a", "/api/v1/alertengine/rules/ra",
		"/api/v1/alertengine/instances", "/api/v1/alertengine/history", "/api/v1/alertengine/status", "/api/v1/alertengine/silences"}
}

// A grant limited to namespaces reads and writes no rule, whatever permissions it holds.
func TestAlertEngineRefusesAGrantLimitedToNamespaces(t *testing.T) {
	rig := newEngineRig()
	limited := auth.TokenPayload{UserID: "u", Perms: auth.PermissionMatrix{"a": engineWriter}, Namespaces: map[string][]string{"a": {"shop"}}}
	for _, path := range engineReads() {
		if w := rig.do(limited, "GET", path, ""); w.Code != http.StatusForbidden {
			t.Errorf("GET %s: %d %s", path, w.Code, w.Body.String())
		}
	}
	for _, c := range engineWrites() {
		if w := rig.do(limited, c[0], c[1], c[2]); w.Code != http.StatusForbidden {
			t.Errorf("%s %s: %d %s", c[0], c[1], w.Code, w.Body.String())
		}
	}
	if len(rig.store.writes) != 0 || len(rig.clusters.asked) != 0 {
		t.Errorf("writes %v, clusters asked %v", rig.store.writes, rig.clusters.asked)
	}
}

// Reading is not writing: a reader of the whole cluster writes nothing, and reads no cluster it has no grant in.
func TestAlertEngineAsksForTheWritePermission(t *testing.T) {
	rig := newEngineRig()
	reader := auth.TokenPayload{UserID: "u", Perms: auth.PermissionMatrix{"a": {"resource.pod.read"}}}
	for _, c := range engineWrites() {
		if w := rig.do(reader, c[0], c[1], c[2]); w.Code != http.StatusForbidden {
			t.Errorf("%s %s: %d %s", c[0], c[1], w.Code, w.Body.String())
		}
	}
	if len(rig.store.writes) != 0 || len(rig.clusters.asked) != 0 {
		t.Errorf("writes %v, clusters asked %v", rig.store.writes, rig.clusters.asked)
	}
	for _, path := range engineReads() {
		if w := rig.do(reader, "GET", path, ""); w.Code != http.StatusOK {
			t.Errorf("GET %s: %d %s", path, w.Code, w.Body.String())
		}
	}
	for _, path := range []string{"/api/v1/alertengine/rules/rb", "/api/v1/alertengine/rules?cluster=b"} {
		if w := rig.do(reader, "GET", path, ""); w.Code != http.StatusNotFound {
			t.Errorf("GET %s: %d %s", path, w.Code, w.Body.String())
		}
	}
	for _, scope := range rig.store.scopes {
		if !scope.Has("a") || scope.Has("b") {
			t.Errorf("a list was asked for %+v", scope)
		}
	}
	if w := rig.do(reader, "GET", "/api/v1/alertengine/status", ""); strings.Contains(w.Body.String(), "pod-1") {
		t.Errorf("the status names the pod: %s", w.Body.String())
	}
}

// A save into two clusters checks each on its own: the one the caller cannot read is "not found", is never asked, and
// has its own failed row.
func TestAlertEngineSaveChecksEachCluster(t *testing.T) {
	rig := newEngineRig()
	writer := auth.TokenPayload{UserID: "u", Perms: auth.PermissionMatrix{"a": engineWriter}}
	w := rig.do(writer, "POST", "/api/v1/alertengine/rules", `{"cluster_ids":["a","b","a"],"name":"r","expr":"up == 0"}`)
	if w.Code != http.StatusMultiStatus {
		t.Fatalf("%d %s", w.Code, w.Body.String())
	}
	var answer struct {
		Results []struct {
			ClusterID string `json:"cluster_id"`
			Status    string `json:"status"`
			Code      string `json:"code"`
		} `json:"results"`
	}
	if err := json.Unmarshal(w.Body.Bytes(), &answer); err != nil {
		t.Fatal(err)
	}
	if len(answer.Results) != 2 || answer.Results[0].Status != "created" || answer.Results[1].Status != "failed" || answer.Results[1].Code != "not_found" {
		t.Errorf("results %+v", answer.Results)
	}
	if fmt.Sprint(rig.store.writes) != "[create a]" || fmt.Sprint(rig.clusters.asked) != "[a]" {
		t.Errorf("writes %v, clusters asked %v", rig.store.writes, rig.clusters.asked)
	}
	if len(rig.rows.rows) != 2 {
		t.Fatalf("%d audit rows", len(rig.rows.rows))
	}
	for i, want := range []string{"a", "b"} {
		row := rig.rows.rows[i]
		if row.Action != "alert.rule.create" || row.Cluster != want || strings.Contains(string(row.After), "up == 0") {
			t.Errorf("row %d: %s %s %s", i, row.Action, row.Cluster, row.After)
		}
	}
}

// The clusters of one save are checked together; the answer, the writes and the rows keep the order they were named in.
func TestAlertEngineSaveKeepsTheOrder(t *testing.T) {
	rig := newEngineRig()
	rig.clusters.wait = map[string]time.Duration{"a": 60 * time.Millisecond, "b": 30 * time.Millisecond}
	writer := auth.TokenPayload{UserID: "u", Perms: auth.PermissionMatrix{"a": engineWriter, "b": engineWriter, "c": engineWriter}}
	w := rig.do(writer, "POST", "/api/v1/alertengine/rules", `{"cluster_ids":["a","b","c"],"name":"r","expr":"up == 0"}`)
	if w.Code != http.StatusOK || fmt.Sprint(rig.store.writes) != "[create a create b create c]" {
		t.Fatalf("%d, writes %v", w.Code, rig.store.writes)
	}
	for i, want := range []string{"a", "b", "c"} {
		if rig.rows.rows[i].Cluster != want {
			t.Errorf("row %d is of %s", i, rig.rows.rows[i].Cluster)
		}
	}
}

func TestAlertEngineCheckLimit(t *testing.T) {
	for _, c := range []struct {
		clusters int
		want     time.Duration
	}{{1, 20 * time.Second}, {8, 20 * time.Second}, {9, 20 * time.Second}, {16, 20 * time.Second},
		{17, 49 * time.Second / 3}, {50, 7 * time.Second}} {
		if got := handler.AlertCheckLimit(c.clusters); got != c.want {
			t.Errorf("%d clusters: %s, want %s", c.clusters, got, c.want)
		}
	}
}

func TestAlertEngineSaveChecksEightAtOnce(t *testing.T) {
	rig := newEngineRig()
	rig.clusters.wait = map[string]time.Duration{}
	perms := auth.PermissionMatrix{}
	var ids []string
	for i := range 20 {
		id := fmt.Sprintf("c%02d", i)
		ids = append(ids, `"`+id+`"`)
		perms[id] = engineWriter
		rig.clusters.wait[id] = 50 * time.Millisecond
	}
	w := rig.do(auth.TokenPayload{UserID: "u", Perms: perms}, "POST", "/api/v1/alertengine/rules",
		`{"cluster_ids":[`+strings.Join(ids, ",")+`],"name":"r","expr":"up == 0"}`)
	if w.Code != http.StatusOK || rig.clusters.most != 8 {
		t.Errorf("%d, %d checks at once", w.Code, rig.clusters.most)
	}
}

// A cluster that does not answer in time, and a check that panics, fail their own line alone.
func TestAlertEngineSaveEndsASlowAndABrokenCheck(t *testing.T) {
	defer handler.SetAlertCheckLimits(50*time.Millisecond, time.Second)()
	for _, c := range []struct{ hang, boom, code string }{{"b", "", "timeout"}, {"", "b", "check_failed"}} {
		rig := newEngineRig()
		rig.clusters.hang, rig.clusters.boom = c.hang, c.boom
		writer := auth.TokenPayload{UserID: "u", Perms: auth.PermissionMatrix{"a": engineWriter, "b": engineWriter}}
		w := rig.do(writer, "POST", "/api/v1/alertengine/rules", `{"cluster_ids":["a","b"],"name":"r","expr":"up == 0"}`)
		if w.Code != http.StatusMultiStatus || !strings.Contains(w.Body.String(), `"code":"`+c.code+`"`) || fmt.Sprint(rig.store.writes) != "[create a]" {
			t.Errorf("%s: %d %s, writes %v", c.code, w.Code, w.Body.String(), rig.store.writes)
		}
	}
}

// A rule kept off asks no cluster; a refused change of a grant limited to namespaces has its row; a history cursor or
// offset it cannot take is a 400; a silence shows its maker's id.
func TestAlertEngineSmallAnswers(t *testing.T) {
	rig := newEngineRig()
	writer := auth.TokenPayload{UserID: "u", Email: "u@example.com", Perms: auth.PermissionMatrix{"a": engineWriter}}
	if w := rig.do(writer, "PUT", "/api/v1/alertengine/rules/ra", `{"version":1,"name":"r","expr":"up == 0"}`); w.Code != http.StatusOK || len(rig.clusters.asked) != 0 {
		t.Errorf("a rule kept off: %d %s, asked %v", w.Code, w.Body.String(), rig.clusters.asked)
	}
	for _, q := range []string{"offset=1", "before=999999999999999999:1", "before=-1:1"} {
		if w := rig.do(writer, "GET", "/api/v1/alertengine/history?"+q, ""); w.Code != http.StatusBadRequest {
			t.Errorf("history?%s: %d %s", q, w.Code, w.Body.String())
		}
	}
	if w := rig.do(writer, "POST", "/api/v1/alertengine/silences", engineSilenceBody); !strings.Contains(w.Body.String(), `"created_by":"u"`) {
		t.Errorf("a silence's maker: %s", w.Body.String())
	}
	before := len(rig.rows.rows)
	limited := auth.TokenPayload{UserID: "u", Perms: auth.PermissionMatrix{"a": engineWriter}, Namespaces: map[string][]string{"a": {"shop"}}}
	rig.do(limited, "PUT", "/api/v1/alertengine/rules/ra", `{"version":1,"name":"r","expr":"up == 0"}`)
	if len(rig.rows.rows) != before+1 || rig.rows.rows[before].Action != "alert.rule.update" {
		t.Errorf("%d rows after a refused change", len(rig.rows.rows)-before)
	}
}

// A caller refused in every cluster writes one audit row for the request, and is answered a line for each.
func TestAlertEngineRefusedEverywhereWritesOneRow(t *testing.T) {
	rig := newEngineRig()
	stranger := auth.TokenPayload{UserID: "u"}
	w := rig.do(stranger, "POST", "/api/v1/alertengine/rules", `{"cluster_ids":["a","b","c"],"name":"r","expr":"up == 0"}`)
	if w.Code != http.StatusNotFound || strings.Count(w.Body.String(), `"status":"failed"`) != 3 {
		t.Errorf("%d %s", w.Code, w.Body.String())
	}
	if len(rig.rows.rows) != 1 || len(rig.clusters.asked) != 0 {
		t.Errorf("%d audit rows, clusters asked %v", len(rig.rows.rows), rig.clusters.asked)
	}
}

// A grant in one cluster ends no silence of another.
func TestAlertEngineSilenceOfAnotherCluster(t *testing.T) {
	rig := newEngineRig()
	writer := auth.TokenPayload{UserID: "u", Perms: auth.PermissionMatrix{"a": engineWriter}}
	if w := rig.do(writer, "DELETE", "/api/v1/alertengine/silences/sb", ""); w.Code != http.StatusNotFound {
		t.Errorf("%d %s", w.Code, w.Body.String())
	}
	if len(rig.store.writes) != 0 {
		t.Errorf("writes %v", rig.store.writes)
	}
}

// The count auth-service asks for is for whoever may change a cluster.
func TestAlertEngineRuleCountAsksForTheClusterPermission(t *testing.T) {
	rig := newEngineRig()
	h := handler.NewAlertEngineHandler(rig.store, rig.clusters, rig.rows)
	router := chi.NewRouter()
	router.Get("/internal/clusters/{id}/alert-rule-count", h.AlertRuleCount)
	for _, c := range []struct {
		perms  []string
		status int
	}{{engineWriter, http.StatusForbidden}, {[]string{auth.PermClustersUpdate}, http.StatusOK}} {
		req := httptest.NewRequest("GET", "/internal/clusters/a/alert-rule-count?store=main", nil)
		req = req.WithContext(auth.WithPayload(req.Context(), auth.TokenPayload{UserID: "u", Perms: auth.PermissionMatrix{"*": c.perms}}))
		w := httptest.NewRecorder()
		router.ServeHTTP(w, req)
		if w.Code != c.status {
			t.Errorf("%v: %d %s", c.perms, w.Code, w.Body.String())
		}
	}
}

// What a store or a cluster said stays out of the audit row, and its address out of the answer.
func TestAlertEngineKeepsAddressesOut(t *testing.T) {
	rig := newEngineRig()
	rig.clusters.err = fmt.Errorf("%w: %w", k8s.ErrPrometheusUpstream, &url.Error{Op: "Get", URL: "http://metrics.internal:9090/api/v1/query",
		Err: errors.New("dial tcp 10.0.0.7:9090: connect: connection refused")})
	writer := auth.TokenPayload{UserID: "u", Perms: auth.PermissionMatrix{"a": engineWriter}}
	for _, c := range [][3]string{
		{"POST", "/api/v1/alertengine/rules", `{"cluster_ids":["a"],"name":"r","expr":"up == 0"}`},
		{"POST", "/api/v1/alertengine/rules/preview", `{"cluster_id":"a","name":"r","expr":"up == 0"}`},
		{"PUT", "/api/v1/alertengine/rules/ra", `{"version":1,"name":"r","expr":"up == 0","enabled":true}`},
	} {
		w := rig.do(writer, c[0], c[1], c[2])
		if w.Code != http.StatusBadGateway || strings.Contains(w.Body.String(), "10.0.0.7") || strings.Contains(w.Body.String(), "metrics.internal") {
			t.Errorf("%s %s: %d %s", c[0], c[1], w.Code, w.Body.String())
		}
	}
	for _, row := range rig.rows.rows {
		if row.Error != "check_failed" {
			t.Errorf("%s: error %q", row.Action, row.Error)
		}
	}
	if len(rig.store.writes) != 0 {
		t.Errorf("writes %v", rig.store.writes)
	}
}

func TestAlertEngineLimit(t *testing.T) {
	rig := newEngineRig()
	rig.store.full = true
	writer := auth.TokenPayload{UserID: "u", Perms: auth.PermissionMatrix{"a": engineWriter}}
	w := rig.do(writer, "POST", "/api/v1/alertengine/rules", `{"cluster_ids":["a"],"name":"r","expr":"up == 0"}`)
	if w.Code != http.StatusConflict || !strings.Contains(w.Body.String(), `"code":"limit"`) {
		t.Errorf("a full cluster: %d %s", w.Code, w.Body.String())
	}
	if w := rig.do(writer, "GET", "/api/v1/alertengine/rules?limit=100000", ""); w.Code != http.StatusBadRequest {
		t.Errorf("a page past the cap: %d %s", w.Code, w.Body.String())
	}
}

var engineEventWriter = []string{"resource.pod.read", "resource.objects.read", "resource.alertrule.write"}

const engineEventRule = `"name":"r","kind":"event","event_match":{"reasons":["BackOff"],"message_regex":"restarting"},"threshold":3,"window_s":900,"group_by":["namespace"]`

// An event rule is saved only by who may list every namespace's events; no store is asked.
func TestAlertEngineSavesAnEventRuleForWhoReadsTheEvents(t *testing.T) {
	rig := newEngineRig()
	// without the permission GET /events asks, the cluster is not asked
	without := auth.TokenPayload{UserID: "u", Perms: auth.PermissionMatrix{"a": engineWriter}}
	for _, path := range []string{"", "/preview"} {
		body := `{"cluster_ids":["a"],` + engineEventRule + `}`
		if path != "" {
			body = `{"cluster_id":"a",` + engineEventRule + `}`
		}
		if w := rig.do(without, "POST", "/api/v1/alertengine/rules"+path, body); w.Code != http.StatusForbidden || len(rig.clusters.asked) != 0 {
			t.Fatalf("%s: %d %s, asked %v", path, w.Code, w.Body.String(), rig.clusters.asked)
		}
	}
	rig = newEngineRig()
	writer := auth.TokenPayload{UserID: "u", Perms: auth.PermissionMatrix{"a": engineEventWriter}}
	rig.clusters.eventsErr = apierrors.NewForbidden(schema.GroupResource{Resource: "events"}, "", errors.New("no"))
	w := rig.do(writer, "POST", "/api/v1/alertengine/rules", `{"cluster_ids":["a"],`+engineEventRule+`}`)
	if w.Code != http.StatusForbidden || !strings.Contains(w.Body.String(), `"code":"events_forbidden"`) || len(rig.store.writes) != 0 {
		t.Fatalf("%d %s, writes %v", w.Code, w.Body.String(), rig.store.writes)
	}
	if n := len(rig.rows.rows); n != 1 || rig.rows.rows[0].Result != audit.ResultFailure {
		t.Fatalf("rows %+v", rig.rows.rows)
	}
	rig.clusters.eventsErr = nil
	if w := rig.do(writer, "POST", "/api/v1/alertengine/rules", `{"cluster_ids":["a"],`+engineEventRule+`}`); w.Code != http.StatusOK {
		t.Fatalf("%d %s", w.Code, w.Body.String())
	}
	if got := rig.clusters.asked; !slices.Equal(got, []string{"events a", "events a"}) {
		t.Errorf("asked %v", got)
	}
	after := string(rig.rows.rows[1].After)
	for _, want := range []string{`"kind":"event"`, `"message_regex":"restarting"`, `"reasons":["BackOff"]`, `"threshold":3`} {
		if !strings.Contains(after, want) {
			t.Errorf("the row does not say %s: %s", want, after)
		}
	}
}

// Preview runs the rule over the events the caller reads now.
func TestAlertEnginePreviewsAnEventRule(t *testing.T) {
	rig := newEngineRig()
	writer := auth.TokenPayload{UserID: "u", Perms: auth.PermissionMatrix{"a": engineEventWriter}}
	event := func(ns, reason, message string) corev1.Event {
		return corev1.Event{Type: corev1.EventTypeWarning, Reason: reason, Message: message,
			InvolvedObject: corev1.ObjectReference{Kind: "Pod", Namespace: ns, Name: "p"}}
	}
	series := event("pay", "BackOff", "Back-off restarting")
	series.Series = &corev1.EventSeries{Count: 4}
	rig.clusters.events = []corev1.Event{event("shop", "BackOff", "Back-off restarting"), series, event("shop", "Failed", "restarting")}
	rig.clusters.eventsTotal = 9000
	w := rig.do(writer, "POST", "/api/v1/alertengine/rules/preview", `{"cluster_id":"a",`+engineEventRule+`}`)
	var got struct {
		Series   int      `json:"series"`
		Events   int      `json:"events"`
		Warnings []string `json:"warnings"`
	}
	if err := json.Unmarshal(w.Body.Bytes(), &got); err != nil || w.Code != http.StatusOK {
		t.Fatalf("%d %s %v", w.Code, w.Body.String(), err)
	}
	if got.Series != 2 || got.Events != 2 || !slices.Contains(got.Warnings, "series_events") || !slices.Contains(got.Warnings, "events_incomplete") {
		t.Errorf("%+v", got)
	}
}

// The preview of a metric rule says when its expression gives nothing now; a save does not.
func TestAlertEnginePreviewSaysAMetricRuleReadsNoSeries(t *testing.T) {
	rig := newEngineRig()
	writer := auth.TokenPayload{UserID: "u", Perms: auth.PermissionMatrix{"a": engineWriter}}
	rig.clusters.empty = true
	w := rig.do(writer, "POST", "/api/v1/alertengine/rules/preview", `{"cluster_id":"a","name":"r","expr":"up == 0"}`)
	if w.Code != http.StatusOK || !strings.Contains(w.Body.String(), `"no_series"`) {
		t.Fatalf("%d %s", w.Code, w.Body.String())
	}
	if w := rig.do(writer, "POST", "/api/v1/alertengine/rules", `{"cluster_ids":["a"],"name":"r","expr":"up == 0"}`); strings.Contains(w.Body.String(), "no_series") {
		t.Fatalf("a save: %s", w.Body.String())
	}
}

// Turning a rule on makes the caller its owner and checks it again; turning it off asks no cluster.
func TestAlertEngineEnableAndDisable(t *testing.T) {
	rig := newEngineRig()
	writer := auth.TokenPayload{UserID: "u", Perms: auth.PermissionMatrix{"a": engineWriter}}
	if w := rig.do(writer, "PUT", "/api/v1/alertengine/rules/ra/enabled", `{"enabled":true,"version":1}`); w.Code != http.StatusOK {
		t.Fatalf("on: %d %s", w.Code, w.Body.String())
	}
	if w := rig.do(writer, "PUT", "/api/v1/alertengine/rules/ra/enabled", `{"enabled":false,"version":1}`); w.Code != http.StatusOK {
		t.Fatalf("off: %d %s", w.Code, w.Body.String())
	}
	if fmt.Sprint(rig.store.writes) != "[update ra owner=u enabled=true update ra owner=owner enabled=false]" || fmt.Sprint(rig.clusters.asked) != "[a]" {
		t.Errorf("writes %v, clusters asked %v", rig.store.writes, rig.clusters.asked)
	}
}

func TestAlertEngineSilence(t *testing.T) {
	rig := newEngineRig()
	writer := auth.TokenPayload{UserID: "u", Perms: auth.PermissionMatrix{"a": engineWriter}}
	if w := rig.do(writer, "POST", "/api/v1/alertengine/silences", engineSilenceBody); w.Code != http.StatusCreated {
		t.Fatalf("%d %s", w.Code, w.Body.String())
	}
	if w := rig.do(writer, "DELETE", "/api/v1/alertengine/silences/sa", ""); w.Code != http.StatusNoContent {
		t.Fatalf("%d %s", w.Code, w.Body.String())
	}
	long := strings.Replace(engineSilenceBody, `"duration_minutes":60`, `"duration_minutes":10081`, 1)
	if w := rig.do(writer, "POST", "/api/v1/alertengine/silences", long); w.Code != http.StatusBadRequest {
		t.Errorf("past the longest silence: %d %s", w.Code, w.Body.String())
	}
	if fmt.Sprint(rig.store.writes) != "[silence a expire sa]" {
		t.Errorf("writes %v", rig.store.writes)
	}
	for _, row := range rig.rows.rows {
		if !strings.Contains(string(row.After), `"engine":true`) || strings.Contains(string(row.After), "deploy") {
			t.Errorf("%s: %s", row.Action, row.After)
		}
	}
}

type lockedOwners struct{ asked []string }

func (l *lockedOwners) Locked(_ context.Context, ids []string) map[string]bool {
	l.asked = append(l.asked, ids...)
	return map[string]bool{"owner": true}
}

// A row carries its firing and pending series, counted once for the page; the owner's lock goes to who may write only.
func TestAlertEngineRuleRowsCarryCountsAndTheLock(t *testing.T) {
	rig := newEngineRig()
	for id, r := range rig.store.rules {
		r.Enabled = true
		rig.store.rules[id] = r
	}
	rig.store.counts = map[string]alertrules.SeriesCount{"ra": {Firing: 2, Pending: 1}}
	locks := &lockedOwners{}
	rig.handler.SetAlertOwnerLocks(locks)
	p := auth.TokenPayload{UserID: "u", Perms: auth.PermissionMatrix{"a": engineWriter, "b": {"resource.pod.read"}}}
	w := rig.do(p, "GET", "/api/v1/alertengine/rules", "")
	var body struct {
		Items []map[string]any `json:"items"`
	}
	if err := json.Unmarshal(w.Body.Bytes(), &body); err != nil || len(body.Items) != 2 {
		t.Fatalf("%d %s", w.Code, w.Body.String())
	}
	for _, item := range body.Items {
		want := [3]any{0.0, 0.0, nil}
		if item["id"] == "ra" {
			want = [3]any{2.0, 1.0, true}
		}
		if got := [3]any{item["firing"], item["pending"], item["owner_locked"]}; got != want {
			t.Errorf("%v: %v, want %v", item["id"], got, want)
		}
	}
	if rig.store.counted != 1 || len(locks.asked) != 1 {
		t.Errorf("counted %d times, owners asked %v", rig.store.counted, locks.asked)
	}
}
