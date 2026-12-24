package store

import (
	"context"
	"errors"
	"slices"
	"sync"
	"testing"

	"github.com/google/uuid"

	"github.com/junginho0901/kubeast/services/dashboards-service-go/internal/model"
)

func newLibrary(t *testing.T, s PG, name, uid string) LibraryPanel {
	t.Helper()
	l, err := s.LibraryCreate(context.Background(), LibraryPanel{ID: uuid.NewString(), UID: uid, Name: name, Cluster: "c1", Owner: "u1",
		Visibility: Shared, Panel: model.Panel{Title: "CPU", Kind: "timeseries", Queries: []model.Query{{RefID: "A", Store: model.StorePrometheus, Expr: "up"}}}})
	if err != nil {
		t.Fatalf("create library panel %s: %v", name, err)
	}
	return l
}

func linkedTestDoc(name string, libs map[string]string) model.Dashboard {
	d := testDoc(name, "team-a")
	for key, id := range libs {
		d.Spec.Panels[key] = model.Panel{Kind: "timeseries", Library: &model.LibraryRef{ID: id}}
		d.Spec.Layout.Items = append(d.Spec.Layout.Items, model.LayoutItem{Panel: key, X: 12, Y: 8 * len(d.Spec.Layout.Items), W: 12, H: 8})
	}
	return d
}

func TestPostgres_ALibraryPanelKeepsItsUsesWithTheDashboardsSavesAndDeletes(t *testing.T) {
	s := PG{Pool: freshMigratedDatabase(t)}
	ctx := context.Background()
	a, b := newLibrary(t, s, "a", "uid-a"), newLibrary(t, s, "b", "")
	d1 := create(t, s, linkedTestDoc("one", map[string]string{"pa": a.ID, "pa2": a.ID, "pb": b.ID}), "u1", Shared)
	d2 := create(t, s, linkedTestDoc("two", map[string]string{"pa": a.ID}), "u1", Shared)

	// uses count dashboards, not panels; all of them come in the one read a dashboard's read makes
	many, err := s.LibraryMany(ctx, []string{a.ID, b.ID, uuid.NewString(), "not-a-uuid"}, nil)
	if err != nil {
		t.Fatal(err)
	}
	if len(many) != 2 || many[a.ID].Uses != 2 || many[b.ID].Uses != 1 || many[a.ID].Panel.Queries[0].Expr != "up" {
		t.Fatalf("LibraryMany = %+v", many)
	}
	// a read that looks at each row gets them as ids names them, with the kind and the stored content
	for _, ids := range [][]string{{a.ID, b.ID}, {b.ID, a.ID}} {
		var seen []string
		if _, err := s.LibraryMany(ctx, ids, func(p *LibraryPanel, content []byte) error {
			if p.Panel.Kind == "" || len(p.Panel.Queries) != 0 || len(content) == 0 {
				t.Fatalf("row = %+v", p.Panel)
			}
			seen = append(seen, p.ID)
			return nil
		}); err != nil || !slices.Equal(seen, ids) {
			t.Fatalf("rows of %v came as %v (%v)", ids, seen, err)
		}
	}
	byUID, err := s.LibraryByUID(ctx, []string{"uid-a", "none"}, nil)
	if err != nil || len(byUID) != 1 || byUID["uid-a"].ID != a.ID {
		t.Fatalf("LibraryByUID = %+v %v", byUID, err)
	}
	uses, _ := s.LibraryUses(ctx, a.ID)
	if len(uses) != 3 || uses[0].Title != "Web one" {
		t.Fatalf("uses = %+v", uses)
	}

	// a library panel in use is not deleted; its content change keeps the uses
	if err := s.LibraryDelete(ctx, a.ID, nil); err == nil {
		t.Fatal("deleted a library panel in use")
	} else if inUse := (*LibraryInUse)(nil); !errors.As(err, &inUse) || inUse.Uses != 2 {
		t.Fatalf("delete error = %v, want in use by 2", err)
	}
	moved := a
	moved.Panel.Queries[0].Expr = "up2"
	var heldUID string
	refused := errors.New("seen")
	if _, err := s.LibraryUpdate(ctx, a.ID, 1, moved, func(h Held) error { heldUID = h.UID; return refused }); !errors.Is(err, refused) || heldUID != a.UID || a.UID == "" {
		t.Fatalf("the held row's uid = %q, the panel's %q: %v", heldUID, a.UID, err)
	}
	got, err := s.LibraryUpdate(ctx, a.ID, 1, moved, nil)
	if err != nil || got.Version != 2 || got.Uses != 2 || got.Panel.Queries[0].Expr != "up2" {
		t.Fatalf("update = %+v %v", got, err)
	}
	if _, err := s.LibraryUpdate(ctx, a.ID, 1, moved, nil); err == nil {
		t.Fatal("a stale update was stored")
	} else if c := (*VersionConflict)(nil); !errors.As(err, &c) || c.Current != 2 {
		t.Fatalf("stale update error = %v", err)
	}

	// a save that drops the links drops the uses; a dashboard's delete drops them too
	doc := d1.Doc
	delete(doc.Spec.Panels, "pa")
	delete(doc.Spec.Panels, "pa2")
	doc.Spec.Layout.Items = doc.Spec.Layout.Items[:2]
	doc.Spec.Layout.Items[1].Panel = "pb"
	if _, err := s.Update(ctx, d1.Doc.Metadata.ID, 1, doc, Shared, "u1", "unlink", keepAll, nil); err != nil {
		t.Fatal(err)
	}
	if g, _ := s.LibraryGet(ctx, a.ID); g.Uses != 1 {
		t.Fatalf("after the unlink a has %d uses, want 1", g.Uses)
	}
	if err := s.Delete(ctx, d2.Doc.Metadata.ID, nil); err != nil {
		t.Fatal(err)
	}
	if g, _ := s.LibraryGet(ctx, a.ID); g.Uses != 0 {
		t.Fatalf("after the dashboard's delete a has %d uses, want 0", g.Uses)
	}
	if err := s.LibraryDelete(ctx, a.ID, nil); err != nil {
		t.Fatalf("delete of an unused one: %v", err)
	}
	if _, err := s.LibraryGet(ctx, a.ID); !errors.Is(err, ErrNotFound) {
		t.Fatalf("get of the deleted one = %v", err)
	}
	// its name and uid are free again, and no save links to it
	if _, err := s.LibraryCreate(ctx, LibraryPanel{ID: uuid.NewString(), UID: "uid-a", Name: "a", Cluster: "c1", Owner: "u1", Visibility: Shared,
		Panel: model.Panel{Kind: "stat"}}); err != nil {
		t.Fatalf("recreate: %v", err)
	}
	_, err = s.Create(ctx, Dashboard{Doc: linkedTestDoc("three", map[string]string{"p": a.ID}), Owner: "u1", Visibility: Shared}, "x", keepAll)
	if !errors.Is(err, ErrLibraryMissing) {
		t.Fatalf("a dashboard linked to a deleted library panel = %v, want ErrLibraryMissing", err)
	}
	if rows, _, err := s.List(ctx, ListQuery{Viewer: "u1", Clusters: Clusters{Every: true}, Limit: 10}); err != nil || len(rows) != 1 {
		t.Fatalf("the refused create left a dashboard behind: %d %v", len(rows), err)
	}
}

