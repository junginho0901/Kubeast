package alertengine

import (
	"context"
	"errors"
	"net/http"
	"slices"
	"strconv"
	"strings"
	"testing"
	"time"

	"golang.org/x/time/rate"
	apierrors "k8s.io/apimachinery/pkg/api/errors"
	"k8s.io/apimachinery/pkg/runtime/schema"

	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/alertrules"
	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/k8s"
	"github.com/junginho0901/kubeast/services/pkg/cluster"
)

func firing(s State, pod string) bool {
	return slices.ContainsFunc(s.Instances, func(in Instance) bool { return in.Labels["pod"] == pod && in.Phase == PhaseFiring })
}

// turn starts what is due at the clock's time and waits for it.
func (w *world) turn(s *session) {
	s.tick(s.now())
	s.wg.Wait()
}

// A list of clusters that could not be read stops no rule, renames none and names none it never read.
func TestPostgresEngineClustersUnread(t *testing.T) {
	pool, w := testDB(t), newWorld(t)
	rule := addRule(t, pool, "r", func(r *alertrules.Rule) {
		r.Labels = map[string]string{"where": "{{ $externalLabels.cluster }}"}
	})
	s := started(t, w.engine(pool))
	w.round(s)
	before, was := load(t, pool, rule.ID), history(t, pool)

	w.set(func() { w.listErr, w.clusters = errors.New("no database"), nil })
	w.round(s)
	got := load(t, pool, rule.ID)
	if w.queries() != 2 || got.Instances[0].Fingerprint != before.Instances[0].Fingerprint || got.Instances[0].Labels["where"] != "Prod" ||
		!firing(got, "p0") || !slices.Equal(history(t, pool), was) {
		t.Fatalf("%d queries, %+v", w.queries(), got.Instances)
	}

	// one that has read no list evaluates nothing of the cluster
	next := started(t, w.engine(pool))
	w.round(next)
	now, _ := alertrules.NewStore(pool).Get(context.Background(), rule.ID)
	if w.queries() != 2 || !now.Enabled || !firing(load(t, pool, rule.ID), "p0") || !slices.Equal(history(t, pool), was) {
		t.Fatalf("%d queries, enabled %v", w.queries(), now.Enabled)
	}
	w.set(func() { w.listErr, w.clusters = nil, map[cluster.ID]int64{"c": 1} })
	w.round(next)
	if w.queries() != 3 {
		t.Fatalf("%d queries once the list is read", w.queries())
	}
}

// With error_state ok, an owner that was not checked and a store that is gone leave what fires.
func TestPostgresEngineUnaskedStoreResolvesNothing(t *testing.T) {
	for name, fail := range map[string]func(*world){
		"owner check unavailable after a takeover": func(w *world) { w.status = http.StatusServiceUnavailable },
		"store gone": func(w *world) { w.storeErr = k8s.ErrEngineNoStore },
	} {
		t.Run(name, func(t *testing.T) {
			pool, w := testDB(t), newWorld(t)
			rule := addRule(t, pool, "r", func(r *alertrules.Rule) { r.ErrorState = alertrules.ErrorOK })
			w.round(started(t, w.engine(pool)))
			s := started(t, w.engine(pool))
			w.set(func() { fail(w) })
			for range FailuresToError + 1 {
				w.round(s)
			}
			got := load(t, pool, rule.ID)
			if got.Health.Health != HealthError || got.Health.LastError == "" || !firing(got, "p0") {
				t.Fatalf("%+v", got)
			}
		})
	}
}

