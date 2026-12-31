package store

import (
	"context"
	"errors"
	"reflect"
	"testing"
	"time"
)

func ageDelete(t *testing.T, s PG, id string, days int) {
	t.Helper()
	if _, err := s.Pool.Exec(context.Background(), `UPDATE dash_dashboards SET deleted_at = now() - make_interval(days => $2) WHERE id = $1`, id, days); err != nil {
		t.Fatal(err)
	}
}

func TestPostgres_ADeletedDashboardIsInTheTrashAndComesBackAsItWasWithItsLinks(t *testing.T) {
	ctx := context.Background()
	s := PG{Pool: freshMigratedDatabase(t)}
	lib := newLibrary(t, s, "cpu", "uid-cpu")
	d := create(t, s, linkedTestDoc("web", map[string]string{"p1": lib.ID}), "u1", Shared)
	id := d.Doc.Metadata.ID
	if _, err := s.AnnotationCreate(ctx, note(id, "kept through the trash", time.Now()), nil); err != nil {
		t.Fatal(err)
	}
	all := Clusters{Every: true}
	if l, _, err := s.TrashList(ctx, TrashQuery{Viewer: "u1", Clusters: all, KeepDays: 30}); err != nil || len(l) != 0 {
		t.Fatalf("the trash of a dashboard not deleted: %v %v", l, err)
	}
	if err := s.Delete(ctx, id, nil); err != nil {
		t.Fatal(err)
	}
	l, more, err := s.TrashList(ctx, TrashQuery{Viewer: "u2", Clusters: all, KeepDays: 30})
	if err != nil || more || len(l) != 1 || l[0].ID != id || l[0].Name != "web" || l[0].Owner != "u1" || l[0].DeletedAt.IsZero() {
		t.Fatalf("the trash = %+v %v %v", l, more, err)
	}
	for name, q := range map[string]TrashQuery{
		"another cluster": {Viewer: "u1", Clusters: Clusters{Only: []string{"c2"}}, KeepDays: 30},
		"an excluded one": {Viewer: "u1", Clusters: Clusters{Every: true, Except: []string{"c1"}}, KeepDays: 30},
	} {
		if l, _, err := s.TrashList(ctx, q); err != nil || len(l) != 0 {
			t.Fatalf("%s: %+v %v", name, l, err)
		}
	}
	if u, err := s.LibraryUses(ctx, lib.ID); err != nil || len(u) != 0 {
		t.Fatalf("uses of a deleted dashboard: %v %v", u, err)
	}

	refused := errors.New("refused")
	var seen Held
	if _, err := s.Undelete(ctx, id, 30, func(h Held) error { seen = h; return refused }); !errors.Is(err, refused) {
		t.Fatalf("an undelete the check refuses: %v", err)
	}
	if want := (Held{Owner: "u1", Visibility: Shared, Cluster: "c1", Folder: "team-a", Name: "web", Version: 1, EditAccess: EditInherit, Lists: []Folder{}, Release: new(bool)}); !reflect.DeepEqual(seen, want) {
		t.Fatalf("the check saw %+v, want %+v", seen, want)
	}
	if _, err := s.Get(ctx, id); !errors.Is(err, ErrNotFound) {
		t.Fatalf("a refused undelete brought it back: %v", err)
	}

	got, err := s.Undelete(ctx, id, 30, func(Held) error { return nil })
	if err != nil || got.Doc.Metadata.ID != id || got.Doc.Metadata.Version != 1 || got.Owner != "u1" || got.Visibility != Shared {
		t.Fatalf("undelete = %+v %v", got, err)
	}
	if again, err := s.Get(ctx, id); err != nil || again.Doc.Spec.Panels["p1"].Library == nil {
		t.Fatalf("get after = %+v %v", again, err)
	}
	if u, err := s.LibraryUses(ctx, lib.ID); err != nil || len(u) != 1 {
		t.Fatalf("uses after an undelete: %v %v", u, err)
	}
	if got := keptVersions(t, s, id); len(got) != 1 {
		t.Fatalf("versions after an undelete = %v", got)
	}
	if notes, _, err := s.AnnotationList(ctx, AnnotationQuery{DashboardID: id}); err != nil || len(notes) != 1 || notes[0].Text != "kept through the trash" {
		t.Fatalf("notes after an undelete = %+v %v", notes, err)
	}
	if _, err := s.Undelete(ctx, id, 30, nil); !errors.Is(err, ErrNotFound) {
		t.Fatalf("a dashboard not deleted: %v", err)
	}
	if _, err := s.Undelete(ctx, "not-a-uuid", 30, nil); !errors.Is(err, ErrNotFound) {
		t.Fatalf("a bad id: %v", err)
	}
}

