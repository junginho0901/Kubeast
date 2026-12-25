package alertrules

import (
	"context"
	"errors"
	"fmt"
	"net/url"
	"os"
	"reflect"
	"testing"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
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
	name := fmt.Sprintf("alertrules_test_%d", time.Now().UnixNano())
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

// stored is a rule as written, without what the database sets.
func stored(r Rule) Rule {
	r.CreatedAt, r.UpdatedAt, r.DeletedAt = time.Time{}, time.Time{}, nil
	return r
}

func TestPostgresStore(t *testing.T) {
	pool := testDB(t)
	ctx := context.Background()
	s := NewStore(pool)

	metric := Rule{ID: "m", ClusterID: "c1", Kind: KindMetric, Name: "cpu", StoreName: "main", Expr: "up == 0", WindowS: 0, Threshold: 1,
		ForS: 60, KeepFiringForS: 120, IntervalS: 90, Labels: map[string]string{"team": "a"}, Annotations: map[string]string{"summary": "x"},
		Severity: "warning", NoDataState: NoDataNoData, ErrorState: ErrorKeepLast, Enabled: true, OwnerUserID: "u1", NSScope: []string{"ns"},
		GroupBy: []string{}, Version: 1, CreatedBy: "u2"}
	event := Rule{ID: "e", ClusterID: "c1", Kind: KindEvent, Name: "evict", WindowS: 600, Threshold: 3, GroupBy: []string{"namespace", "reason"},
		IntervalS: 60, EventMatch: EventMatch{Reasons: []string{"Evicted"}, Types: []string{"Warning"}, Kinds: []string{"Pod"},
			Namespaces: Namespaces{Include: []string{"a"}, Exclude: []string{"b"}}, MessageRegex: "disk", InvolvedNames: []string{"p"}},
		Labels: map[string]string{}, Annotations: map[string]string{}, NoDataState: NoDataOK, ErrorState: ErrorError,
		DisabledReason: DisabledOwnerGone, OwnerUserID: "u1", NSScope: []string{}, Version: 1, CreatedBy: "u1"}
	// A field added to Rule has to be set above, or its round trip goes untested.
	for _, f := range reflect.VisibleFields(reflect.TypeOf(Rule{})) {
		set := !reflect.ValueOf(metric).FieldByIndex(f.Index).IsZero() || !reflect.ValueOf(event).FieldByIndex(f.Index).IsZero()
		if !set && f.Name != "CreatedAt" && f.Name != "UpdatedAt" && f.Name != "DeletedAt" {
			t.Errorf("Rule.%s is set by neither sample", f.Name)
		}
	}
	for _, r := range []Rule{metric, event} {
		made, err := s.Create(ctx, r)
		if err != nil {
			t.Fatalf("Create %s: %v", r.ID, err)
		}
		got, err := s.Get(ctx, r.ID)
		if err != nil || !reflect.DeepEqual(stored(got), r) || !reflect.DeepEqual(got, made) {
			t.Fatalf("Get %s = %+v, %v; want %+v", r.ID, got, err, r)
		}
	}

	dup := metric
	dup.ID = "m2"
	if _, err := s.Create(ctx, dup); !errors.Is(err, ErrExists) {
		t.Fatalf("same name = %v", err)
	}

	// Every field an update writes differs from the stored one, so a column left out of it shows.
	edit := Rule{ID: "m", ClusterID: "c1", Kind: KindMetric, Name: "cpu2", StoreName: "other", Expr: "up == 1", WindowS: 300, Threshold: 2,
		GroupBy: []string{"name"}, EventMatch: EventMatch{Reasons: []string{"BackOff"}}, ForS: 30, KeepFiringForS: 60, IntervalS: 120,
		Labels: map[string]string{"team": "b"}, Annotations: map[string]string{"summary": "y"}, Severity: "critical", NoDataState: NoDataKeepLast,
		ErrorState: ErrorOK, Enabled: false, DisabledReason: DisabledByUser, OwnerUserID: "u9", NSScope: []string{"other"}, Version: 1, CreatedBy: "u2"}
	for _, f := range reflect.VisibleFields(reflect.TypeOf(Rule{})) {
		switch f.Name {
		case "ID", "ClusterID", "Kind", "Version", "CreatedBy", "CreatedAt", "UpdatedAt", "DeletedAt":
			continue
		}
		if reflect.DeepEqual(reflect.ValueOf(edit).FieldByIndex(f.Index).Interface(), reflect.ValueOf(metric).FieldByIndex(f.Index).Interface()) {
			t.Errorf("Rule.%s is the same before and after the update", f.Name)
		}
	}
	made, err := s.Get(ctx, "m")
	if err != nil {
		t.Fatal(err)
	}
	up, err := s.Update(ctx, edit)
	edit.Version = 2
	if err != nil || !reflect.DeepEqual(stored(up), edit) || !up.UpdatedAt.After(made.UpdatedAt) || !up.CreatedAt.Equal(made.CreatedAt) {
		t.Fatalf("Update = %+v, %v; want %+v, updated later", up, err, edit)
	}
	// The kind changes too.
	edit.Kind, edit.StoreName, edit.Expr, edit.WindowS, edit.NoDataState = KindEvent, "", "", 600, NoDataOK
	up, err = s.Update(ctx, edit)
	edit.Version = 3
	if err != nil || !reflect.DeepEqual(stored(up), edit) {
		t.Fatalf("Update to an event rule = %+v, %v; want %+v", up, err, edit)
	}
	if _, err := s.Update(ctx, metric); !errors.Is(err, ErrConflict) {
		t.Fatalf("Update of an old version = %v", err)
	}
	moved := edit
	moved.ClusterID = "c2"
	if _, err := s.Update(ctx, moved); !errors.Is(err, ErrConflict) {
		t.Fatalf("Update to another cluster = %v", err)
	}
	clash := edit
	clash.Name = event.Name
	if _, err := s.Update(ctx, clash); !errors.Is(err, ErrExists) {
		t.Fatalf("rename to a taken name = %v", err)
	}
	if _, err := s.Update(ctx, Rule{ID: "none"}); !errors.Is(err, ErrNotFound) {
		t.Fatalf("Update of no rule = %v", err)
	}

	if _, err := pool.Exec(ctx, `INSERT INTO alert_instances (rule_id, fingerprint, labels, state, active_at) VALUES ('m','f','{}','firing',now())`); err != nil {
		t.Fatal(err)
	}
	if err := s.Delete(ctx, "m", 2); !errors.Is(err, ErrConflict) {
		t.Fatalf("Delete of an old version = %v", err)
	}
	if err := s.Delete(ctx, "m", 3); err != nil {
		t.Fatal(err)
	}
	gone, err := s.Get(ctx, "m")
	if err != nil || gone.DeletedAt == nil || gone.Version != 4 {
		t.Fatalf("deleted rule = %+v, %v; want it kept with deleted_at and version 4", gone, err)
	}
	var instances int
	if err := pool.QueryRow(ctx, `SELECT count(*) FROM alert_instances WHERE rule_id = 'm'`).Scan(&instances); err != nil || instances != 1 {
		t.Fatalf("instances of a deleted rule = %d, %v; the engine still has to resolve them", instances, err)
	}
	if err := s.Delete(ctx, "m", 4); !errors.Is(err, ErrNotFound) {
		t.Fatalf("second Delete = %v", err)
	}
	if _, err := s.Update(ctx, gone); !errors.Is(err, ErrNotFound) {
		t.Fatalf("Update of a deleted rule = %v", err)
	}

	other := event
	other.ID, other.ClusterID = "o", "c0"
	if _, err := s.Create(ctx, other); err != nil {
		t.Fatal(err)
	}
	ids := func(list []Rule, err error) string {
		t.Helper()
		if err != nil {
			t.Fatal(err)
		}
		out := ""
		for _, r := range list {
			out += r.ID
		}
		return out
	}
	// An empty cluster is no way to every cluster's rules.
	for cluster, want := range map[string]string{"c1": "e", "c0": "o", "c9": "", "": ""} {
		if got := ids(s.List(ctx, cluster)); got != want {
			t.Errorf("List(%q) = %q; want %q", cluster, got, want)
		}
	}
	if got := ids(s.ListAll(ctx)); got != "oe" {
		t.Errorf("ListAll = %q; want oe", got)
	}
}