// A rule whose turn passed while nobody evaluated it is evaluated when it is taken up, and a failed rule with long
// turns after a minute, asking about now; behind an open breaker that minute asks only the check query.
func TestPostgresEngineLongTurns(t *testing.T) {
	pool, w := testDB(t), newWorld(t)
	rule := addRule(t, pool, "r", func(r *alertrules.Rule) { r.IntervalS = 3600 })
	first := started(t, w.engine(pool))
	w.turn(first)
	if w.queries() != 1 {
		t.Fatalf("a rule never evaluated: %d queries", w.queries())
	}
	w.advance(time.Second)
	again := started(t, w.engine(pool))
	passed := !load(t, pool, rule.ID).Health.LastEvalAt.Before(lastSlot(rule, w.clock()))
	w.turn(again)
	if passed && w.queries() != 1 {
		t.Fatalf("no turn has passed: %d queries", w.queries())
	}

	w.advance(2 * time.Hour)
	s := started(t, w.engine(pool))
	asked := w.queries()
	w.set(func() { w.queryErr, w.checkErr = k8s.ErrPrometheusUpstream, k8s.ErrPrometheusUpstream })
	w.turn(s)
	if w.queries() != asked+1 {
		t.Fatalf("a passed turn: %d queries", w.queries()-asked)
	}
	for i := 2; i <= breakerFails; i++ {
		w.advance(retryAfter - time.Second)
		w.turn(s)
		if w.queries() != asked+i-1 {
			t.Fatalf("retried before its time, failure %d", i)
		}
		now := w.advance(time.Second)
		w.turn(s)
		want := asked + i
		if i == breakerFails {
			want++ // the check that opens the breaker
		}
		if w.queries() != want {
			t.Fatalf("failure %d: %d queries", i, w.queries()-asked)
		}
		if at := w.times[asked+i-1]; !at.Equal(now.Truncate(time.Second).Add(-lateDelay)) {
			t.Fatalf("failure %d asked about %v at %v", i, at, now)
		}
	}
	got := load(t, pool, rule.ID)
	if got.Health.Health != HealthError || !s.breakers.Open("vm:8428|") {
		t.Fatalf("%+v", got.Health)
	}
	asked = w.queries()
	for range 3 {
		w.advance(retryAfter)
		w.turn(s)
	}
	if got := w.asked[asked:]; !slices.Equal(got, []string{checkQuery, checkQuery, checkQuery}) {
		t.Fatalf("behind an open breaker: %v", got)
	}
}

// The evaluator counts by the database's clock, and follows it when the pod's is set.
func TestPostgresEngineUsesTheDatabasesClock(t *testing.T) {
	pool, w := testDB(t), newWorld(t)
	e := w.engine(pool)
	e.wall = func() time.Time { return time.Now().Add(-10 * time.Minute) }
	s := started(t, e)
	if d := s.now().Sub(w.clock()); d != 10*time.Minute {
		t.Fatalf("offset %v", d)
	}
	e.wall = func() time.Time { return time.Now().Add(time.Hour) }
	s.pass(context.Background())
	if d := s.now().Sub(w.clock()); d != -time.Hour {
		t.Fatalf("offset after the clock was set %v", d)
	}
}

// The time nobody evaluated is taken out of a pending alert's for once, however often the lead changes before a pass.
func TestPostgresEngineResumesOnce(t *testing.T) {
	pool, w := testDB(t), newWorld(t)
	rule := addRule(t, pool, "r", func(r *alertrules.Rule) { r.ForS = 1800 })
	first := started(t, w.engine(pool))
	w.round(first)
	first.pass(context.Background())
	before := load(t, pool, rule.ID).Instances[0]
	w.advance(10 * time.Minute)
	gap := 10 * time.Minute
	for range 3 {
		s := w.engine(pool).newSession()
		t.Cleanup(func() { s.stop(); s.abandon() })
		// the lock is taken and the alerts are moved; nothing else runs
		if err := s.begin(context.Background()); err != nil {
			t.Fatal(err)
		}
	}
	got := load(t, pool, rule.ID).Instances[0]
	if got.Phase != PhasePending || !got.ActiveAt.Equal(before.ActiveAt.Add(gap)) {
		t.Fatalf("active_at moved by %v, want %v", got.ActiveAt.Sub(before.ActiveAt), gap)
	}
}

