package alertengine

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

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
	corev1 "k8s.io/api/core/v1"

	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/alertrules"
	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/k8s"
	"github.com/junginho0901/kubeast/services/pkg/audit"
	"github.com/junginho0901/kubeast/services/pkg/cluster"
	"github.com/junginho0901/kubeast/services/pkg/internalauth"
	"github.com/junginho0901/kubeast/services/pkg/turnlock"
)

// world is the store, the registry, auth-service and the audit log an engine under test talks to, and its clock.
type world struct {
	mu       sync.Mutex
	now      time.Time
	asked    []string // the queries the store was asked
	series   int
	queryErr error
	checkErr error // for the check query
	storeErr error
	during   func() // runs inside a rule's query
	clusters map[cluster.ID]int64
	owners   map[string]*Owner
	status   int // of auth-service; 0 is 200
	calls    int // of auth-service
	records  []audit.Record
	auth     *httptest.Server
	listErr  error
	answer   string        // of auth-service in place of the owners, "cut" for one that stops part way
	first    int           // the number of the first series' pod
	times    []time.Time   // of the queries
	allowed  time.Duration // the shortest time a read was given
	proxied  bool          // the store is read through the cluster
	late     bool          // of EngineStoreDelayed
	known    bool
	delays   int    // calls of EngineStoreDelayed
	value    string // this cluster's value on a shared store, which its series carry
	pad      string // a label every series carries, to make it large

	storePanics bool // of EngineStore

	events    []corev1.Event
	eventsCut bool // the cluster holds more events than the cap
}

func newWorld(t *testing.T) *world {
	w := &world{now: time.Date(2026, 1, 1, 0, 0, 0, 0, time.UTC), series: 1,
		clusters: map[cluster.ID]int64{"c": 1}, owners: map[string]*Owner{"u": owner("c", "resource.alertrule.write", "resource.pod.read")}}
	w.auth = httptest.NewServer(http.HandlerFunc(func(rw http.ResponseWriter, r *http.Request) {
		w.mu.Lock()
		defer w.mu.Unlock()
		w.calls++
		if r.Method != http.MethodPost || r.URL.Path != ownerGrantsPath || r.Header.Get(internalauth.Header) != "token" {
			rw.WriteHeader(http.StatusUnauthorized)
			return
		}
		if w.status != 0 {
			rw.WriteHeader(w.status)
			return
		}
		switch w.answer {
		case "":
		case "cut":
			rw.Header().Set("Content-Length", "100")
			_, _ = rw.Write([]byte(`{"u":`))
			return
		default:
			_, _ = rw.Write([]byte(w.answer))
			return
		}
		var req struct {
			IDs []string `json:"user_ids"`
		}
		_ = json.NewDecoder(r.Body).Decode(&req)
		out := map[string]*Owner{}
		for _, id := range req.IDs {
			if o, ok := w.owners[id]; ok {
				out[id] = o
			}
		}
		_ = json.NewEncoder(rw).Encode(out)
	}))
	t.Cleanup(w.auth.Close)
	return w
}

func owner(clusterID string, perms ...string) *Owner {
	o := &Owner{Exists: true}
	o.Grants.Perms = map[string][]string{clusterID: perms}
	return o
}

func (w *world) clock() time.Time {
	w.mu.Lock()
	defer w.mu.Unlock()
	return w.now
}

func (w *world) advance(d time.Duration) time.Time {
	w.mu.Lock()
	defer w.mu.Unlock()
	w.now = w.now.Add(d)
	return w.now
}

func (w *world) set(f func()) {
	w.mu.Lock()
	defer w.mu.Unlock()
	f()
}

func (w *world) queries() int {
	w.mu.Lock()
	defer w.mu.Unlock()
	return len(w.asked)
}

func (w *world) EngineStore(context.Context, string) (k8s.EngineStore, error) {
	w.mu.Lock()
	defer w.mu.Unlock()
	if w.storePanics {
		panic("no store")
	}
	return k8s.EngineStore{LimitKey: "vm:8428", BreakerKey: "vm:8428|", Label: "vm:8428", External: !w.proxied, ClusterValue: w.value}, w.storeErr
}

