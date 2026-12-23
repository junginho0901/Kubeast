package store

import (
	"context"
	"errors"
	"fmt"
	"slices"
	"testing"
	"time"

	"github.com/google/uuid"
)

func sharedClusters() Clusters { return Clusters{Every: true} }

func ids(rows []Summary) []string {
	var out []string
	for _, r := range rows {
		out = append(out, r.ID)
	}
	return out
}

// A person's stars narrow the list, put their dashboards first with the cursor of that order, and are theirs alone.
func TestPostgres_StarsNarrowAndOrderTheListForTheirPersonAlone(t *testing.T) {
	ctx := context.Background()
	s := PG{Pool: freshMigratedDatabase(t)}
	var all []string
	for i := 0; i < 7; i++ {
		d := create(t, s, testDoc(fmt.Sprintf("d%d", i), "team-a"), []string{"u1", "u2"}[i%2], Shared)
		all = append(all, d.Doc.Metadata.ID)
		// the later the dashboard, the older its change: the plain order is all[0] first
		if _, err := s.Pool.Exec(ctx, `UPDATE dash_dashboards SET updated_at = $2 WHERE id = $1`, d.Doc.Metadata.ID, time.Date(2026, 1, 1, 0, 0, 0, 0, time.UTC).Add(-time.Duration(i)*time.Hour)); err != nil {
			t.Fatal(err)
		}
	}
	for _, i := range []int{2, 5, 6} {
		if err := s.StarSet(ctx, "u1", all[i]); err != nil {
			t.Fatal(err)
		}
	}
	if err := s.StarSet(ctx, "u2", all[0]); err != nil {
		t.Fatal(err)
	}
	q := ListQuery{Viewer: "u1", Clusters: sharedClusters(), Limit: 100}

	plain, _, err := s.List(ctx, q)
	if err != nil || !slices.Equal(ids(plain), all) {
		t.Fatalf("plain = %v %v", ids(plain), err)
	}
	for _, r := range plain {
		if r.Starred {
			t.Fatalf("a plain list tells the marks: %+v", r)
		}
	}
	only := q
	only.Starred = true
	got, _, err := s.List(ctx, only)
	if err != nil || !slices.Equal(ids(got), []string{all[2], all[5], all[6]}) || !got[0].Starred {
		t.Fatalf("starred = %v %v", ids(got), err)
	}
	// another person's stars are not these
	other := only
	other.Viewer = "u2"
	if got, _, _ := s.List(ctx, other); !slices.Equal(ids(got), []string{all[0]}) {
		t.Fatalf("u2's starred = %v", ids(got))
	}
	byAuthor := q
	byAuthor.Author = "u2"
	if got, _, _ := s.List(ctx, byAuthor); !slices.Equal(ids(got), []string{all[1], all[3], all[5]}) {
		t.Fatalf("by author = %v", ids(got))
	}
	both := only
	both.Author = "u2"
	if got, _, _ := s.List(ctx, both); !slices.Equal(ids(got), []string{all[5]}) {
		t.Fatalf("starred by author = %v", ids(got))
	}

	// stars first, paged by 2 to the end: the stars (newest first), then the rest, each exactly once
	first := q
	first.StarsFirst = true
	first.Limit = 2
	want := []string{all[2], all[5], all[6], all[0], all[1], all[3], all[4]}
	if got := listAll(t, s, first); !slices.Equal(got, want) {
		t.Fatalf("stars first = %v, want %v", got, want)
	}
	page, next, err := s.List(ctx, first)
	if err != nil || !page[0].Starred || !page[1].Starred || next == "" {
		t.Fatalf("first page = %+v %q %v", page, next, err)
	}
	// a cursor of one order is no cursor of the other
	plainPage, plainNext, _ := s.List(ctx, ListQuery{Viewer: "u1", Clusters: sharedClusters(), Limit: 2})
	if len(plainPage) != 2 || plainNext == "" {
		t.Fatal("no plain page")
	}
	first.After = plainNext
	if _, _, err := s.List(ctx, first); !errors.Is(err, ErrBadCursor) {
		t.Fatalf("a plain cursor in the stars-first list = %v", err)
	}
	plain2 := q
	plain2.After = next
	if _, _, err := s.List(ctx, plain2); !errors.Is(err, ErrBadCursor) {
		t.Fatalf("a stars-first cursor in the plain list = %v", err)
	}
	for _, bad := range []string{"*", "*!!", "*" + "AAAA", "x"} {
		first.After = bad
		if _, _, err := s.List(ctx, first); !errors.Is(err, ErrBadCursor) {
			t.Errorf("cursor %q = %v", bad, err)
		}
	}

	// a deleted dashboard is neither listed nor held against the person's stars; the star goes when the person takes it off
	if err := s.Delete(ctx, all[2], nil); err != nil {
		t.Fatal(err)
	}
	if got, _, _ := s.List(ctx, only); !slices.Equal(ids(got), []string{all[5], all[6]}) {
		t.Fatalf("starred after a delete = %v", ids(got))
	}
	if err := s.StarSet(ctx, "u1", all[2]); !errors.Is(err, ErrNotFound) {
		t.Fatalf("star of a deleted one = %v", err)
	}
	if err := s.StarSet(ctx, "u1", "not-an-id"); !errors.Is(err, ErrNotFound) {
		t.Fatalf("star of a bad id = %v", err)
	}
	if err := s.StarClear(ctx, "u1", all[5]); err != nil {
		t.Fatal(err)
	}
	if err := s.StarClear(ctx, "u1", all[5]); err != nil {
		t.Fatalf("clear again = %v", err)
	}
	if got, _, _ := s.List(ctx, only); !slices.Equal(ids(got), []string{all[6]}) {
		t.Fatalf("starred after a clear = %v", ids(got))
	}
}

