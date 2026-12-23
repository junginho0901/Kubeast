package store

import (
	"context"
	"errors"
	"testing"

	"github.com/google/uuid"
)

func newPlaylist(name string, ids ...string) Playlist {
	return Playlist{ID: uuid.NewString(), Name: name, Cluster: "c1", Owner: "u1", Visibility: Shared, IntervalSeconds: 45, ItemIDs: ids}
}

func TestPostgres_APlaylistKeepsItsDashboardsInOrderAndMarksTheOnesDeleted(t *testing.T) {
	s := PG{Pool: freshMigratedDatabase(t)}
	ctx := context.Background()
	a := create(t, s, testDoc("a", "team-a"), "u1", Shared).Doc.Metadata.ID
	b := create(t, s, testDoc("b", "team-a"), "u1", Shared).Doc.Metadata.ID
	c := create(t, s, testDoc("c", "team-a"), "u1", Shared).Doc.Metadata.ID

	p, err := s.PlaylistCreate(ctx, newPlaylist("wall", c, a, b, a))
	if err != nil || p.Version != 1 || len(p.Items) != 4 || p.Items[0].DashboardID != c || p.Items[3].DashboardID != a {
		t.Fatalf("create = %+v %v", p, err)
	}
	got, err := s.PlaylistGet(ctx, p.ID)
	if err != nil || len(got.Items) != 4 || got.IntervalSeconds != 45 || got.Items[1].Title == "" {
		t.Fatalf("get = %+v %v", got, err)
	}
	// a dashboard deleted since is left out and counted
	if err := s.Delete(ctx, b, nil); err != nil {
		t.Fatal(err)
	}
	got, _ = s.PlaylistGet(ctx, p.ID)
	if len(got.Items) == 3 && got.Gone == 1 && got.Items[0].DashboardID == c && got.Items[2].DashboardID == a {
		// as it should be
	} else {
		t.Fatalf("after a delete = %+v", got)
	}
	// the list counts every row, and finds by name
	list, more, err := s.PlaylistList(ctx, PlaylistListQuery{Viewer: "u2", Clusters: Clusters{Every: true}, Text: "WA", Limit: 10})
	if err != nil || more || len(list) != 1 || list[0].Items != 4 {
		t.Fatalf("list = %+v %v %v", list, more, err)
	}
	// private ones are their owner's, and a cluster not read is left out
	priv := newPlaylist("mine", a)
	priv.Visibility = Private
	if _, err := s.PlaylistCreate(ctx, priv); err != nil {
		t.Fatal(err)
	}
	if list, _, _ = s.PlaylistList(ctx, PlaylistListQuery{Viewer: "u2", Clusters: Clusters{Every: true}, Limit: 10}); len(list) != 1 {
		t.Fatalf("other's list = %+v", list)
	}
	if list, _, _ = s.PlaylistList(ctx, PlaylistListQuery{Viewer: "u1", Clusters: Clusters{Only: []string{"c2"}}, Limit: 10}); len(list) != 0 {
		t.Fatalf("list of c2 = %+v", list)
	}
}

func TestPostgres_APlaylistUpdateIsGuardedByVersionNameAndItsDashboards(t *testing.T) {
	s := PG{Pool: freshMigratedDatabase(t)}
	ctx := context.Background()
	a := create(t, s, testDoc("a", "team-a"), "u1", Shared).Doc.Metadata.ID
	b := create(t, s, testDoc("b", "team-a"), "u1", Shared).Doc.Metadata.ID
	p, err := s.PlaylistCreate(ctx, newPlaylist("one", a))
	if err != nil {
		t.Fatal(err)
	}
	if _, err := s.PlaylistCreate(ctx, newPlaylist("one")); !errors.Is(err, ErrPlaylistNameTaken) {
		t.Fatalf("same name of the same owner = %v", err)
	}
	if _, err := s.PlaylistCreate(ctx, newPlaylist("ghost", a, uuid.NewString())); !errors.Is(err, ErrPlaylistItemGone) {
		t.Fatalf("a dashboard that is not there = %v", err)
	}
	if _, err := s.PlaylistGet(ctx, "x"); !errors.Is(err, ErrNotFound) {
		t.Fatalf("get of a bad id = %v", err)
	}
	var seen Held
	next := p
	next.ItemIDs, next.Name, next.IntervalSeconds, next.Visibility, next.Cluster = []string{b, a}, "one", 90, Shared, "c1"
	up, err := s.PlaylistUpdate(ctx, p.ID, 1, next, func(h Held) error { seen = h; return nil })
	if err != nil || up.Version != 2 || len(up.Items) != 2 || up.Items[0].DashboardID != b || up.IntervalSeconds != 90 {
		t.Fatalf("update = %+v %v", up, err)
	}
	if seen.Owner != "u1" || seen.Cluster != "c1" || seen.Version != 1 || seen.Visibility != Shared {
		t.Fatalf("the check saw %+v", seen)
	}
	var conflict *VersionConflict
	if _, err := s.PlaylistUpdate(ctx, p.ID, 1, next, nil); !errors.As(err, &conflict) || conflict.Current != 2 {
		t.Fatalf("stale update = %v", err)
	}
	refused := errors.New("refused")
	if _, err := s.PlaylistUpdate(ctx, p.ID, 2, next, func(Held) error { return refused }); !errors.Is(err, refused) {
		t.Fatalf("a check that refuses = %v", err)
	}
	after, _ := s.PlaylistGet(ctx, p.ID)
	if after.Version != 2 || len(after.Items) != 2 {
		t.Fatalf("a refused update changed the playlist: %+v", after)
	}
	// an update that fails on its dashboards leaves the earlier ones
	bad := next
	bad.ItemIDs = []string{a, uuid.NewString()}
	if _, err := s.PlaylistUpdate(ctx, p.ID, 2, bad, nil); !errors.Is(err, ErrPlaylistItemGone) {
		t.Fatalf("update to a missing dashboard = %v", err)
	}
	after, _ = s.PlaylistGet(ctx, p.ID)
	if after.Version != 2 || len(after.Items) != 2 || after.Items[0].DashboardID != b {
		t.Fatalf("a failed update changed the playlist: %+v", after)
	}
	// the delete removes the playlist and its rows, and the dashboards stay
	if _, err := s.PlaylistDelete(ctx, p.ID, func(Held) error { return refused }); !errors.Is(err, refused) {
		t.Fatalf("a delete a check refuses = %v", err)
	}
	if _, err := s.PlaylistDelete(ctx, p.ID, nil); err != nil {
		t.Fatal(err)
	}
	var left int
	if err := s.Pool.QueryRow(ctx, `SELECT count(*) FROM dash_playlist_items WHERE playlist_id = $1`, p.ID).Scan(&left); err != nil || left != 0 {
		t.Fatalf("items left = %d %v", left, err)
	}
	if _, err := s.Get(ctx, a); err != nil {
		t.Fatalf("the dashboard went with the playlist: %v", err)
	}
	if _, err := s.PlaylistDelete(ctx, p.ID, nil); !errors.Is(err, ErrNotFound) {
		t.Fatalf("second delete = %v", err)
	}
}