func (w *world) EngineWarningEvents(_ context.Context, _ int, keep func(*corev1.Event)) (bool, error) {
	w.mu.Lock()
	defer w.mu.Unlock()
	for i := range w.events {
		keep(&w.events[i])
	}
	return !w.eventsCut, nil
}

func (w *world) EngineStoreDelayed(ctx context.Context, _ string) (bool, bool) {
	w.mu.Lock()
	defer w.mu.Unlock()
	w.delays++
	w.given(ctx)
	return w.late, w.known
}

// given keeps the shortest time a read was given; an hour when it was given none. The caller holds mu.
func (w *world) given(ctx context.Context) {
	d := time.Hour
	if end, ok := ctx.Deadline(); ok {
		d = time.Until(end)
	}
	if w.allowed == 0 || d < w.allowed {
		w.allowed = d
	}
}

func (w *world) EngineQuery(ctx context.Context, o k8s.EngineOwner, _ string, expr string, ts time.Time, _ int) ([]k8s.PrometheusInstantSeries, error) {
	w.mu.Lock()
	w.asked = append(w.asked, expr)
	w.times = append(w.times, ts)
	w.given(ctx)
	during, n, err, first, value, pad := w.during, w.series, w.queryErr, w.first, w.value, w.pad
	if expr == checkQuery {
		during, err = nil, w.checkErr
	}
	w.mu.Unlock()
	if !o.Granted {
		return nil, k8s.ErrEngineOwner
	}
	if during != nil {
		during()
	}
	if err != nil {
		return nil, err
	}
	out := make([]k8s.PrometheusInstantSeries, n)
	for i := range out {
		out[i] = k8s.PrometheusInstantSeries{Metric: map[string]interface{}{"pod": fmt.Sprintf("p%d", first+i)}, Value: 1}
		if value != "" {
			out[i].Metric["cluster"] = value
		}
		if pad != "" {
			out[i].Metric["pad"] = pad
		}
	}
	return out, nil
}

func (w *world) List(context.Context) ([]cluster.Info, error) {
	w.mu.Lock()
	defer w.mu.Unlock()
	var out []cluster.Info
	for id := range w.clusters {
		out = append(out, cluster.Info{ID: id, DisplayName: "Prod"})
	}
	return out, w.listErr
}

func (w *world) Write(_ context.Context, rec audit.Record) (int64, error) {
	w.mu.Lock()
	defer w.mu.Unlock()
	w.records = append(w.records, rec)
	return 1, nil
}

type noLock struct{}

func (noLock) Held(context.Context) bool { return true }
func (noLock) Close()                    {}

func (w *world) engine(pool *pgxpool.Pool) *Engine {
	e := New(Config{AuthURL: w.auth.URL, InternalToken: "token", QueriesPerSecond: 1e6}, pool, w, w, w, noLock{})
	e.now, e.owners.now = w.clock, w.clock
	return e
}

// started is a session that has taken the lock; the test turns its clock itself.
func started(t *testing.T, e *Engine) *session {
	t.Helper()
	s := e.newSession()
	t.Cleanup(func() { s.stop(); s.abandon() })
	if err := s.begin(context.Background()); err != nil {
		t.Fatal(err)
	}
	return s
}

// round is one turn of every rule, each evaluated to its end.
func (w *world) round(s *session) {
	s.reload(context.Background())
	s.tick(w.advance(time.Minute))
	s.wg.Wait()
}

func addRule(t *testing.T, pool *pgxpool.Pool, id string, edit ...func(*alertrules.Rule)) alertrules.Rule {
	t.Helper()
	r := alertrules.Rule{ID: id, ClusterID: "c", Name: id, Expr: "up == 0", Enabled: true, OwnerUserID: "u", CreatedBy: "u"}
	for _, f := range edit {
		f(&r)
	}
	r.ApplyDefaults()
	r, err := alertrules.NewStore(pool).Create(context.Background(), r)
	if err != nil {
		t.Fatal(err)
	}
	return r
}