func TestPostgres_ALibraryNameAndUIDAreUnique(t *testing.T) {
	s := PG{Pool: freshMigratedDatabase(t)}
	ctx := context.Background()
	newLibrary(t, s, "a", "uid-a")
	mk := func(owner, name, uid string) error {
		_, err := s.LibraryCreate(ctx, LibraryPanel{ID: uuid.NewString(), UID: uid, Name: name, Cluster: "c1", Owner: owner, Visibility: Shared, Panel: model.Panel{Kind: "stat"}})
		return err
	}
	if err := mk("u1", "a", ""); !errors.Is(err, ErrLibraryNameTaken) {
		t.Fatalf("same owner, folder and name = %v", err)
	}
	if err := mk("u2", "a", ""); err != nil {
		t.Fatalf("another owner's same name = %v", err)
	}
	if err := mk("u2", "other", "uid-a"); !errors.Is(err, ErrLibraryUIDTaken) {
		t.Fatalf("same uid = %v", err)
	}
	if rows, more, err := s.LibraryList(ctx, LibraryListQuery{Viewer: "u3", Clusters: Clusters{Only: []string{"c1"}}, Text: "A", Limit: 1}); err != nil ||
		len(rows) != 1 || !more {
		t.Fatalf("list = %+v more %v %v", rows, more, err)
	}
	if rows, more, err := s.LibraryList(ctx, LibraryListQuery{Viewer: "u3", Clusters: Clusters{Only: []string{"c1"}}, Text: "A", Kind: "stat", Limit: 5}); err != nil ||
		len(rows) != 1 || more || rows[0].Owner != "u2" {
		t.Fatalf("list by kind = %+v more %v %v", rows, more, err)
	}
}

// A dashboard saved while its library panel is being deleted ends with one of the two refused, never a use of a deleted
// panel (the row is locked FOR SHARE by the save and FOR UPDATE by the delete).
func TestPostgres_ASaveRacingTheDeleteOfItsLibraryPanelNeverLinksADeletedOne(t *testing.T) {
	s := PG{Pool: freshMigratedDatabase(t)}
	ctx := context.Background()
	for i := 0; i < 20; i++ {
		l := newLibrary(t, s, "race"+uuid.NewString()[:8], "")
		var wg sync.WaitGroup
		var saveErr, delErr error
		wg.Add(2)
		go func() {
			defer wg.Done()
			_, saveErr = s.Create(ctx, Dashboard{Doc: linkedTestDoc("r"+uuid.NewString()[:8], map[string]string{"p": l.ID}), Owner: "u1", Visibility: Shared}, "x", keepAll)
		}()
		go func() {
			defer wg.Done()
			delErr = s.LibraryDelete(ctx, l.ID, nil)
		}()
		wg.Wait()
		var n int
		if err := s.Pool.QueryRow(ctx, `SELECT count(*) FROM dash_library_panel_uses u JOIN dash_library_panels p ON p.id = u.library_panel_id
			WHERE p.id = $1 AND p.deleted_at IS NOT NULL`, l.ID).Scan(&n); err != nil {
			t.Fatal(err)
		}
		if n != 0 || (saveErr == nil && delErr == nil) {
			t.Fatalf("round %d: %d uses of a deleted library panel; save %v, delete %v", i, n, saveErr, delErr)
		}
	}
}