// A person stars at most MaxStarsPerUser dashboards, the size of one list read; the star already there is no new one.
func TestPostgres_StarsStopAtTheLimit(t *testing.T) {
	ctx := context.Background()
	s := PG{Pool: freshMigratedDatabase(t)}
	first := create(t, s, testDoc("first", "team-a"), "u1", Shared).Doc.Metadata.ID
	if _, err := s.Pool.Exec(ctx, `INSERT INTO dash_dashboards (id, slug, title, description, tags, folder, scope_cluster, scope_namespaces,
		owner_user_id, visibility, api_version, spec, source, version, search_title, metrics)
		SELECT gen_random_uuid(), slug || g, title, description, tags, folder, scope_cluster, scope_namespaces, owner_user_id, visibility,
		api_version, spec, source, version, search_title, metrics FROM dash_dashboards, generate_series(1, $1::int) g`, MaxStarsPerUser); err != nil {
		t.Fatal(err)
	}
	if _, err := s.Pool.Exec(ctx, `INSERT INTO dash_stars (user_id, dashboard_id) SELECT 'u1', id FROM dash_dashboards WHERE id <> $1`, first); err != nil {
		t.Fatal(err)
	}
	if err := s.StarSet(ctx, "u1", first); !errors.Is(err, ErrStarLimit) {
		t.Fatalf("the 1001st star = %v", err)
	}
	var one string
	if err := s.Pool.QueryRow(ctx, `SELECT dashboard_id::text FROM dash_stars WHERE user_id = 'u1' LIMIT 1`).Scan(&one); err != nil {
		t.Fatal(err)
	}
	if err := s.StarSet(ctx, "u1", one); err != nil {
		t.Fatalf("a star already there at the limit = %v", err)
	}
	if err := s.StarSet(ctx, "u2", first); err != nil {
		t.Fatalf("another person's first star = %v", err)
	}
	var held int
	if err := s.Pool.QueryRow(ctx, `SELECT count(*) FROM dash_stars WHERE user_id = 'u1'`).Scan(&held); err != nil || held != MaxStarsPerUser {
		t.Fatalf("u1 holds %d stars (%v)", held, err)
	}
}