func history(t *testing.T, pool *pgxpool.Pool) []string {
	t.Helper()
	rows, err := pool.Query(context.Background(), `SELECT rule_id || ':' || from_state || '>' || to_state || ':' || reason FROM alert_state_history ORDER BY id`)
	if err != nil {
		t.Fatal(err)
	}
	out, err := pgx.CollectRows(rows, pgx.RowTo[string])
	if err != nil {
		t.Fatal(err)
	}
	return out
}

func phases(s State) (out []Phase) {
	for _, in := range s.Instances {
		out = append(out, in.Phase)
	}
	return out
}

func TestPostgresEngineEvaluates(t *testing.T) {
	pool, w := testDB(t), newWorld(t)
	rule := addRule(t, pool, "r", func(r *alertrules.Rule) {
		r.Labels = map[string]string{"team": "{{ $labels.pod }}"}
		r.Annotations = map[string]string{"summary": "{{ $labels.pod }} is {{ $value }} in {{ $externalLabels.cluster }}"}
	})
	s := started(t, w.engine(pool))
	w.round(s)
	got := load(t, pool, rule.ID)
	if !slices.Equal(phases(got), []Phase{PhaseFiring}) || got.Health.Health != HealthOK || w.queries() != 1 {
		t.Fatalf("state %+v after %d queries", got, w.queries())
	}
	in := got.Instances[0]
	if in.Labels["team"] != "p0" || in.Labels["cluster"] != "Prod" || in.Annotations["summary"] != "p0 is 1 in Prod" {
		t.Fatalf("labels %v, annotations %v", in.Labels, in.Annotations)
	}
	w.round(s)
	if h := history(t, pool); !slices.Equal(h, []string{"r:pending>firing:"}) && !slices.Equal(h, []string{"r:normal>firing:"}) {
		t.Fatalf("history %v", h)
	}
}

// An event rule fires from the events read, carries the newest message to a line, stays while the cap is passed and
// resolves when the event is gone.
func TestPostgresEngineEventRule(t *testing.T) {
	pool, w := testDB(t), newWorld(t)
	w.owners["u"] = owner("c", "resource.alertrule.write", "resource.pod.read", "resource.objects.read")
	rule := addRule(t, pool, "r", func(r *alertrules.Rule) {
		r.Kind, r.Expr, r.WindowS, r.Threshold = alertrules.KindEvent, "", 600, 1
	})
	s := started(t, w.engine(pool))
	event := warning("a", "shop", "BackOff", w.clock(), w.clock().Add(time.Minute), 1)
	w.set(func() { w.events = []corev1.Event{event} })
	w.round(s)
	got := load(t, pool, rule.ID)
	if !slices.Equal(phases(got), []Phase{PhaseFiring}) || got.Instances[0].Annotations[alertrules.AnnotationEventMessage] != event.Message {
		t.Fatalf("state %+v", got)
	}
	if len(s.limit.stores) != 0 || s.eventLimit.stores["c"] == nil {
		t.Fatal("an event rule's read takes a place of its own, none of the metric queries'")
	}
	state, err := s.e.db.notifyState(context.Background(), w.clock())
	if err != nil || len(state.Alerts) != 1 {
		t.Fatal(state.Alerts, err)
	}
	if line := toldOf(statusFiring, state.Alerts[0]).line(); !strings.Contains(line, `(cluster wrote: "`+event.Message+`")`) {
		t.Fatal(line)
	}

	w.set(func() { w.eventsCut = true })
	w.round(s)
	got = load(t, pool, rule.ID)
	if got.Health.Health != HealthError || !slices.ContainsFunc(got.Instances, func(in Instance) bool {
		return in.Phase == PhaseFiring && in.Labels["reason"] == "BackOff"
	}) {
		t.Fatalf("past the cap %+v", got)
	}

	w.set(func() { w.eventsCut, w.events = false, nil })
	w.round(s)
	got = load(t, pool, rule.ID)
	if slices.ContainsFunc(got.Instances, func(in Instance) bool { return in.Phase == PhaseFiring }) {
		t.Fatalf("gone %+v", got)
	}
}