func TestPostgres_AnUndeleteMeetsATakenNameAGoneLibraryPanelAndThePastDays(t *testing.T) {
	ctx := context.Background()
	s := PG{Pool: freshMigratedDatabase(t)}
	d := create(t, s, testDoc("web", "team-a"), "u1", Shared)
	id := d.Doc.Metadata.ID
	if err := s.Delete(ctx, id, nil); err != nil {
		t.Fatal(err)
	}
	other := create(t, s, testDoc("web", "team-a"), "u1", Shared)
	if _, err := s.Undelete(ctx, id, 30, nil); !errors.Is(err, ErrNameTaken) {
		t.Fatalf("a name taken: %v", err)
	}
	if l, _, _ := s.TrashList(ctx, TrashQuery{Viewer: "u1", Clusters: Clusters{Every: true}, KeepDays: 30}); len(l) != 1 {
		t.Fatalf("the trash after the refusal: %+v", l)
	}
	if err := s.Delete(ctx, other.Doc.Metadata.ID, nil); err != nil {
		t.Fatal(err)
	}
	if _, err := s.Undelete(ctx, id, 30, nil); err != nil {
		t.Fatalf("the name is free again: %v", err)
	}

	lib := newLibrary(t, s, "cpu", "uid-cpu")
	linked := create(t, s, linkedTestDoc("linked", map[string]string{"p1": lib.ID}), "u1", Shared).Doc.Metadata.ID
	if err := s.Delete(ctx, linked, nil); err != nil {
		t.Fatal(err)
	}
	if err := s.LibraryDelete(ctx, lib.ID, nil); err != nil {
		t.Fatal(err)
	}
	if _, err := s.Undelete(ctx, linked, 30, nil); !errors.Is(err, ErrLibraryMissing) {
		t.Fatalf("a library panel gone: %v", err)
	}
	if _, err := s.Get(ctx, linked); !errors.Is(err, ErrNotFound) {
		t.Fatalf("the refusal brought it back: %v", err)
	}

	ageDelete(t, s, linked, 31)
	// the other dashboard deleted above is still inside its days: only the aged one is left out of the list
	listed := func(keep int) bool {
		l, _, err := s.TrashList(ctx, TrashQuery{Viewer: "u1", Clusters: Clusters{Every: true}, KeepDays: keep})
		if err != nil {
			t.Fatal(err)
		}
		for _, e := range l {
			if e.ID == linked {
				return true
			}
		}
		return false
	}
	if listed(30) {
		t.Fatal("a dashboard past its days is listed")
	}
	if !listed(60) {
		t.Fatal("a longer keep does not list it")
	}
	if _, err := s.Undelete(ctx, linked, 30, nil); !errors.Is(err, ErrNotFound) {
		t.Fatalf("a dashboard past its days: %v", err)
	}
}

func TestPostgres_ThePurgeRemovesOnlyWhatIsPastItsDaysAtMostTheLimit(t *testing.T) {
	ctx := context.Background()
	s := PG{Pool: freshMigratedDatabase(t)}
	var ids []string
	for _, name := range []string{"a", "b", "c", "fresh", "live"} {
		ids = append(ids, create(t, s, testDoc(name, "team-a"), "u1", Shared).Doc.Metadata.ID)
	}
	if _, err := s.AnnotationCreate(ctx, note(ids[0], "goes with it", time.Now()), nil); err != nil {
		t.Fatal(err)
	}
	for _, id := range ids[:4] {
		if err := s.Delete(ctx, id, nil); err != nil {
			t.Fatal(err)
		}
	}
	for _, id := range ids[:3] {
		ageDelete(t, s, id, 40)
	}
	if n, err := s.TrashPurge(ctx, 30, 2); err != nil || n != 2 {
		t.Fatalf("purge with limit 2 = %d %v", n, err)
	}
	if n, err := s.TrashPurge(ctx, 30, 50); err != nil || n != 1 {
		t.Fatalf("purge of the rest = %d %v", n, err)
	}
	if n, err := s.TrashPurge(ctx, 30, 50); err != nil || n != 0 {
		t.Fatalf("purge with nothing left = %d %v", n, err)
	}
	if n, err := s.TrashPurge(ctx, 30, 0); err != nil || n != 0 {
		t.Fatalf("purge with no limit = %d %v", n, err)
	}
	var left int
	if err := s.Pool.QueryRow(ctx, `SELECT count(*) FROM dash_dashboards`).Scan(&left); err != nil || left != 2 {
		t.Fatalf("rows left = %d %v", left, err)
	}
	var notes int
	if err := s.Pool.QueryRow(ctx, `SELECT count(*) FROM dash_annotations`).Scan(&notes); err != nil || notes != 0 {
		t.Fatalf("notes left after the purge = %d %v, they go with their dashboard", notes, err)
	}
	var versions int
	if err := s.Pool.QueryRow(ctx, `SELECT count(*) FROM dash_versions`).Scan(&versions); err != nil || versions != 2 {
		t.Fatalf("version rows left = %d %v, the purged dashboards' go with them", versions, err)
	}
	if _, err := s.Get(ctx, ids[4]); err != nil {
		t.Fatalf("the live dashboard: %v", err)
	}
	if l, _, _ := s.TrashList(ctx, TrashQuery{Viewer: "u1", Clusters: Clusters{Every: true}, KeepDays: 30}); len(l) != 1 || l[0].ID != ids[3] {
		t.Fatalf("the trash after the purge: %+v", l)
	}
}
