package alertengine

import (
	"context"
	"reflect"
	"slices"
	"testing"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/alertrules"
)

func testRule(t *testing.T, pool *pgxpool.Pool) alertrules.Rule {
	t.Helper()
	r := alertrules.Rule{ID: "r", ClusterID: "c", Name: "r", Expr: "up", Enabled: true, OwnerUserID: "u", CreatedBy: "u"}
	r.ApplyDefaults()
	r, err := alertrules.NewStore(pool).Create(context.Background(), r)
	if err != nil {
		t.Fatal(err)
	}
	return r
}

// A character PostgreSQL refuses must not keep a rule's state out of the database, nor make the series a new instance.
func TestPostgresStateOddText(t *testing.T) {
	pool := testDB(t)
	rule := testRule(t, pool)
	now := time.Date(2026, 1, 1, 0, 0, 0, 0, time.UTC)
	series := func(reason string) Series {
		return Series{Labels: map[string]string{"alertname": "r", "reason": reason}, Annotations: map[string]string{"summary": reason}, Value: 1}
	}
	odd := []Series{series("ok"), series("a\x00b"), series("c\xffd"), {Labels: map[string]string{"alertname": "r", "k\x00y": "1", "k\uFFFDz": "2"}}}
	first, _ := Step(rule, State{}, EvalResult{Series: odd}, now)
	save(t, pool, "r", first)

	got := load(t, pool, "r")
	if len(got.Instances) != len(odd) {
		t.Fatalf("instances = %d; want %d", len(got.Instances), len(odd))
	}
	reasons := []string{}
	for i, in := range got.Instances {
		if in.Fingerprint != first.Instances[i].Fingerprint {
			t.Fatalf("fingerprint %s; want that of the labels as they came, %s", in.Fingerprint, first.Instances[i].Fingerprint)
		}
		if r := in.Labels["reason"]; r != "" {
			reasons = append(reasons, r, in.Annotations["summary"])
		}
	}
	slices.Sort(reasons)
	if want := []string{"a\uFFFDb", "a\uFFFDb", "c\uFFFDd", "c\uFFFDd", "ok", "ok"}; !slices.Equal(reasons, want) {
		t.Fatalf("stored texts = %q; want %q", reasons, want)
	}

	// The same series again: the same instances, nothing new to say.
	next, changes := Step(rule, got, EvalResult{Series: odd}, now.Add(time.Minute))
	if len(changes) != 0 || len(next.Instances) != len(odd) {
		t.Fatalf("after a reload: %d instances, changes %+v", len(next.Instances), changes)
	}
	save(t, pool, "r", next)

	for _, message := range []string{"x\x00y", "x\xffy"} {
		failed, _ := Step(rule, load(t, pool, "r"), EvalResult{Failure: &Failure{Class: FailureQuery, Message: message}}, now.Add(2*time.Minute))
		save(t, pool, "r", failed)
		if h := load(t, pool, "r").Health; h.LastError != "x\uFFFDy" || h.ConsecutiveErrors != 1 {
			t.Fatalf("health of %q = %+v", message, h)
		}
		save(t, pool, "r", next)
	}
}

// counted records each statement SaveState sends and the rows it changed.
type counted struct {
	pgx.Tx
	rows []int64
}

func (c *counted) Exec(ctx context.Context, sql string, args ...any) (pgconn.CommandTag, error) {
	tag, err := c.Tx.Exec(ctx, sql, args...)
	c.rows = append(c.rows, tag.RowsAffected())
	return tag, err
}

func (c *counted) Query(ctx context.Context, sql string, args ...any) (pgx.Rows, error) {
	c.rows = append(c.rows, -1)
	return c.Tx.Query(ctx, sql, args...)
}

func (c *counted) QueryRow(ctx context.Context, sql string, args ...any) pgx.Row {
	c.rows = append(c.rows, -1)
	return c.Tx.QueryRow(ctx, sql, args...)
}

func (c *counted) SendBatch(ctx context.Context, b *pgx.Batch) pgx.BatchResults {
	c.rows = append(c.rows, -1)
	return c.Tx.SendBatch(ctx, b)
}