// A second evaluator takes over: what the first wrote is read, and the first writes nothing more.
func TestPostgresEngineHandover(t *testing.T) {
	pool, w := testDB(t), newWorld(t)
	rule := addRule(t, pool, "r")
	first := started(t, w.engine(pool))
	w.round(first)
	before := load(t, pool, rule.ID)

	second := started(t, w.engine(pool))
	// the first still thinks it holds the lock and finds nothing: its resolve must not be written
	w.set(func() { w.series = 0 })
	w.round(first)
	if got := load(t, pool, rule.ID); !slices.Equal(phases(got), []Phase{PhaseFiring}) || !got.Health.LastEvalAt.Equal(before.Health.LastEvalAt) {
		t.Fatalf("the evaluator that was taken over from wrote %+v", got)
	}
	if first.ctx.Err() == nil {
		t.Fatal("the evaluator that was taken over from goes on")
	}
	// nor its status, by which the next one counts the time nobody evaluated
	if _, err := first.e.db.Pass(context.Background(), first.epoch, w.clock(), 0, 0); err != ErrFenced {
		t.Fatalf("a status written by the old epoch: %v", err)
	}
	w.set(func() { w.series = 1 })
	w.round(second)
	got := load(t, pool, rule.ID)
	if !slices.Equal(phases(got), []Phase{PhaseFiring}) || !got.Instances[0].FiredAt.Equal(before.Instances[0].FiredAt) || len(history(t, pool)) != 1 {
		t.Fatalf("after the handover: %+v, history %v", got, history(t, pool))
	}
}

// A new epoch waits for the write under way, so what it then reads holds that write.
func TestPostgresTakeWaitsForAWriteUnderWay(t *testing.T) {
	pool, ctx := testDB(t), context.Background()
	rule := addRule(t, pool, "r")
	d := db{pool}
	epoch, _, _, err := d.Take(ctx, "a")
	if err != nil {
		t.Fatal(err)
	}
	inside, release, wrote := make(chan struct{}), make(chan struct{}), make(chan error, 1)
	go func() {
		wrote <- d.forRule(ctx, epoch, rule, func(pgx.Tx) error {
			close(inside)
			<-release
			return nil
		})
	}()
	<-inside
	taken := make(chan int64, 1)
	go func() {
		next, _, _, err := d.Take(ctx, "b")
		if err != nil {
			t.Error(err)
		}
		taken <- next
	}()
	select {
	case <-taken:
		t.Fatal("the epoch was raised while a write of the one before was under way")
	case <-time.After(500 * time.Millisecond):
	}
	close(release)
	if err := <-wrote; err != nil {
		t.Fatal(err)
	}
	if next := <-taken; next != epoch+1 {
		t.Fatalf("epoch %d after %d", next, epoch)
	}
	if err := d.forRule(ctx, epoch, rule, func(pgx.Tx) error { t.Error("written"); return nil }); err != ErrFenced {
		t.Fatalf("a write of the old epoch: %v", err)
	}
}

func TestPostgresEngineDropsAResultOfAChangedRule(t *testing.T) {
	pool, w := testDB(t), newWorld(t)
	rules := alertrules.NewStore(pool)
	rule := addRule(t, pool, "r")
	s := started(t, w.engine(pool))
	w.set(func() {
		w.during = func() {
			off := rule
			off.Enabled, off.DisabledReason = false, alertrules.DisabledByUser
			if _, err := rules.Update(context.Background(), off); err != nil {
				t.Error(err)
			}
		}
	})
	w.round(s)
	if got := load(t, pool, rule.ID); len(got.Instances) != 0 || got.Health.Health != HealthUnknown {
		t.Fatalf("a rule switched off while it was evaluated got %+v", got)
	}
}