// A store that does not say what it is, is read as a late one and asked again after a minute; the question has a limit.
func TestPostgresEngineStoreDelay(t *testing.T) {
	pool, w := testDB(t), newWorld(t)
	rule := addRule(t, pool, "r")
	w.set(func() { w.proxied = true })
	s := started(t, w.engine(pool))
	back := func() time.Duration {
		w.round(s)
		return lastSlot(rule, w.clock()).Sub(w.times[len(w.times)-1])
	}
	if d := back(); d != lateDelay || w.delays != 1 {
		t.Fatalf("unknown: %v after %d asks", d, w.delays)
	}
	if w.allowed > queryMost {
		t.Fatalf("a read was given %v", w.allowed)
	}
	w.set(func() { w.known = true })
	if d := back(); d != 0 || w.delays != 2 {
		t.Fatalf("a minute later: %v after %d asks", d, w.delays)
	}
	if d := back(); d != 0 || w.delays != 2 {
		t.Fatalf("known: %v after %d asks", d, w.delays)
	}
}

// Resolved alerts that are still kept take no room under the caps, and the install's cap holds over the rules.
func TestPostgresEngineCapsCountTheActive(t *testing.T) {
	pool, w := testDB(t), newWorld(t)
	rule := addRule(t, pool, "r")
	w.set(func() { w.series = 3 })
	e := w.engine(pool)
	e.cfg.MaxPerCluster = 5
	s := started(t, e)
	for i := range 4 {
		w.set(func() { w.first = 10 * i })
		w.round(s)
		if got := load(t, pool, rule.ID); got.Health.Health != HealthOK || !firing(got, "p"+strconv.Itoa(10*i)) {
			t.Fatalf("turn %d: %+v", i, got.Health)
		}
	}
	other := addRule(t, pool, "other")
	e.cfg.MaxPerCluster, e.cfg.MaxInstances = 100, 5
	w.round(s)
	a, b := load(t, pool, rule.ID), load(t, pool, other.ID)
	if active(a.Instances)+active(b.Instances) > 5 || a.Health.Health == HealthOK && b.Health.Health == HealthOK {
		t.Fatalf("%d and %d held under a cap of 5: %q, %q", active(a.Instances), active(b.Instances), a.Health.Health, b.Health.Health)
	}

	// a new evaluator knows which cluster each held alert is of
	next := started(t, w.engine(pool))
	if next.counts[rule.ID] != active(a.Instances) || next.of[rule.ID] != "c" {
		t.Fatalf("counts %v of %v", next.counts, next.of)
	}
}

// The value a shared store labels this cluster with is not a label of the alert.
func TestPostgresEngineStoreClusterValue(t *testing.T) {
	pool, w := testDB(t), newWorld(t)
	rule := addRule(t, pool, "r")
	w.set(func() { w.value = "prod-eu" })
	w.round(started(t, w.engine(pool)))
	got := load(t, pool, rule.ID)
	if l := got.Instances[0].Labels; l["cluster"] != "Prod" || l["exported_cluster"] != "" {
		t.Fatalf("labels %v", l)
	}
}

// The evaluations go through the store's limit and the query rate, and every query has a time limit.
func TestPostgresEngineHoldsTheStoreLimits(t *testing.T) {
	pool, w := testDB(t), newWorld(t)
	for _, id := range []string{"a", "b", "c", "d", "e"} {
		addRule(t, pool, id)
	}
	release := make(chan struct{})
	w.set(func() { w.during = func() { <-release } })
	s := started(t, w.engine(pool))
	s.tick(s.now())
	time.Sleep(500 * time.Millisecond)
	if n := w.queries(); n != 2 {
		t.Errorf("%d queries at once on one store", n)
	}
	close(release)
	s.wg.Wait()
	if w.queries() != 5 || w.allowed > queryMost {
		t.Fatalf("%d queries, given %v", w.queries(), w.allowed)
	}
	if len(s.e.events) == 0 {
		t.Error("nothing was handed on")
	}

	s.rate = rate.NewLimiter(rate.Every(100*time.Millisecond), 1)
	w.set(func() { w.during = nil })
	start := time.Now()
	w.round(s)
	if d := time.Since(start); d < 350*time.Millisecond {
		t.Errorf("5 queries at 10 a second took %v", d)
	}
}

