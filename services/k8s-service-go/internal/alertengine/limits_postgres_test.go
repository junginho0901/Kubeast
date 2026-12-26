package alertengine

import (
	"context"
	"errors"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"
	dto "github.com/prometheus/client_model/go"

	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/alertrules"
	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/k8s"
)

// Every turn brings new labels: the rows stay within the cap, and those a message named are the ones kept.
func TestPostgresResolvedRowsAreBounded(t *testing.T) {
	pool, w, ctx := testDB(t), newWorld(t), context.Background()
	rule := addRule(t, pool, "r")
	w.set(func() { w.series = ResolvedRowsMax })
	s := started(t, w.engine(pool))
	w.round(s)
	if _, err := pool.Exec(ctx, `INSERT INTO alert_contact_points (id, name, kind, created_by) VALUES ('cp','cp','slack','u')`); err != nil {
		t.Fatal(err)
	}
	// send names in a message the instances of the pods numbered from first to last
	send := func(first, last int) {
		t.Helper()
		if _, err := pool.Exec(ctx, `INSERT INTO alert_notify_log (contact_point_id, group_key, firing, sent_at)
			SELECT 'cp', 'g', jsonb_agg(fingerprint), now() FROM alert_instances WHERE substr(labels->>'pod', 2)::int BETWEEN $1 AND $2
			ON CONFLICT (contact_point_id, group_key) DO UPDATE SET firing = alert_notify_log.firing || excluded.firing`, first, last); err != nil {
			t.Fatal(err)
		}
	}
	b, half := ResolvedRowsMax, ResolvedRowsMax/2
	// the first thousand is sent; of the second, which takes its place, only the lower half
	send(0, b-1)
	w.set(func() { w.first = b })
	w.round(s)
	send(b, b+half-1)
	// the second is resolved by a third: the half a message named stays though it fired while unread as sent
	w.set(func() { w.first = 2 * b })
	w.round(s)
	var rows, named, unnamed int
	if err := pool.QueryRow(ctx, `SELECT count(*),
		count(*) FILTER (WHERE state = 'normal' AND substr(labels->>'pod', 2)::int BETWEEN $1 AND $2),
		count(*) FILTER (WHERE substr(labels->>'pod', 2)::int BETWEEN $2 + 1 AND $3)
		FROM alert_instances`, b, b+half-1, 2*b-1).Scan(&rows, &named, &unnamed); err != nil {
		t.Fatal(err)
	}
	if rows != 2*b || named != half || unnamed != 0 {
		t.Fatalf("%d rows, %d of the named ones, %d of the others; health %+v", rows, named, unnamed, load(t, pool, rule.ID).Health)
	}
}

// editedBefore dates the rule's last edit before the test's clock: the database wrote the real time, which is after it.
func editedBefore(t *testing.T, pool *pgxpool.Pool, ruleID string, at time.Time) {
	t.Helper()
	if _, err := pool.Exec(context.Background(), `UPDATE alert_rules SET updated_at = $2 WHERE id = $1`, ruleID, at); err != nil {
		t.Fatal(err)
	}
}

// startedBefore writes a history row for each of n different alerts of the rule, at.
func startedBefore(t *testing.T, pool *pgxpool.Pool, ruleID string, n int, at time.Time) {
	t.Helper()
	if _, err := pool.Exec(context.Background(), `INSERT INTO alert_state_history (rule_id, cluster_id, fingerprint, labels, from_state, to_state, at)
		SELECT $1, 'c', 'old' || g, '{}', 'normal', 'firing', $3 FROM generate_series(1, $2) g`, ruleID, n, at); err != nil {
		t.Fatal(err)
	}
}