// Failed and late evaluations leave a firing alert as it is; a late one is no step toward the three failures.
func TestPostgresEngineFailuresAndLateness(t *testing.T) {
	pool, w := testDB(t), newWorld(t)
	rule := addRule(t, pool, "r")
	s := started(t, w.engine(pool))
	w.round(s)

	r := s.rules[rule.ID]
	r.busy, r.written, r.due = true, false, w.clock()
	s.tick(w.advance(5 * time.Minute))
	s.wg.Wait()
	got := load(t, pool, rule.ID)
	if got.Health.Health != HealthError || got.Health.ConsecutiveErrors != 0 || w.queries() != 1 ||
		!slices.ContainsFunc(got.Instances, func(in Instance) bool { return in.Labels["pod"] == "p0" && in.Phase == PhaseFiring }) {
		t.Fatalf("late: %+v after %d queries", got, w.queries())
	}
	r.busy = false

	w.set(func() {
		w.queryErr = fmt.Errorf("%w: prometheus request failed: %v", k8s.ErrPrometheusUpstream,
			&url.Error{Op: "Get", URL: "http://10.0.0.1:8428/api/v1/query", Err: errors.New("connection refused")})
	})
	for i := 1; i <= FailuresToError; i++ {
		w.round(s)
		got = load(t, pool, rule.ID)
		if got.Health.ConsecutiveErrors != i || strings.Contains(got.Health.LastError, "10.0.0.1") {
			t.Fatalf("failure %d: %+v", i, got.Health)
		}
		if !slices.ContainsFunc(got.Instances, func(in Instance) bool { return in.Labels["pod"] == "p0" && in.Phase == PhaseFiring }) {
			t.Fatalf("failure %d resolved the alert: %+v", i, got.Instances)
		}
	}
	if got.Health.Health != HealthError {
		t.Fatalf("health %q", got.Health.Health)
	}
}

func TestPostgresEngineOwner(t *testing.T) {
	admin := &Owner{Exists: true}
	admin.Grants.Perms = map[string][]string{"*": {"*"}}
	limited := owner("c", "resource.alertrule.write", "resource.pod.read")
	limited.Grants.Namespaces = map[string][]string{"c": {"x"}}
	pending := owner("c", "resource.alertrule.write", "resource.pod.read")
	pending.Pending = true
	locked := owner("c", "resource.alertrule.write", "resource.pod.read")
	locked.DormantLocked = true

	for name, tc := range map[string]struct {
		owner *Owner
		want  string
	}{
		"deleted":             {&Owner{}, alertrules.DisabledOwnerGone},
		"pending":             {pending, alertrules.DisabledOwnerGone},
		"grant removed":       {owner("c"), alertrules.DisabledOwnerGrant},
		"another cluster":     {owner("d", "resource.alertrule.write", "resource.pod.read"), alertrules.DisabledOwnerGrant},
		"may not write rules": {owner("c", "resource.pod.read"), alertrules.DisabledOwnerGrant},
		"may not read":        {owner("c", "resource.alertrule.write"), alertrules.DisabledOwnerGrant},
		"namespaces only":     {limited, alertrules.DisabledOwnerGrant},
		"global admin":        {admin, ""},
		"locked, dormant":     {locked, ""},
	} {
		t.Run(name, func(t *testing.T) {
			pool, w := testDB(t), newWorld(t)
			rule := addRule(t, pool, "r")
			s := started(t, w.engine(pool))
			w.round(s)
			asked := w.queries()
			w.set(func() { w.owners["u"] = tc.owner })
			w.round(s)
			now, err := alertrules.NewStore(pool).Get(context.Background(), rule.ID)
			if err != nil {
				t.Fatal(err)
			}
			got := load(t, pool, rule.ID)
			if tc.want == "" {
				if !now.Enabled || w.queries() != asked+1 || len(w.records) != 0 {
					t.Fatalf("enabled %v, %d queries, records %v", now.Enabled, w.queries()-asked, w.records)
				}
				return
			}
			if now.Enabled || now.DisabledReason != tc.want || w.queries() != asked {
				t.Fatalf("enabled %v reason %q, %d queries after the check", now.Enabled, now.DisabledReason, w.queries()-asked)
			}
			if !slices.Equal(phases(got), []Phase{PhaseNormal}) {
				t.Fatalf("instances %+v", got.Instances)
			}
			if len(w.records) != 1 || w.records[0].Action != "alert.rule.suspend" || w.records[0].TargetID != rule.ID || w.records[0].Cluster != "c" {
				t.Fatalf("audit %+v", w.records)
			}
		})
	}
}

