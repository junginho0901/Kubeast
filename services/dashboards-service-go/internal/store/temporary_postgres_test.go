package store

import (
	"context"
	"errors"
	"slices"
	"sync"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5/pgxpool"
)

// temp stores a dashboard of the owner that ends at `end` (nil: a permanent one).
func temp(t *testing.T, s PG, name, owner string, end *time.Time) Dashboard {
	t.Helper()
	d, err := s.Create(context.Background(), Dashboard{Doc: testDoc(name, "f"), Owner: owner, Visibility: Shared, ExpiresAt: end}, "first", keepAll)
	if err != nil {
		t.Fatalf("create %s: %v", name, err)
	}
	return d
}

func in(d time.Duration) *time.Time { t := time.Now().Add(d); return &t }

func deletedAt(t *testing.T, pool *pgxpool.Pool, id string) bool {
	t.Helper()
	var marked bool
	if err := pool.QueryRow(context.Background(), `SELECT deleted_at IS NOT NULL FROM dash_dashboards WHERE id = $1`, id).Scan(&marked); err != nil {
		t.Fatal(err)
	}
	return marked
}

func TestPostgres_ATemporaryDashboardKeepsItsEndAndAnyOtherHasNone(t *testing.T) {
	ctx := context.Background()
	pool := freshMigratedDatabase(t)
	s := PG{Pool: pool}
	end := in(time.Hour)
	tmp := temp(t, s, "tmp", "u1", end)
	perm := temp(t, s, "perm", "u1", nil)
	if tmp.ExpiresAt == nil || tmp.ExpiresAt.Sub(*end).Abs() > time.Millisecond {
		t.Fatalf("the end went in as %v, want %v", tmp.ExpiresAt, end)
	}
	if perm.ExpiresAt != nil {
		t.Fatalf("a dashboard made without an end has %v", perm.ExpiresAt)
	}
	// a save leaves the end where it was
	saved := save(t, s, tmp, "again", keepAll)
	if saved.ExpiresAt == nil || !saved.ExpiresAt.Equal(*tmp.ExpiresAt) {
		t.Fatalf("a save moved the end to %v from %v", saved.ExpiresAt, tmp.ExpiresAt)
	}
	got, _, err := s.List(ctx, ListQuery{Viewer: "u1", Clusters: Clusters{Every: true}, Limit: 10})
	if err != nil || len(got) != 2 {
		t.Fatalf("list = %v, %v", got, err)
	}
	for _, g := range got {
		if (g.ID == tmp.Doc.Metadata.ID) != (g.ExpiresAt != nil) {
			t.Errorf("summary %s has end %v", g.ID, g.ExpiresAt)
		}
	}
}

func TestPostgres_EveryReadLeavesOutADashboardPastItsEnd(t *testing.T) {
	ctx := context.Background()
	pool := freshMigratedDatabase(t)
	s := PG{Pool: pool}
	tmp := temp(t, s, "tmp", "u1", in(time.Hour))
	id := tmp.Doc.Metadata.ID
	if _, err := s.Get(ctx, id); err != nil {
		t.Fatalf("before its end: %v", err)
	}
	if _, err := pool.Exec(ctx, `UPDATE dash_dashboards SET expires_at = now() - interval '1 second' WHERE id = $1`, id); err != nil {
		t.Fatal(err)
	}
	if _, err := s.Get(ctx, id); !errors.Is(err, ErrNotFound) {
		t.Errorf("Get past its end = %v", err)
	}
	if _, err := s.Head(ctx, id); !errors.Is(err, ErrNotFound) {
		t.Errorf("Head past its end = %v", err)
	}
	if _, err := s.Versions(ctx, id); !errors.Is(err, ErrNotFound) {
		t.Errorf("Versions past its end = %v", err)
	}
	if _, err := s.VersionDocument(ctx, id, 1); !errors.Is(err, ErrNotFound) {
		t.Errorf("VersionDocument past its end = %v", err)
	}
	if listed, _, _ := s.List(ctx, ListQuery{Viewer: "u1", Clusters: Clusters{Every: true}, Limit: 10}); len(listed) != 0 {
		t.Errorf("the list holds %d past its end", len(listed))
	}
	if _, err := s.Update(ctx, id, 1, tmp.Doc, Shared, "u1", "x", keepAll, nil); !errors.Is(err, ErrNotFound) {
		t.Errorf("Update past its end = %v", err)
	}
	if err := s.Delete(ctx, id, nil); !errors.Is(err, ErrNotFound) {
		t.Errorf("Delete past its end = %v", err)
	}
	if _, err := s.AnnotationCreate(ctx, note(id, "late", time.Now()), nil); !errors.Is(err, ErrNotFound) {
		t.Errorf("a note on a dashboard past its end = %v", err)
	}
}