// A rule that has started more alerts than it may within the hour is refused until the hour has passed, also by an
// evaluator that takes over; what fires stays, and the refused turn writes no history.
func TestPostgresNewAlertsAnHour(t *testing.T) {
	pool, w := testDB(t), newWorld(t)
	rule := addRule(t, pool, "r", func(r *alertrules.Rule) { r.ErrorState = alertrules.ErrorOK })
	editedBefore(t, pool, rule.ID, w.clock().Add(-24*time.Hour))
	s := started(t, w.engine(pool))
	w.round(s)
	// with p0 already written, the last one the rule may start
	startedBefore(t, pool, rule.ID, maxNewAlerts-2, w.clock())
	w.set(func() { w.first = 1 })
	w.round(s)
	if got := load(t, pool, rule.ID); got.Health.Health != HealthOK || !firing(got, "p1") {
		t.Fatalf("at the limit: %+v", got)
	}
	w.set(func() { w.first = 2 })
	rows := len(history(t, pool))
	for _, takenOver := range []bool{false, true} {
		if takenOver {
			s = started(t, w.engine(pool))
		}
		w.round(s)
		got := load(t, pool, rule.ID)
		if got.Health.Health != HealthError || !strings.Contains(got.Health.LastError, "new alerts") || !firing(got, "p1") || firing(got, "p2") {
			t.Fatalf("past the limit: %+v", got)
		}
		if n := len(history(t, pool)); n != rows {
			t.Fatalf("a refused turn wrote %d rows of history", n-rows)
		}
	}
	w.advance(newAlertsWindow)
	w.round(s)
	if got := load(t, pool, rule.ID); got.Health.Health != HealthOK || !firing(got, "p2") {
		t.Fatalf("an hour later: %+v", got)
	}
}

// An edit takes a rule out of the cap: what it started before the edit is not counted.
func TestPostgresEditedRuleIsCountedFromItsEdit(t *testing.T) {
	pool, w, ctx := testDB(t), newWorld(t), context.Background()
	rule := addRule(t, pool, "r")
	editedBefore(t, pool, rule.ID, w.clock().Add(-24*time.Hour))
	startedBefore(t, pool, rule.ID, maxNewAlerts, w.clock())
	s := started(t, w.engine(pool))
	w.round(s)
	if got := load(t, pool, rule.ID); got.Health.Health != HealthError || firing(got, "p0") {
		t.Fatalf("past the limit: %+v", got)
	}
	edited := rule
	edited.Expr = "up == 1"
	if _, err := alertrules.NewStore(pool).Update(ctx, edited); err != nil {
		t.Fatal(err)
	}
	editedBefore(t, pool, rule.ID, w.clock())
	w.round(s)
	if got := load(t, pool, rule.ID); got.Health.Health != HealthOK || !firing(got, "p0") {
		t.Fatalf("after the edit: %+v", got)
	}
}

// The same alerts over and over are counted once each.
func TestPostgresRepeatedAlertsAreNotRefused(t *testing.T) {
	pool, w := testDB(t), newWorld(t)
	rule := addRule(t, pool, "r")
	editedBefore(t, pool, rule.ID, w.clock().Add(-24*time.Hour))
	w.set(func() { w.series = 1000 })
	s := started(t, w.engine(pool))
	// they start twenty times: counted each time, the eleventh would be refused
	for i := range 40 {
		w.set(func() { w.series = 1000 * ((i + 1) % 2) })
		w.round(s)
		health := HealthOK
		if i%2 == 1 {
			health = HealthNoData // the turns that read nothing
		}
		if got := load(t, pool, rule.ID); got.Health.Health != health {
			t.Fatalf("turn %d: %+v", i, got.Health)
		}
	}
}