// An owner auth-service cannot answer for is neither a yes nor a no: the last answer stands five minutes while it times
// out or is unavailable, then the store is not asked, and the rule stays enabled.
func TestPostgresEngineOwnerCheckUnavailable(t *testing.T) {
	for name, tc := range map[string]struct {
		status int
		answer string
		stands bool
	}{"unavailable": {status: http.StatusServiceUnavailable, stands: true}, "refused": {status: http.StatusUnauthorized},
		"cut short": {answer: "cut", stands: true}, "not JSON": {answer: "<html>"}} {
		t.Run(name, func(t *testing.T) {
			pool, w := testDB(t), newWorld(t)
			rule := addRule(t, pool, "r")
			s := started(t, w.engine(pool))
			w.round(s)
			w.set(func() { w.status, w.answer = tc.status, tc.answer })
			asked := w.queries()
			w.round(s)
			if got := w.queries() - asked; (got == 1) != tc.stands {
				t.Fatalf("%d queries a minute into the outage", got)
			}
			w.advance(5 * time.Minute)
			asked = w.queries()
			w.round(s)
			got := load(t, pool, rule.ID)
			now, _ := alertrules.NewStore(pool).Get(context.Background(), rule.ID)
			if w.queries() != asked || got.Health.Health != HealthError || !now.Enabled ||
				!slices.ContainsFunc(got.Instances, func(in Instance) bool { return in.Labels["pod"] == "p0" && in.Phase == PhaseFiring }) ||
				!slices.ContainsFunc(got.Instances, func(in Instance) bool { return in.Labels["store"] == StoreLabelOwner }) {
				t.Fatalf("%d queries, enabled %v, %+v", w.queries()-asked, now.Enabled, got)
			}
		})
	}
	t.Run("no answer for the owner", func(t *testing.T) {
		pool, w := testDB(t), newWorld(t)
		rule := addRule(t, pool, "r")
		delete(w.owners, "u")
		s := started(t, w.engine(pool))
		w.round(s)
		now, _ := alertrules.NewStore(pool).Get(context.Background(), rule.ID)
		if w.queries() != 0 || !now.Enabled || load(t, pool, rule.ID).Health.Health != HealthError {
			t.Fatalf("%d queries, enabled %v", w.queries(), now.Enabled)
		}
	})
}

func TestPostgresEngineBreaker(t *testing.T) {
	pool, w := testDB(t), newWorld(t)
	addRule(t, pool, "r")
	s := started(t, w.engine(pool))
	// the rule's expression fails and the store answers the check query: nothing is held back
	w.set(func() { w.queryErr = fmt.Errorf("%w: status 422", k8s.ErrPrometheusUpstream) })
	for range breakerFails + 2 {
		w.round(s)
	}
	if n := w.queries(); n != breakerFails+3 || s.breakers.Open("vm:8428|") {
		t.Fatalf("%d queries, open %v", n, s.breakers.Open("vm:8428|"))
	}
	// the store answers nothing
	w.set(func() { w.checkErr = w.queryErr })
	for range breakerFails {
		w.round(s)
	}
	if !s.breakers.Open("vm:8428|") {
		t.Fatal("not open")
	}
}

