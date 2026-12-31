package store

import (
	"context"
	"errors"
	"testing"
	"time"

	"github.com/google/uuid"
)

// edit_access (migration 00072) comes with every read of a row, the teams of a team one with it, and the lists keep a
// view-only dashboard of a team or a deleted one to its owner and the clusters' administrators.
func TestPostgres_EditAccessIsReadWithEveryRow(t *testing.T) {
	ctx := context.Background()
	s := PG{Pool: freshMigratedDatabase(t)}
	if _, err := s.Pool.Exec(ctx, `INSERT INTO organizations (type, name) VALUES ('team', 'infra')`); err != nil {
		t.Fatal(err)
	}
	infra := teamIDOf(t, s, "infra")
	d, err := s.Create(ctx, Dashboard{Doc: testDoc("web", "a"), Owner: "u1", Visibility: Team, Teams: []TeamRef{{ID: infra}}}, "", keepAll)
	if err != nil || d.EditAccess != EditInherit {
		t.Fatalf("create = %q %v", d.EditAccess, err)
	}
	id := d.Doc.Metadata.ID
	every := Clusters{Every: true}
	listed := func(q ListQuery) int {
		q.Clusters, q.Limit, q.ByTeam = every, 10, true
		rows, _, err := s.List(ctx, q)
		if err != nil {
			t.Fatal(err)
		}
		return len(rows)
	}
	admin := ListQuery{Viewer: "boss", Manage: every}
	stars := admin
	stars.StarsFirst = true
	if listed(admin) != 0 || listed(stars) != 0 {
		t.Fatal("an inherit team dashboard is listed to an administrator of no team of it")
	}
	d, err = s.UpdateWithAccess(ctx, id, 1, d.Doc, Team, EditOwner, "u1", "", keepAll, nil, []int{infra}, true)
	if err != nil || d.EditAccess != EditOwner {
		t.Fatalf("close = %q %v", d.EditAccess, err)
	}
	if listed(admin) != 1 || listed(stars) != 1 || listed(ListQuery{Viewer: "boss"}) != 0 {
		t.Fatal("a view-only team dashboard is its cluster's administrator's to list, and no other's")
	}
	// the administrator's clusters may be named or all but some
	for name, c := range map[string]struct {
		manage Clusters
		want   int
	}{
		"only c1": {Clusters{Only: []string{"c1"}}, 1}, "only c2": {Clusters{Only: []string{"c2"}}, 0},
		"every but c1": {Clusters{Every: true, Except: []string{"c1"}}, 0}, "every but c2": {Clusters{Every: true, Except: []string{"c2"}}, 1},
	} {
		if got := listed(ListQuery{Viewer: "boss", Manage: c.manage}); got != c.want {
			t.Errorf("listed to an administrator of %s: %d, want %d", name, got, c.want)
		}
	}
	// a save that names no edit_access keeps it
	if d, err = s.Update(ctx, id, 2, d.Doc, Team, "u1", "", keepAll, nil); err != nil || d.EditAccess != EditOwner || len(d.Teams) != 1 {
		t.Fatalf("update = %q %v %v", d.EditAccess, d.Teams, err)
	}
	check := func(where, access string, teams []TeamRef) {
		t.Helper()
		if access != EditOwner || len(teams) != 1 || teams[0].Name != "infra" {
			t.Errorf("%s reads edit_access %q and teams %v", where, access, teams)
		}
	}
	got, err := s.Get(ctx, id)
	if err != nil {
		t.Fatal(err)
	}
	check("Get", got.EditAccess, got.Teams)
	head, err := s.Head(ctx, id)
	if err != nil {
		t.Fatal(err)
	}
	check("Head", head.EditAccess, head.Teams)
	rows, _, _ := s.List(ctx, ListQuery{Viewer: "u1", Clusters: every, Limit: 10})
	check("List", rows[0].EditAccess, rows[0].Teams)
	if err := s.RecentTouch(ctx, "u1", id); err != nil {
		t.Fatal(err)
	}
	recent, err := s.RecentList(ctx, "u1")
	if err != nil || len(recent) != 1 {
		t.Fatalf("recent = %v %v", recent, err)
	}
	check("RecentList", recent[0].EditAccess, recent[0].Teams)
	heads, err := s.PlaylistHeads(ctx, []string{id})
	if err != nil {
		t.Fatal(err)
	}
	check("PlaylistHeads", heads[id].EditAccess, heads[id].Teams)
	list, err := s.PlaylistCreate(ctx, Playlist{ID: uuid.NewString(), Name: "p", Cluster: "c1", Owner: "u1", Visibility: Shared, IntervalSeconds: 30, ItemIDs: []string{id}})
	if err != nil {
		t.Fatal(err)
	}
	if list, err = s.PlaylistGet(ctx, list.ID); err != nil || len(list.Items) != 1 {
		t.Fatalf("playlist = %+v %v", list, err)
	}
	check("PlaylistGet", list.Items[0].EditAccess, list.Items[0].Teams)
	refused := errors.New("refused")
	var held Held
	look := func(h Held) error { held = h; return refused }
	if err := s.Delete(ctx, id, look); !errors.Is(err, refused) {
		t.Fatal(err)
	}
	check("hold", held.EditAccess, held.Teams)
	if err := s.Delete(ctx, id, nil); err != nil {
		t.Fatal(err)
	}
	if _, err := s.Undelete(ctx, id, 30, look); !errors.Is(err, refused) {
		t.Fatal(err)
	}
	check("holdTrashed", held.EditAccess, held.Teams)
	// teams is set for a team dashboard alone; a shared one of the trash has none to compare
	trash := func(q TrashQuery) int {
		q.Clusters, q.KeepDays = every, 30
		l, _, err := s.TrashList(ctx, q)
		if err != nil {
			t.Fatal(err)
		}
		if len(l) == 1 && l[0].Visibility == Team {
			check("TrashList", l[0].EditAccess, l[0].Teams)
		}
		return len(l)
	}
	if trash(TrashQuery{Viewer: "u1", ByTeam: true}) != 1 || trash(TrashQuery{Viewer: "boss", Manage: every, ByTeam: true}) != 1 ||
		trash(TrashQuery{Viewer: "boss", ByTeam: true}) != 0 || trash(TrashQuery{Viewer: "boss", Manage: every}) != 0 {
		t.Error("the trash of a view-only team dashboard")
	}
	if trash(TrashQuery{Viewer: "boss", Manage: Clusters{Only: []string{"c1"}}, ByTeam: true}) != 1 ||
		trash(TrashQuery{Viewer: "boss", Manage: Clusters{Only: []string{"c2"}}, ByTeam: true}) != 0 ||
		trash(TrashQuery{Viewer: "boss", Manage: Clusters{Every: true, Except: []string{"c1"}}, ByTeam: true}) != 0 {
		t.Error("the trash of a view-only team dashboard by the administrator's clusters")
	}
	if back, err := s.Undelete(ctx, id, 30, nil); err != nil || back.EditAccess != EditOwner {
		t.Fatalf("undelete = %q %v", back.EditAccess, err)
	}
	// a shared, view-only one that is deleted is in no other writer's trash
	shared := create(t, s, testDoc("shared", "a"), "u1", Shared)
	if _, err := s.Pool.Exec(ctx, `UPDATE dash_dashboards SET edit_access = 'owner' WHERE id = $1`, shared.Doc.Metadata.ID); err != nil {
		t.Fatal(err)
	}
	if err := s.Delete(ctx, shared.Doc.Metadata.ID, nil); err != nil {
		t.Fatal(err)
	}
	if trash(TrashQuery{Viewer: "u2"}) != 0 || trash(TrashQuery{Viewer: "u2", Manage: every}) != 1 {
		t.Error("the trash of a view-only shared dashboard")
	}
	if _, err := s.Pool.Exec(ctx, `UPDATE dash_dashboards SET edit_access = 'anyone'`); err == nil {
		t.Error("the column takes a value that is neither")
	}
}