// The history ends at its age or at its number of rows, whichever comes first, and only the evaluator deletes it.
func TestPostgresHistoryIsTrimmed(t *testing.T) {
	pool, ctx := testDB(t), context.Background()
	d := db{pool}
	epoch, _, _, err := d.Take(ctx, "a")
	if err != nil {
		t.Fatal(err)
	}
	now := time.Date(2026, 3, 1, 0, 0, 0, 0, time.UTC)
	startedBefore(t, pool, "r", 7, now.Add(-historyKeep-time.Hour))
	startedBefore(t, pool, "r", 25, now)
	count := func() (old, all int) {
		t.Helper()
		if err := pool.QueryRow(ctx, `SELECT count(*) FILTER (WHERE at < $1), count(*) FROM alert_state_history`, now.Add(-historyKeep)).Scan(&old, &all); err != nil {
			t.Fatal(err)
		}
		return old, all
	}
	if err := d.trimHistory(ctx, epoch-1, now.Add(-historyKeep), historyRows, 3); !errors.Is(err, ErrFenced) {
		t.Fatalf("an old epoch: %v", err)
	}
	if _, all := count(); all != 32 {
		t.Fatalf("%d rows after a refused trim", all)
	}
	if err := d.trimHistory(ctx, epoch, now.Add(-historyKeep), historyRows, 3); err != nil {
		t.Fatal(err)
	}
	if old, all := count(); old != 0 || all != 25 {
		t.Fatalf("by age: %d old of %d", old, all)
	}
	if err := d.trimHistory(ctx, epoch, now.Add(-historyKeep), 10, 3); err != nil {
		t.Fatal(err)
	}
	var first int64
	if err := pool.QueryRow(ctx, `SELECT max(id) - min(id) FROM alert_state_history`).Scan(&first); err != nil {
		t.Fatal(err)
	}
	if _, all := count(); all != 10 || first != 9 {
		t.Fatalf("by rows: %d left, %d ids apart", all, first)
	}
}

// A running evaluator trims the history as it begins and then every HistoryEvery.
func TestPostgresEngineRunTrimsTheHistory(t *testing.T) {
	pool, w := testDB(t), newWorld(t)
	old := w.clock().Add(-historyKeep - 24*time.Hour)
	gone := func() {
		t.Helper()
		var n int
		for end := time.Now().Add(10 * time.Second); ; time.Sleep(20 * time.Millisecond) {
			if err := pool.QueryRow(context.Background(), `SELECT count(*) FROM alert_state_history`).Scan(&n); err != nil {
				t.Fatal(err)
			}
			if n == 0 {
				return
			}
			if time.Now().After(end) {
				t.Fatalf("%d old rows are left", n)
			}
		}
	}
	startedBefore(t, pool, "r", 3, old)
	e := w.engine(pool)
	e.lock = newTestLock(pool)
	e.cfg.LeaderEvery, e.cfg.HistoryEvery = 50*time.Millisecond, 50*time.Millisecond
	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan struct{})
	go func() { e.Run(ctx); close(done) }()
	t.Cleanup(func() { cancel(); <-done })
	gone()
	startedBefore(t, pool, "r", 2, old)
	gone()
}

// A rule query that ran out of time makes its store a slow one until a query answers in time again.
func TestPostgresQueryMarksASlowStore(t *testing.T) {
	pool, w := testDB(t), newWorld(t)
	addRule(t, pool, "r")
	s := started(t, w.engine(pool))
	slow := func() bool {
		s.limit.mu.Lock()
		defer s.limit.mu.Unlock()
		return s.limit.stores["vm:8428"].slow
	}
	w.set(func() { w.queryErr = context.DeadlineExceeded })
	w.round(s)
	if !slow() {
		t.Fatal("a query out of time left its store quick")
	}
	w.set(func() { w.queryErr = nil })
	w.round(s)
	if slow() {
		t.Fatal("a query answered at once left its store slow")
	}
}

// Over the label bytes, the alert cap or the answer's size, a rule with error_state ok keeps what fires.
func TestPostgresLimitsKeepWhatFires(t *testing.T) {
	for name, c := range map[string]struct {
		cap  int // alerts a cluster holds; 0 keeps the default
		over func(*world)
		says string
	}{
		"labels": {over: func(w *world) { w.series, w.pad = 1000, strings.Repeat("x", 2200) }, says: "the labels of the series"},
		"alerts": {cap: 5, over: func(w *world) { w.series = 6 }, says: "one cluster holds"},
		"answer": {over: func(w *world) { w.queryErr = k8s.ErrEngineTooLarge }, says: "too large for a rule"},
	} {
		t.Run(name, func(t *testing.T) {
			pool, w := testDB(t), newWorld(t)
			rule := addRule(t, pool, "r", func(r *alertrules.Rule) { r.ErrorState = alertrules.ErrorOK })
			e := w.engine(pool)
			if c.cap > 0 {
				e.cfg.MaxPerCluster = c.cap
			}
			s := started(t, e)
			w.round(s)
			w.set(func() { c.over(w) })
			w.round(s)
			got := load(t, pool, rule.ID)
			if got.Health.Health != HealthError || !strings.Contains(got.Health.LastError, c.says) || !firing(got, "p0") || len(got.Instances) != 1 {
				t.Fatalf("%+v", got)
			}
		})
	}
}