// The recent views keep the person's newest 20, write a dashboard again at most once a minute, leave out a deleted
// dashboard and are the person's own.
func TestPostgres_RecentViewsAreKeptPerPersonNewestTwentyAndThrottled(t *testing.T) {
	ctx := context.Background()
	s := PG{Pool: freshMigratedDatabase(t)}
	var all []string
	for i := 0; i < MaxRecentPerUser+3; i++ {
		d := create(t, s, testDoc(fmt.Sprintf("r%d", i), "team-a"), "u1", Shared)
		all = append(all, d.Doc.Metadata.ID)
	}
	for _, id := range all {
		if err := s.RecentTouch(ctx, "u1", id); err != nil {
			t.Fatal(err)
		}
		// each open is a minute and a bit after the one before
		if _, err := s.Pool.Exec(ctx, `UPDATE dash_recent_views SET viewed_at = viewed_at - interval '2 hours' WHERE user_id = 'u1' AND dashboard_id <> $1::uuid`, id); err != nil {
			t.Fatal(err)
		}
	}
	got, err := s.RecentList(ctx, "u1")
	if err != nil || len(got) != MaxRecentPerUser || got[0].ID != all[len(all)-1] {
		t.Fatalf("recent = %d %v (first %v)", len(got), err, got)
	}
	if slices.ContainsFunc(got, func(r Recent) bool { return r.ID == all[0] || r.ID == all[1] || r.ID == all[2] }) {
		t.Fatalf("the oldest three are kept: %v", ids(func() []Summary {
			var o []Summary
			for _, r := range got {
				o = append(o, r.Summary)
			}
			return o
		}()))
	}
	var rows int
	if err := s.Pool.QueryRow(ctx, `SELECT count(*) FROM dash_recent_views WHERE user_id = 'u1'`).Scan(&rows); err != nil || rows != MaxRecentPerUser {
		t.Fatalf("rows = %d %v", rows, err)
	}

	// an open within the minute writes nothing; after it the time moves
	last := all[len(all)-1]
	var before, mid, after time.Time
	_ = s.Pool.QueryRow(ctx, `SELECT viewed_at FROM dash_recent_views WHERE user_id = 'u1' AND dashboard_id = $1`, last).Scan(&before)
	if err := s.RecentTouch(ctx, "u1", last); err != nil {
		t.Fatal(err)
	}
	_ = s.Pool.QueryRow(ctx, `SELECT viewed_at FROM dash_recent_views WHERE user_id = 'u1' AND dashboard_id = $1`, last).Scan(&mid)
	if !before.Equal(mid) {
		t.Fatalf("an open within a minute wrote: %v -> %v", before, mid)
	}
	if _, err := s.Pool.Exec(ctx, `UPDATE dash_recent_views SET viewed_at = now() - interval '5 minutes' WHERE dashboard_id = $1`, last); err != nil {
		t.Fatal(err)
	}
	if err := s.RecentTouch(ctx, "u1", last); err != nil {
		t.Fatal(err)
	}
	_ = s.Pool.QueryRow(ctx, `SELECT viewed_at FROM dash_recent_views WHERE user_id = 'u1' AND dashboard_id = $1`, last).Scan(&after)
	if !after.After(time.Now().Add(-time.Minute)) {
		t.Fatalf("an open after a minute did not write: %v", after)
	}

	// another person has their own; a deleted or an unknown dashboard is noted nowhere and is no error
	if r, _ := s.RecentList(ctx, "u2"); len(r) != 0 {
		t.Fatalf("u2's recent = %v", r)
	}
	if err := s.Delete(ctx, last, nil); err != nil {
		t.Fatal(err)
	}
	if err := s.RecentTouch(ctx, "u2", last); err != nil {
		t.Fatalf("touch of a deleted one = %v", err)
	}
	if err := s.RecentTouch(ctx, "u2", uuid.NewString()); err != nil {
		t.Fatalf("touch of an unknown one = %v", err)
	}
	if err := s.RecentTouch(ctx, "u2", "bad"); err != nil {
		t.Fatalf("touch of a bad id = %v", err)
	}
	if r, _ := s.RecentList(ctx, "u2"); len(r) != 0 {
		t.Fatalf("u2's recent = %v", r)
	}
	if r, _ := s.RecentList(ctx, "u1"); len(r) != MaxRecentPerUser-1 || slices.ContainsFunc(r, func(x Recent) bool { return x.ID == last }) {
		t.Fatalf("u1's recent after a delete = %d", len(r))
	}
}
