package alertengine

import (
	"context"
	"fmt"
	"net/url"
	"os"
	"reflect"
	"testing"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/alertrules"
	"github.com/junginho0901/kubeast/services/pkg/dbmigrate"
)

// Runs against PostgreSQL named by DBMIGRATE_TEST_DATABASE_URL (each test makes and drops its own database); skipped
// when it is not set.
func testDB(t *testing.T) *pgxpool.Pool {
	t.Helper()
	raw := os.Getenv("DBMIGRATE_TEST_DATABASE_URL")
	if raw == "" {
		t.Skip("DBMIGRATE_TEST_DATABASE_URL not set: needs a PostgreSQL server")
	}
	ctx := context.Background()
	admin, err := pgx.Connect(ctx, raw)
	if err != nil {
		t.Fatal(err)
	}
	name := fmt.Sprintf("alertengine_test_%d", time.Now().UnixNano())
	if _, err := admin.Exec(ctx, "CREATE DATABASE "+name); err != nil {
		t.Fatal(err)
	}
	u, err := url.Parse(raw)
	if err != nil {
		t.Fatal(err)
	}
	u.Path = "/" + name
	pool, err := pgxpool.New(ctx, u.String())
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		pool.Close()
		_, _ = admin.Exec(ctx, "DROP DATABASE "+name+" WITH (FORCE)")
		admin.Close(ctx)
	})
	if _, err := dbmigrate.Up(ctx, pool); err != nil {
		t.Fatal(err)
	}
	return pool
}

// load and save each run in their own transaction.
func inTx(t *testing.T, pool *pgxpool.Pool, f func(pgx.Tx) error) {
	t.Helper()
	if err := pgx.BeginFunc(context.Background(), pool, f); err != nil {
		t.Fatal(err)
	}
}

func load(t *testing.T, pool *pgxpool.Pool, id string) (s State) {
	t.Helper()
	inTx(t, pool, func(tx pgx.Tx) (err error) {
		s, err = LoadState(context.Background(), tx, id)
		return err
	})
	return s
}

func save(t *testing.T, pool *pgxpool.Pool, id string, s State) {
	t.Helper()
	inTx(t, pool, func(tx pgx.Tx) error { return SaveState(context.Background(), tx, id, s) })
}

func TestPostgresStateRoundTrip(t *testing.T) {
	pool := testDB(t)
	ctx := context.Background()
	rules := alertrules.NewStore(pool)
	for _, id := range []string{"r", "other"} {
		r := alertrules.Rule{ID: id, ClusterID: "c", Name: id, Expr: "up", Enabled: true, OwnerUserID: "u", CreatedBy: "u"}
		r.ApplyDefaults()
		if _, err := rules.Create(ctx, r); err != nil {
			t.Fatal(err)
		}
	}
	if got := load(t, pool, "r"); got.Health != (RuleHealth{Health: HealthUnknown}) || len(got.Instances) != 0 {
		t.Fatalf("never evaluated = %+v", got)
	}

	at := func(s int) time.Time { return time.Date(2026, 1, 2, 3, 4, s, 123456000, time.UTC) }
	full := Instance{Fingerprint: "a", Labels: map[string]string{"alertname": "r", "q": `"'\\`}, Annotations: map[string]string{"summary": "s"},
		Phase: PhasePending, ActiveAt: at(1), FiredAt: at(2), ResolvedAt: at(3), KeepSince: at(4), Value: -1.5}
	bare := Instance{Fingerprint: "b", Labels: map[string]string{}, Annotations: map[string]string{}, Phase: PhaseFiring, ActiveAt: at(5)}
	health := RuleHealth{Health: HealthError, ConsecutiveErrors: 4, LastEvalAt: at(6), LastError: "boom", RuleVersion: 7}
	// A field added to Instance or RuleHealth has to be set here and stored; Sent and ResolvedNotified are the notify
	// log's and Duration is written and not read back.
	for _, v := range []any{full, health} {
		rv := reflect.ValueOf(v)
		for i := range rv.NumField() {
			if name := rv.Type().Field(i).Name; rv.Field(i).IsZero() && name != "Sent" && name != "ResolvedNotified" && name != "Duration" {
				t.Errorf("%s.%s is not set by the sample", rv.Type().Name(), name)
			}
		}
	}

	// The notify log is empty, so the resolved one loads as notified; rows come back in fingerprint order whatever the order saved.
	save(t, pool, "r", State{Instances: []Instance{bare, full}, Health: health})
	save(t, pool, "other", State{Instances: []Instance{bare, full}, Health: health})
	full.ResolvedNotified = true
	want := State{Instances: []Instance{full, bare}, Health: health}
	if got := load(t, pool, "r"); !reflect.DeepEqual(got, want) {
		t.Fatalf("loaded %+v; want %+v", got, want)
	}

	// Every field differs the second time, so a column the update leaves out shows.
	second := Instance{Fingerprint: "a", Labels: map[string]string{"alertname": "renamed"}, Annotations: map[string]string{"summary": "new"},
		Phase: PhaseFiring, ActiveAt: at(11), FiredAt: at(12), ResolvedAt: at(13), KeepSince: at(14), Value: 2, ResolvedNotified: true}
	healthSecond := RuleHealth{Health: HealthNoData, ConsecutiveErrors: 1, LastEvalAt: at(16), LastError: "other", RuleVersion: 8}
	for _, pair := range [][2]any{{full, second}, {health, healthSecond}} {
		was, is := reflect.ValueOf(pair[0]), reflect.ValueOf(pair[1])
		for i := range was.NumField() {
			if name := was.Type().Field(i).Name; name != "Fingerprint" && name != "Sent" && name != "ResolvedNotified" && name != "Duration" && reflect.DeepEqual(was.Field(i).Interface(), is.Field(i).Interface()) {
				t.Errorf("%s.%s is the same in both saves", was.Type().Name(), name)
			}
		}
	}
	want = State{Instances: []Instance{second}, Health: healthSecond}
	save(t, pool, "r", want)
	if got := load(t, pool, "r"); !reflect.DeepEqual(got, want) {
		t.Fatalf("after a second save %+v; want %+v", got, want)
	}

	save(t, pool, "r", State{})
	if got := load(t, pool, "r"); len(got.Instances) != 0 || got.Health.Health != HealthUnknown {
		t.Fatalf("after saving nothing %+v", got)
	}
	if got := load(t, pool, "other"); len(got.Instances) != 2 {
		t.Fatalf("another rule's instances = %d; want 2", len(got.Instances))
	}
}