// keep_firing_for over large labels that change every turn: the rule is refused past 8 MiB with what fires left firing,
// goes on once the window has passed, and its history rows hold 2 KiB of labels under the full fingerprint.
func TestPostgresHeldBytesAreBounded(t *testing.T) {
	pool, w, ctx := testDB(t), newWorld(t), context.Background()
	rule := addRule(t, pool, "r", func(r *alertrules.Rule) { r.ErrorState, r.KeepFiringForS = alertrules.ErrorOK, 600 })
	// 20 series of 100 kB a turn, just under what one turn may bring
	w.set(func() { w.series, w.pad = 20, strings.Repeat("x", 100_000) })
	s := started(t, w.engine(pool))
	w.round(s)
	var rows, matched, most int
	if err := pool.QueryRow(ctx, `SELECT count(*), count(i.fingerprint), max(octet_length(h.labels->>'pad'))
		FROM alert_state_history h LEFT JOIN alert_instances i USING (rule_id, fingerprint)`).Scan(&rows, &matched, &most); err != nil {
		t.Fatal(err)
	}
	if rows != 20 || matched != 20 || most > maxHistoryLabelBytes {
		t.Fatalf("history: %d rows, %d of an instance, %d bytes of pad", rows, matched, most)
	}
	for turn := 1; turn <= 4; turn++ {
		w.set(func() { w.first = 20 * turn })
		w.round(s)
	}
	got := load(t, pool, rule.ID)
	if got.Health.Health != HealthError || !strings.Contains(got.Health.LastError, "more than 8 MiB") || !firing(got, "p0") || !firing(got, "p60") || firing(got, "p80") {
		t.Fatalf("past the bytes: %+v, %d instances", got.Health, len(got.Instances))
	}
	w.advance(10 * time.Minute)
	w.round(s)
	if got := load(t, pool, rule.ID); got.Health.Health != HealthOK || !firing(got, "p80") || firing(got, "p0") {
		t.Fatalf("after the window: %+v, %d instances", got.Health, len(got.Instances))
	}
}

// A rule that holds more than 8 MiB but less than before is not refused: what ends must be let end.
func TestPostgresShrinkingBytesAreLetBe(t *testing.T) {
	pool, w := testDB(t), newWorld(t)
	rule := addRule(t, pool, "r", func(r *alertrules.Rule) { r.KeepFiringForS = 600 })
	var held []Instance
	for i := range 100 {
		in := inst(rule, "p"+strconv.Itoa(i), PhaseFiring)
		in.Labels["pad"] = strings.Repeat("x", 100_000)
		// the first ten have been absent past their window, the others have just gone
		in.KeepSince = w.clock()
		if i < 10 {
			in.KeepSince = w.clock().Add(-time.Hour)
		}
		held = append(held, in)
	}
	save(t, pool, rule.ID, State{Instances: held, Health: RuleHealth{Health: HealthOK, LastEvalAt: w.clock(), RuleVersion: rule.Version}})
	w.set(func() { w.series = 0 })
	w.round(started(t, w.engine(pool)))
	got := load(t, pool, rule.ID)
	left := 0
	for _, in := range got.Instances {
		if in.Phase == PhaseFiring {
			left++
		}
	}
	if got.Health.Health != HealthNoData || left != 90 {
		t.Fatalf("%+v, %d firing", got.Health, left)
	}
}