func TestPostgres_TheSweepMarksOnlyTheEndedTemporaryOnesAndTheirLinksGo(t *testing.T) {
	ctx := context.Background()
	pool := freshMigratedDatabase(t)
	s := PG{Pool: pool}
	old := temp(t, s, "old", "u1", in(time.Hour))
	young := temp(t, s, "young", "u1", in(time.Hour))
	perm := temp(t, s, "perm", "u2", nil)
	if _, err := s.AnnotationCreate(ctx, note(old.Doc.Metadata.ID, "n", time.Now()), nil); err != nil {
		t.Fatal(err)
	}
	if _, err := pool.Exec(ctx, `UPDATE dash_dashboards SET expires_at = now() - interval '1 minute' WHERE id = $1`, old.Doc.Metadata.ID); err != nil {
		t.Fatal(err)
	}
	if _, err := pool.Exec(ctx, `UPDATE dash_dashboards SET expires_at = now() + interval '1 minute' WHERE id = $1`, young.Doc.Metadata.ID); err != nil {
		t.Fatal(err)
	}
	ended, err := s.ExpireDue(ctx, 10)
	if err != nil {
		t.Fatal(err)
	}
	if len(ended) != 1 || ended[0].ID != old.Doc.Metadata.ID || ended[0].Owner != "u1" || ended[0].Name != "old" || ended[0].Cluster != "c1" || ended[0].Version != 1 {
		t.Fatalf("ended = %+v", ended)
	}
	if !deletedAt(t, pool, old.Doc.Metadata.ID) || deletedAt(t, pool, young.Doc.Metadata.ID) || deletedAt(t, pool, perm.Doc.Metadata.ID) {
		t.Fatalf("marked: old %v, young %v, perm %v", deletedAt(t, pool, old.Doc.Metadata.ID), deletedAt(t, pool, young.Doc.Metadata.ID), deletedAt(t, pool, perm.Doc.Metadata.ID))
	}
	var notes int
	if err := pool.QueryRow(ctx, `SELECT count(*) FROM dash_annotations WHERE dashboard_id = $1`, old.Doc.Metadata.ID).Scan(&notes); err != nil || notes != 0 {
		t.Fatalf("notes left on the ended dashboard: %d %v", notes, err)
	}
	if again, err := s.ExpireDue(ctx, 10); err != nil || len(again) != 0 {
		t.Fatalf("a second sweep ended %v, %v", again, err)
	}
	// the name is free again once the sweep has marked the dashboard
	if _, err := s.Create(ctx, Dashboard{Doc: testDoc("old", "f"), Owner: "u1", Visibility: Shared}, "again", keepAll); err != nil {
		t.Fatalf("the name of an ended dashboard is not free: %v", err)
	}
}

func TestPostgres_TheSweepTakesAtMostItsLimitOldestFirst(t *testing.T) {
	ctx := context.Background()
	pool := freshMigratedDatabase(t)
	s := PG{Pool: pool}
	var ids []string
	for i, name := range []string{"a", "b", "c"} {
		d := temp(t, s, name, "u1", in(time.Hour))
		ids = append(ids, d.Doc.Metadata.ID)
		if _, err := pool.Exec(ctx, `UPDATE dash_dashboards SET expires_at = now() - make_interval(mins => $2) WHERE id = $1`, d.Doc.Metadata.ID, 10-i); err != nil {
			t.Fatal(err)
		}
	}
	first, err := s.ExpireDue(ctx, 2)
	if err != nil || len(first) != 2 || first[0].ID != ids[0] && first[1].ID != ids[0] {
		t.Fatalf("first = %+v, %v", first, err)
	}
	rest, err := s.ExpireDue(ctx, 2)
	if err != nil || len(rest) != 1 || rest[0].ID != ids[2] {
		t.Fatalf("rest = %+v, %v (the newest end goes last)", rest, err)
	}
}