func TestPostgresEngineStoppedAndGone(t *testing.T) {
	pool, w, ctx := testDB(t), newWorld(t), context.Background()
	rules := alertrules.NewStore(pool)
	deleted, gone := addRule(t, pool, "deleted"), addRule(t, pool, "gone", func(r *alertrules.Rule) { r.ClusterID = "d" })
	w.set(func() {
		w.clusters = map[cluster.ID]int64{"c": 1, "d": 1}
		w.owners["u"].Grants.Perms["d"] = w.owners["u"].Grants.Perms["c"]
	})
	s := started(t, w.engine(pool))
	w.round(s)
	if err := rules.Delete(ctx, deleted.ID, deleted.Version); err != nil {
		t.Fatal(err)
	}
	w.set(func() { w.clusters = map[cluster.ID]int64{"c": 1} })
	w.round(s)
	now, _ := rules.Get(ctx, gone.ID)
	h := history(t, pool)
	if now.Enabled || now.DisabledReason != alertrules.DisabledClusterGone ||
		!slices.Contains(h, "deleted:firing>normal:deleted") || !slices.Contains(h, "gone:firing>normal:cluster_gone") {
		t.Fatalf("enabled %v %q, history %v", now.Enabled, now.DisabledReason, h)
	}
	w.advance(resolvedKeep)
	s.pass(ctx)
	if _, err := rules.Get(ctx, deleted.ID); err != alertrules.ErrNotFound {
		t.Fatalf("a deleted rule with nothing left to resolve stays: %v", err)
	}
	var left int
	if err := pool.QueryRow(ctx, `SELECT count(*) FROM alert_instances`).Scan(&left); err != nil || left != 0 {
		t.Fatalf("%d instances left, %v", left, err)
	}
}

func TestPostgresEngineCaps(t *testing.T) {
	pool, w := testDB(t), newWorld(t)
	rule := addRule(t, pool, "r")
	w.set(func() { w.series = 6 })
	e := w.engine(pool)
	e.cfg.MaxPerCluster = 5
	s := started(t, e)
	w.round(s)
	got := load(t, pool, rule.ID)
	if got.Health.Health != HealthError || len(got.Instances) != 1 || got.Instances[0].Labels["alertname"] != alertrules.AlertRuleError {
		t.Fatalf("over the cap: %+v", got)
	}
}

// writes counts the rows the statements of a pool write.
type writes struct {
	mu   sync.Mutex
	rows map[string]int64
}

func (w *writes) add(table string, n int64) {
	w.mu.Lock()
	defer w.mu.Unlock()
	w.rows[table] += n
}

type statementKey struct{}

func (w *writes) TraceQueryStart(ctx context.Context, _ *pgx.Conn, d pgx.TraceQueryStartData) context.Context {
	return context.WithValue(ctx, statementKey{}, d.SQL)
}

func (w *writes) TraceQueryEnd(ctx context.Context, _ *pgx.Conn, d pgx.TraceQueryEndData) {
	sql, _ := ctx.Value(statementKey{}).(string)
	if d.CommandTag.Insert() || d.CommandTag.Update() || d.CommandTag.Delete() {
		for _, table := range []string{"alert_rule_health", "alert_instances", "alert_engine_status", "alert_rules"} {
			if f := strings.Fields(sql); len(f) > 2 && (f[1] == table || f[2] == table) {
				w.add(table, d.CommandTag.RowsAffected())
			}
		}
	}
}

func (w *writes) TraceCopyFromStart(ctx context.Context, _ *pgx.Conn, _ pgx.TraceCopyFromStartData) context.Context {
	return ctx
}

func (w *writes) TraceCopyFromEnd(_ context.Context, _ *pgx.Conn, d pgx.TraceCopyFromEndData) {
	w.add("alert_state_history", d.CommandTag.RowsAffected())
}

func (w *writes) take() map[string]int64 {
	w.mu.Lock()
	defer w.mu.Unlock()
	out := w.rows
	w.rows = map[string]int64{}
	return out
}