// A write that waits for the owner's closing reads the closed row, not the one there was when it began.
func TestPostgres_TheHeldRowIsTheOneAfterTheWait(t *testing.T) {
	ctx := context.Background()
	s := PG{Pool: freshMigratedDatabase(t)}
	d := create(t, s, testDoc("web", "a"), "u1", Shared)
	id := d.Doc.Metadata.ID
	tx, err := s.Pool.Begin(ctx)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = tx.Rollback(ctx) }()
	if _, err := tx.Exec(ctx, `UPDATE dash_dashboards SET edit_access = 'owner' WHERE id = $1`, id); err != nil {
		t.Fatal(err)
	}
	refused := errors.New("view only")
	done := make(chan error, 1)
	go func() {
		done <- s.Delete(ctx, id, func(h Held) error {
			if h.EditAccess != EditInherit {
				return refused
			}
			return nil
		})
	}()
	select {
	case err := <-done:
		t.Fatalf("the delete did not wait for the row: %v", err)
	case <-time.After(500 * time.Millisecond):
	}
	if err := tx.Commit(ctx); err != nil {
		t.Fatal(err)
	}
	if err := <-done; !errors.Is(err, refused) {
		t.Fatalf("delete = %v, want the refusal of the row as it is now", err)
	}
}

// The teams of a held team row are those there are after the wait for it.
func TestPostgres_TheHeldRowsTeamsAreThoseAfterTheWait(t *testing.T) {
	ctx := context.Background()
	s := PG{Pool: freshMigratedDatabase(t)}
	if _, err := s.Pool.Exec(ctx, `INSERT INTO organizations (type, name) VALUES ('team', 'infra'), ('team', 'data')`); err != nil {
		t.Fatal(err)
	}
	d, err := s.Create(ctx, Dashboard{Doc: testDoc("web", "a"), Owner: "u1", Visibility: Team, Teams: []TeamRef{{ID: teamIDOf(t, s, "infra")}}}, "", keepAll)
	if err != nil {
		t.Fatal(err)
	}
	id := d.Doc.Metadata.ID
	tx, err := s.Pool.Begin(ctx)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = tx.Rollback(ctx) }()
	if _, err := tx.Exec(ctx, `UPDATE dash_dashboards SET edit_access = 'owner' WHERE id = $1`, id); err != nil {
		t.Fatal(err)
	}
	if _, err := tx.Exec(ctx, `UPDATE dash_dashboard_teams SET team_id = $2 WHERE dashboard_id = $1`, id, teamIDOf(t, s, "data")); err != nil {
		t.Fatal(err)
	}
	seen := errors.New("seen")
	var held Held
	done := make(chan error, 1)
	go func() {
		done <- s.Delete(ctx, id, func(h Held) error {
			held = h
			return seen
		})
	}()
	select {
	case err := <-done:
		t.Fatalf("the delete did not wait for the row: %v", err)
	case <-time.After(500 * time.Millisecond):
	}
	if err := tx.Commit(ctx); err != nil {
		t.Fatal(err)
	}
	if err := <-done; !errors.Is(err, seen) {
		t.Fatalf("delete = %v", err)
	}
	if len(held.Teams) != 1 || held.Teams[0].Name != "data" {
		t.Errorf("the held row's teams = %v, want those after the wait", held.Teams)
	}
}