// Past 128 series the annotations of each alert get less room, and the rule's health says they were cut.
func TestPostgresLongAnnotationsAreCut(t *testing.T) {
	pool, w := testDB(t), newWorld(t)
	rule := addRule(t, pool, "r", func(r *alertrules.Rule) {
		r.Annotations = map[string]string{"a": "{{ $labels.pad }}", "b": "{{ $labels.pad }}", "c": "{{ $labels.pad }}"}
	})
	w.set(func() { w.series, w.pad = 600, strings.Repeat("x", 1000) })
	w.round(started(t, w.engine(pool)))
	got := load(t, pool, rule.ID)
	if got.Health.Health != HealthOK || !strings.HasPrefix(got.Health.LastError, "annotations were cut to 1024 bytes") || len(got.Instances) != 600 {
		t.Fatalf("%+v, %d instances", got.Health, len(got.Instances))
	}
	for _, in := range got.Instances {
		if n := len(in.Annotations["a"]) + len(in.Annotations["b"]) + len(in.Annotations["c"]); n > 1024 || in.Annotations["c"] == "" || in.Phase != PhaseFiring {
			t.Fatalf("%d bytes, %+v", n, in)
		}
	}
}

// A cap is what the health says even when a template failed too.
func TestPostgresCapIsSaidOverATemplate(t *testing.T) {
	pool, w := testDB(t), newWorld(t)
	rule := addRule(t, pool, "r", func(r *alertrules.Rule) { r.Annotations = map[string]string{"summary": "{{ $value "} })
	w.set(func() { w.series = 6 })
	e := w.engine(pool)
	e.cfg.MaxPerCluster = 5
	w.round(started(t, e))
	if got := load(t, pool, rule.ID); !strings.HasPrefix(got.Health.LastError, errCapped.Error()) {
		t.Fatalf("%+v", got.Health)
	}
}

// A turn that comes while the one before has not ended is counted as missed.
func TestPostgresMissedTurnsAreCounted(t *testing.T) {
	pool, w := testDB(t), newWorld(t)
	rule := addRule(t, pool, "r")
	s := started(t, w.engine(pool))
	w.round(s)
	missed := func() float64 {
		var m dto.Metric
		if err := s.e.metrics.missed.WithLabelValues("vm:8428").Write(&m); err != nil {
			t.Fatal(err)
		}
		return m.GetCounter().GetValue()
	}
	r := s.rules[rule.ID]
	r.busy, r.written, r.due = true, false, w.clock()
	s.tick(w.advance(time.Minute))
	if missed() != 1 || s.missed != 1 {
		t.Fatalf("%v missed, %d in the status", missed(), s.missed)
	}
	r.busy = false
}

// A panic while the rule's store is looked up frees the rule and resolves nothing.
func TestPostgresStoreLookupPanic(t *testing.T) {
	pool, w := testDB(t), newWorld(t)
	rule := addRule(t, pool, "r", func(r *alertrules.Rule) { r.ErrorState = alertrules.ErrorOK })
	s := started(t, w.engine(pool))
	w.round(s)
	w.set(func() { w.storePanics = true })
	for range FailuresToError {
		w.round(s)
	}
	got := load(t, pool, rule.ID)
	if s.rules[rule.ID].busy || got.Health.Health != HealthError || !strings.Contains(got.Health.LastError, "panicked") || !firing(got, "p0") {
		t.Fatalf("%+v", got)
	}
}

// A resolved row's annotations are not read, and the refresh of values does not write the emptiness back.
func TestPostgresResolvedRowKeepsItsAnnotations(t *testing.T) {
	pool, w, ctx := testDB(t), newWorld(t), context.Background()
	rule := addRule(t, pool, "r", func(r *alertrules.Rule) { r.Annotations = map[string]string{"summary": "{{ $labels.pod }} is down"} })
	s := started(t, w.engine(pool))
	w.round(s)
	w.set(func() { w.series = 0 })
	w.round(s)
	w.advance(valuesEvery + time.Minute)
	w.round(s)
	got := load(t, pool, rule.ID)
	if len(got.Instances) != 1 || got.Instances[0].Phase != PhaseNormal || len(got.Instances[0].Annotations) != 0 {
		t.Fatalf("loaded %+v", got.Instances)
	}
	var summary string
	if err := pool.QueryRow(ctx, `SELECT COALESCE(annotations->>'summary', '') FROM alert_instances`).Scan(&summary); err != nil {
		t.Fatal(err)
	}
	if summary != "p0 is down" {
		t.Fatalf("stored summary %q", summary)
	}
}