// Two sweeps at once (two pods that both have the turn, which the advisory lock is there to prevent) never take one
// dashboard twice: the rows a transaction holds are left to it.
func TestPostgres_TwoSweepsAtOnceNeverTakeADashboardTwice(t *testing.T) {
	ctx := context.Background()
	pool := freshMigratedDatabase(t)
	s := PG{Pool: pool}
	const n = 40
	for i := 0; i < n; i++ {
		d := temp(t, s, "d"+uuid.NewString()[:8], "u1", in(time.Hour))
		if _, err := pool.Exec(ctx, `UPDATE dash_dashboards SET expires_at = now() - interval '1 minute' WHERE id = $1`, d.Doc.Metadata.ID); err != nil {
			t.Fatal(err)
		}
	}
	var mu sync.Mutex
	var all []string
	var wg sync.WaitGroup
	for w := 0; w < 4; w++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			for {
				got, err := s.ExpireDue(ctx, 7)
				if err != nil {
					t.Error(err)
					return
				}
				if len(got) == 0 {
					return
				}
				mu.Lock()
				for _, e := range got {
					all = append(all, e.ID)
				}
				mu.Unlock()
			}
		}()
	}
	wg.Wait()
	slices.Sort(all)
	if len(all) != n || len(slices.Compact(slices.Clone(all))) != n {
		t.Fatalf("the sweeps took %d dashboards (%d different), want %d each once", len(all), len(slices.Compact(slices.Clone(all))), n)
	}
}

func TestPostgres_AnyTemporaryAndANameOfAnEndedOneIsTakenUntilTheSweep(t *testing.T) {
	ctx := context.Background()
	s := PG{Pool: freshMigratedDatabase(t)}
	if any, err := s.AnyTemporary(ctx); err != nil || any {
		t.Fatalf("empty: %v %v", any, err)
	}
	temp(t, s, "perm", "u1", nil)
	if any, _ := s.AnyTemporary(ctx); any {
		t.Fatal("a permanent dashboard counted as temporary")
	}
	temp(t, s, "x", "u1", in(-time.Minute))
	if any, _ := s.AnyTemporary(ctx); !any {
		t.Fatal("an ended one not yet swept was not counted")
	}
	// the ended one is read as gone yet keeps its name until the sweep marks it: why a service started with the switch
	// off still sweeps
	if _, err := s.Create(ctx, Dashboard{Doc: testDoc("x", "f"), Owner: "u1", Visibility: Shared}, "first", keepAll); !errors.Is(err, ErrNameTaken) {
		t.Fatalf("name before the sweep: %v", err)
	}
	if ended, err := s.ExpireDue(ctx, 10); err != nil || len(ended) != 1 {
		t.Fatalf("sweep = %v %v", ended, err)
	}
	if _, err := s.Create(ctx, Dashboard{Doc: testDoc("x", "f"), Owner: "u1", Visibility: Shared}, "first", keepAll); err != nil {
		t.Fatalf("name after the sweep: %v", err)
	}
	if any, _ := s.AnyTemporary(ctx); any {
		t.Fatal("a swept one still counted")
	}
}

func TestPostgres_AnEndedDashboardIsNotAUseOfALibraryPanelBeforeTheSweep(t *testing.T) {
	ctx := context.Background()
	s := PG{Pool: freshMigratedDatabase(t)}
	lib := newLibrary(t, s, "a", "")
	if _, err := s.Create(ctx, Dashboard{Doc: linkedTestDoc("kept", map[string]string{"p": lib.ID}), Owner: "u1", Visibility: Shared}, "first", keepAll); err != nil {
		t.Fatal(err)
	}
	if _, err := s.Create(ctx, Dashboard{Doc: linkedTestDoc("ended", map[string]string{"p": lib.ID}), Owner: "u1", Visibility: Shared, ExpiresAt: in(-time.Minute)}, "first", keepAll); err != nil {
		t.Fatal(err)
	}
	uses, err := s.LibraryUses(ctx, lib.ID)
	if err != nil || len(uses) != 1 {
		t.Fatalf("uses = %+v %v", uses, err)
	}
}

func TestPostgres_AnEndedTemporaryDashboardIsNotInTheTrashAndIsNotRestored(t *testing.T) {
	ctx := context.Background()
	s := PG{Pool: freshMigratedDatabase(t)}
	d := temp(t, s, "scratch", "u1", in(time.Hour))
	id := d.Doc.Metadata.ID
	if err := s.Delete(ctx, id, nil); err != nil {
		t.Fatal(err)
	}
	q := TrashQuery{Viewer: "u1", Clusters: Clusters{Every: true}, KeepDays: 30}
	if l, _, err := s.TrashList(ctx, q); err != nil || len(l) != 1 {
		t.Fatalf("the trash before its end: %v %v", l, err)
	}
	if _, err := s.Pool.Exec(ctx, `UPDATE dash_dashboards SET expires_at = now() - interval '1 minute' WHERE id = $1`, id); err != nil {
		t.Fatal(err)
	}
	if l, _, err := s.TrashList(ctx, q); err != nil || len(l) != 0 {
		t.Fatalf("the trash after its end: %v %v, want none", l, err)
	}
	if _, err := s.Undelete(ctx, id, 30, nil); !errors.Is(err, ErrNotFound) {
		t.Fatalf("an undelete after its end = %v, want ErrNotFound", err)
	}
}