// A rule edited or taken over since it was read is not suspended for what its owner lacks.
func TestPostgresEngineSuspendsOnlyTheRuleItRead(t *testing.T) {
	for name, edit := range map[string]string{
		"edited":     `UPDATE alert_rules SET version = version + 1`,
		"taken over": `UPDATE alert_rules SET owner_user_id = 'v'`,
	} {
		t.Run(name, func(t *testing.T) {
			pool, w := testDB(t), newWorld(t)
			rule := addRule(t, pool, "r")
			s := started(t, w.engine(pool))
			w.round(s)
			if _, err := pool.Exec(context.Background(), edit); err != nil {
				t.Fatal(err)
			}
			w.set(func() { w.owners["u"] = owner("c") })
			s.tick(w.advance(time.Minute))
			s.wg.Wait()
			now, err := alertrules.NewStore(pool).Get(context.Background(), rule.ID)
			if err != nil {
				t.Fatal(err)
			}
			if !now.Enabled || len(w.records) != 0 || !firing(load(t, pool, rule.ID), "p0") {
				t.Fatalf("enabled %v, records %v", now.Enabled, w.records)
			}
		})
	}
}

// An owner's answer is asked again after ten seconds.
func TestOwnerAnswerIsKeptTenSeconds(t *testing.T) {
	w := newWorld(t)
	c := newOwnerChecks(w.auth.URL, "token", w.clock)
	for _, step := range []struct {
		after time.Duration
		calls int
	}{{0, 1}, {9 * time.Second, 1}, {2 * time.Second, 2}} {
		w.advance(step.after)
		if _, err := c.Owner(context.Background(), "u"); err != nil || w.calls != step.calls {
			t.Fatalf("after %v: %d calls, %v", step.after, w.calls, err)
		}
	}
}

// A late mark that waited while the evaluation was written says nothing, a template that fails is said in the rule's
// health, and a panic frees the rule.
func TestPostgresEngineLateMarkTemplateAndPanic(t *testing.T) {
	pool, w := testDB(t), newWorld(t)
	rule := addRule(t, pool, "r", func(r *alertrules.Rule) { r.Annotations = map[string]string{"summary": "{{ $value "} })
	s := started(t, w.engine(pool))
	w.round(s)
	got := load(t, pool, rule.ID)
	if got.Health.Health != HealthOK || !strings.HasPrefix(got.Health.LastError, "the template of summary was not expanded") {
		t.Fatalf("%+v", got.Health)
	}

	r := s.rules[rule.ID]
	r.busy, r.late, r.written = true, true, true
	s.wg.Add(1)
	s.markLate(r, r.rule, r.clusterName)
	if got := load(t, pool, rule.ID); got.Health.Health != HealthOK || len(got.Instances) != 1 {
		t.Fatalf("marked late after it was written: %+v", got)
	}
	r.busy, r.late = false, false

	w.set(func() { w.during = func() { panic("boom") } })
	w.round(s)
	if r.busy {
		t.Fatal("the rule is still busy")
	}
}

func TestEngineTellsTheTwoForbiddensApart(t *testing.T) {
	services := schema.GroupResource{Resource: "services"}
	proxy := failureOf(apierrors.NewForbidden(services, "p", errors.New("User cannot get resource")))
	impersonation := failureOf(apierrors.NewForbidden(services, "p", errors.New("User cannot impersonate resource")))
	if proxy.Class != FailureProxyForbidden || impersonation.Class != FailureProxyForbidden ||
		!strings.Contains(proxy.Message, "viewerProxyServices") || strings.Contains(impersonation.Message, "viewerProxyServices") {
		t.Fatalf("%q, %q", proxy.Message, impersonation.Message)
	}
}