// An evaluation sends three statements whatever the number of instances, and rewrites only the rows that changed.
func TestPostgresStateWrites(t *testing.T) {
	pool := testDB(t)
	testRule(t, pool)
	ctx := context.Background()
	at := time.Date(2026, 1, 1, 0, 0, 0, 123456789, time.UTC)
	s := State{Health: RuleHealth{Health: HealthOK, LastEvalAt: at, RuleVersion: 1}}
	for _, fp := range []string{"a", "b", "c"} {
		s.Instances = append(s.Instances, Instance{Fingerprint: fp, Labels: map[string]string{"pod": fp}, Annotations: map[string]string{"summary": "1"},
			Phase: PhaseFiring, ActiveAt: at, FiredAt: at, Value: 1})
	}
	versions := func() map[string]string {
		t.Helper()
		rows, err := pool.Query(ctx, `SELECT fingerprint, xmin::text FROM alert_instances`)
		if err != nil {
			t.Fatal(err)
		}
		out := map[string]string{}
		var fp, xmin string
		if _, err := pgx.ForEachRow(rows, []any{&fp, &xmin}, func() error { out[fp] = xmin; return nil }); err != nil {
			t.Fatal(err)
		}
		return out
	}
	// write saves s and wants the rows each statement changed: health, deletion, instances.
	write := func(step string, want []int64, rewritten ...string) {
		t.Helper()
		before := versions()
		s.Health.LastEvalAt = s.Health.LastEvalAt.Add(time.Minute)
		c := &counted{}
		inTx(t, pool, func(tx pgx.Tx) error { c.Tx = tx; return SaveState(ctx, c, "r", s) })
		if !slices.Equal(c.rows, want) {
			t.Errorf("%s: rows by statement = %v; want %v", step, c.rows, want)
		}
		changed := []string{}
		for fp, xmin := range versions() {
			if before[fp] != xmin {
				changed = append(changed, fp)
			}
		}
		slices.Sort(changed)
		if !reflect.DeepEqual(changed, append([]string{}, rewritten...)) {
			t.Errorf("%s: rewritten %v; want %v", step, changed, rewritten)
		}
	}
	write("first", []int64{1, 0, 3}, "a", "b", "c")
	write("nothing changed", []int64{1, 0, 0})
	for i := range s.Instances {
		s.Instances[i].Value, s.Instances[i].Annotations = 2, map[string]string{"summary": "2"}
	}
	write("values and annotations only", []int64{1, 0, 0})
	later := at.Add(time.Hour)
	for name, edit := range map[string]func(*Instance){
		"labels":      func(in *Instance) { in.Labels = map[string]string{"pod": "other"} },
		"state":       func(in *Instance) { in.Phase = PhaseNormal },
		"active_at":   func(in *Instance) { in.ActiveAt = later },
		"fired_at":    func(in *Instance) { in.FiredAt = later },
		"resolved_at": func(in *Instance) { in.ResolvedAt = later },
		"keep_since":  func(in *Instance) { in.KeepSince = later },
	} {
		edit(&s.Instances[1])
		write(name, []int64{1, 0, 1}, "b")
	}
	// The row written carries the value and the annotations of that moment; it is resolved by now, so LoadState
	// leaves the annotations out.
	var value float64
	var summary string
	if err := pool.QueryRow(ctx, `SELECT last_value, annotations->>'summary' FROM alert_instances WHERE rule_id = 'r' AND fingerprint = 'b'`).Scan(&value, &summary); err != nil {
		t.Fatal(err)
	}
	if value != 2 || summary != "2" {
		t.Errorf("written row: value %v, summary %q", value, summary)
	}
	s.Instances = s.Instances[:2]
	write("one gone", []int64{1, 1, 0})
}

// ResolvedNotified is true when no firing list of the notify log names the instance.
func TestPostgresResolvedNotified(t *testing.T) {
	pool := testDB(t)
	testRule(t, pool)
	at := time.Date(2026, 1, 1, 0, 0, 0, 0, time.UTC)
	s := State{Health: RuleHealth{Health: HealthOK}}
	for _, fp := range []string{"A", "B", "C", "D"} {
		s.Instances = append(s.Instances, Instance{Fingerprint: fp, Phase: PhaseNormal, ActiveAt: at, ResolvedAt: at})
	}
	save(t, pool, "r", s)
	// A: resolved sent, then overwritten by B's. B: resolved sent last. C: firing sent, resolved not. D: nothing sent.
	if _, err := pool.Exec(context.Background(), `INSERT INTO alert_contact_points (id, name, kind, created_by) VALUES ('p','p','slack','u');
		INSERT INTO alert_notify_log (contact_point_id, group_key, firing, resolved, sent_at) VALUES
		('p','g1','[]','["B"]',now()), ('p','g2','["other"]','[]',now()), ('p','g3','["C"]','[]',now())`); err != nil {
		t.Fatal(err)
	}
	got := map[string]bool{}
	for _, in := range load(t, pool, "r").Instances {
		got[in.Fingerprint] = in.ResolvedNotified
	}
	if want := map[string]bool{"A": true, "B": true, "C": false, "D": true}; !reflect.DeepEqual(got, want) {
		t.Fatalf("notified = %v; want %v", got, want)
	}
}