// 200 rules of 5 series each: what one turn asks and writes.
func TestPostgresEngineLoad(t *testing.T) {
	plain := testDB(t)
	cfg := plain.Config()
	count := &writes{rows: map[string]int64{}}
	cfg.ConnConfig.Tracer = count
	pool, err := pgxpool.NewWithConfig(context.Background(), cfg)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(pool.Close)
	w := newWorld(t)
	for i := range 200 {
		addRule(t, plain, fmt.Sprintf("r%03d", i))
	}
	w.set(func() { w.series = 5 })
	s := started(t, w.engine(pool))
	for turn, want := range []map[string]int64{
		{"alert_rule_health": 200, "alert_instances": 1000, "alert_state_history": 1000},
		{"alert_rule_health": 200},
		{"alert_rule_health": 200},
	} {
		s.reload(context.Background())
		count.take()
		queries, calls := w.queries(), w.calls
		s.tick(w.advance(time.Minute))
		s.wg.Wait()
		got := count.take()
		t.Logf("turn %d: %d queries, %d owner calls, rows written %v", turn+1, w.queries()-queries, w.calls-calls, got)
		if w.queries()-queries != 200 || w.calls-calls > 1 {
			t.Errorf("turn %d: %d queries, %d owner calls", turn+1, w.queries()-queries, w.calls-calls)
		}
		for _, table := range []string{"alert_rule_health", "alert_instances", "alert_state_history"} {
			if got[table] != want[table] {
				t.Errorf("turn %d: %d rows of %s written, want %d", turn+1, got[table], table, want[table])
			}
		}
	}
}

// Two processes on one lock: one evaluates, and the other takes over when it stops.
func TestPostgresEngineRunOneAtATime(t *testing.T) {
	pool, w := testDB(t), newWorld(t)
	run := func() (context.CancelFunc, chan struct{}, *Engine) {
		e := w.engine(pool)
		e.lock = newTestLock(pool)
		e.cfg.LeaderEvery, e.cfg.Status = 50*time.Millisecond, 50*time.Millisecond
		ctx, cancel := context.WithCancel(context.Background())
		done := make(chan struct{})
		go func() { e.Run(ctx); close(done) }()
		t.Cleanup(func() { cancel(); <-done })
		return cancel, done, e
	}
	epoch := func() (n int64) {
		_ = pool.QueryRow(context.Background(), `SELECT epoch FROM alert_engine_status WHERE id = 1`).Scan(&n)
		return n
	}
	wait := func(want int64) {
		t.Helper()
		for end := time.Now().Add(10 * time.Second); epoch() != want; time.Sleep(20 * time.Millisecond) {
			if time.Now().After(end) {
				t.Fatalf("epoch %d, want %d", epoch(), want)
			}
		}
	}
	stopFirst, firstDone, _ := run()
	wait(1)
	run()
	time.Sleep(500 * time.Millisecond)
	if n := epoch(); n != 1 {
		t.Fatalf("a second evaluator took over while the first holds the lock: epoch %d", n)
	}
	stopFirst()
	<-firstDone
	wait(2)
}

// An evaluator whose lock connection died stops that epoch and takes the next one.
func TestPostgresEngineTakesANewEpochAfterItsLockConnectionDied(t *testing.T) {
	pool, w := testDB(t), newWorld(t)
	ctx, cancel := context.WithCancel(context.Background())
	e := w.engine(pool)
	e.lock = newTestLock(pool)
	e.cfg.LeaderEvery, e.cfg.Status = 50*time.Millisecond, 50*time.Millisecond
	done := make(chan struct{})
	go func() { e.Run(ctx); close(done) }()
	t.Cleanup(func() { cancel(); <-done })
	wait := func(want int64) {
		t.Helper()
		var n int64
		for end := time.Now().Add(10 * time.Second); n != want; time.Sleep(20 * time.Millisecond) {
			_ = pool.QueryRow(ctx, `SELECT epoch FROM alert_engine_status WHERE id = 1`).Scan(&n)
			if time.Now().After(end) {
				t.Fatalf("epoch %d, want %d", n, want)
			}
		}
	}
	wait(1)
	tag, err := pool.Exec(ctx, `SELECT pg_terminate_backend(pid) FROM pg_locks
		WHERE locktype = 'advisory' AND objsubid = 1 AND (classid::bigint << 32 | objid::bigint) = $1`, turnlock.AlertEngine)
	if err != nil || tag.RowsAffected() != 1 {
		t.Fatalf("ended %d lock sessions: %v", tag.RowsAffected(), err)
	}
	wait(2)
}
