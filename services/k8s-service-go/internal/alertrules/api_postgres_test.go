package alertrules

import (
	"context"
	"errors"
	"fmt"
	"testing"
	"time"
)

func TestPostgresCappedCreateAndPages(t *testing.T) {
	pool := testDB(t)
	ctx := context.Background()
	s := NewStore(pool)
	rule := func(id, cluster string) Rule {
		r := Rule{ID: id, ClusterID: cluster, Name: id, Expr: "up == 0", Enabled: true, OwnerUserID: "u", CreatedBy: "u"}
		r.ApplyDefaults()
		return r
	}
	// the 101st rule of a cluster is refused (S47), and a deleted one frees its place
	for i := range 100 {
		if _, err := s.CreateCapped(ctx, rule(fmt.Sprintf("r%03d", i), "a"), 100); err != nil {
			t.Fatal(err)
		}
	}
	if _, err := s.CreateCapped(ctx, rule("r100", "a"), 100); !errors.Is(err, ErrLimit) {
		t.Fatalf("the 101st: %v", err)
	}
	if err := s.Delete(ctx, "r000", 1); err != nil {
		t.Fatal(err)
	}
	if _, err := s.CreateCapped(ctx, rule("r100", "a"), 100); err != nil {
		t.Fatalf("after a delete: %v", err)
	}
	if _, err := s.CreateCapped(ctx, rule("other", "b"), 100); err != nil {
		t.Fatalf("another cluster: %v", err)
	}
	for _, c := range []struct {
		scope Scope
		total int
	}{{Scope{}, 0}, {Scope{Only: []string{"b"}}, 1}, {Scope{All: true}, 101}, {Scope{All: true, Except: []string{"a"}}, 1}} {
		items, total, err := s.Page(ctx, c.scope, 10, 0)
		if err != nil || total != c.total || len(items) != min(c.total, 10) {
			t.Errorf("%+v: %d of %d, %v", c.scope, len(items), total, err)
		}
	}
	if _, err := s.GetListed(ctx, "r000"); !errors.Is(err, ErrNotFound) {
		t.Errorf("a deleted rule: %v", err)
	}
	if l, err := s.GetListed(ctx, "r001"); err != nil || l.Health != "unknown" || l.ClusterID != "a" {
		t.Errorf("%+v, %v", l, err)
	}
	if n, err := s.CountByStore(ctx, "a", "main", true); err != nil || n != 100 {
		t.Errorf("rules of the default store: %d, %v", n, err)
	}
}

func TestPostgresHistoryPagesAndSilences(t *testing.T) {
	pool := testDB(t)
	ctx := context.Background()
	s := NewStore(pool)
	at := time.Date(2026, 3, 1, 0, 0, 0, 0, time.UTC)
	for i := range 5 {
		if _, err := pool.Exec(ctx, `INSERT INTO alert_state_history (rule_id, cluster_id, fingerprint, labels, from_state, to_state, at)
			VALUES ('r', 'a', 'f', '{"pod":"p"}', 'normal', 'firing', $1)`, at.Add(time.Duration(i/2)*time.Minute)); err != nil {
			t.Fatal(err)
		}
	}
	// rows of one instant are not lost or repeated between pages
	seen := map[int64]bool{}
	var before *HistoryCursor
	for range 4 {
		page, err := s.History(ctx, Scope{Only: []string{"a"}}, "r", "f", before, 2)
		if err != nil {
			t.Fatal(err)
		}
		if len(page) == 0 {
			break
		}
		for _, h := range page {
			if seen[h.ID] {
				t.Errorf("row %d twice", h.ID)
			}
			seen[h.ID] = true
		}
		before = &HistoryCursor{At: page[len(page)-1].At, ID: page[len(page)-1].ID}
	}
	if len(seen) != 5 {
		t.Errorf("%d of 5 rows", len(seen))
	}
	// a caller of two clusters reads each on its own: one order over both, and rows of one instant on a page's edge
	for i := range 4 {
		if _, err := pool.Exec(ctx, `INSERT INTO alert_state_history (rule_id, cluster_id, fingerprint, labels, from_state, to_state, at)
			VALUES ('r2', 'b', 'f2', '{"pod":"q","…":"cut"}', 'normal', 'firing', $1)`, at.Add(time.Duration(i/2)*time.Minute)); err != nil {
			t.Fatal(err)
		}
	}
	if _, err := pool.Exec(ctx, `INSERT INTO alert_state_history (rule_id, cluster_id, fingerprint, labels, from_state, to_state, at)
		VALUES ('r3', 'c', 'f3', '{}', 'normal', 'firing', $1)`, at); err != nil {
		t.Fatal(err)
	}
	both := map[int64]bool{}
	var last *HistoryRow
	before = nil
	for range 6 {
		page, err := s.History(ctx, Scope{Only: []string{"a", "b"}}, "", "", before, 3)
		if err != nil {
			t.Fatal(err)
		}
		if len(page) == 0 {
			break
		}
		for _, h := range page {
			if both[h.ID] || h.ClusterID == "c" {
				t.Errorf("row %d of %s", h.ID, h.ClusterID)
			}
			if last != nil && (h.At.After(last.At) || (h.At.Equal(last.At) && h.ID > last.ID)) {
				t.Errorf("row %d is out of order", h.ID)
			}
			if _, cut := h.Labels["…"]; cut || h.Truncated != (h.ClusterID == "b") {
				t.Errorf("row %d: labels %v, truncated %t", h.ID, h.Labels, h.Truncated)
			}
			both[h.ID] = true
			last = &h
		}
		before = &HistoryCursor{At: page[len(page)-1].At, ID: page[len(page)-1].ID}
	}
	if len(both) != 9 {
		t.Errorf("%d of 9 rows", len(both))
	}
	if page, err := s.History(ctx, Scope{Only: []string{"a", "b"}}, "r2", "", nil, 10); err != nil || len(page) != 4 || page[0].ClusterID != "b" {
		t.Errorf("one rule's history over two clusters: %d rows, %v", len(page), err)
	}
	if _, err := s.Status(ctx); err != nil {
		t.Fatal(err)
	}

	sl := Silence{ID: "s", ClusterID: "a", Matchers: []SilenceMatcher{{Name: "alertname", Value: "X", IsEqual: true}}, Comment: "deploy", CreatedBy: "u"}
	made, err := s.CreateSilence(ctx, sl, time.Hour)
	if err != nil || made.Ended || made.EndsAt.Sub(made.StartsAt) != time.Hour || len(made.Matchers) != 1 || made.Matchers[0].Name != "alertname" {
		t.Fatalf("%+v, %v", made, err)
	}
	if err := s.ExpireSilence(ctx, "s"); err != nil {
		t.Fatal(err)
	}
	if err := s.ExpireSilence(ctx, "s"); !errors.Is(err, ErrNotFound) {
		t.Errorf("an ended silence: %v", err)
	}
	items, total, err := s.Silences(ctx, Scope{All: true}, 10, 0)
	if err != nil || total != 1 || len(items) != 1 || !items[0].Ended {
		t.Errorf("%+v of %d, %v", items, total, err)
	}
}

func TestPostgresSeriesCountsAndStatusFlags(t *testing.T) {
	pool := testDB(t)
	ctx := context.Background()
	s := NewStore(pool)
	r := Rule{ID: "r", ClusterID: "a", Name: "r", Expr: "up == 0", Enabled: true, OwnerUserID: "u", CreatedBy: "u"}
	r.ApplyDefaults()
	if _, err := s.CreateCapped(ctx, r, 100); err != nil {
		t.Fatal(err)
	}
	for i, state := range []string{"firing", "firing", "pending", "normal"} {
		if _, err := pool.Exec(ctx, `INSERT INTO alert_instances (rule_id, fingerprint, labels, state, active_at) VALUES ('r', $1, '{}', $2, now())`,
			fmt.Sprint(i), state); err != nil {
			t.Fatal(err)
		}
	}
	counts, err := s.SeriesCounts(ctx, []string{"r", "none"})
	if err != nil || len(counts) != 1 || counts["r"] != (SeriesCount{Firing: 2, Pending: 1}) {
		t.Fatalf("%+v, %v", counts, err)
	}
	if st, err := s.Status(ctx); err != nil || st.DefaultContact || st.Watchdog {
		t.Fatalf("with nothing set: %+v, %v", st, err)
	}
	c, err := s.CreateContactPoint(ctx, ContactPoint{ID: "c", Name: "c", Kind: "slack", SecretName: "x", AllClusters: true, Watchdog: true})
	if err != nil {
		t.Fatal(err)
	}
	if st, err := s.Status(ctx); err != nil || st.DefaultContact || !st.Watchdog || st.AlertmanagerContact {
		t.Fatalf("with a watchdog: %+v, %v", st, err)
	}
	if _, err := pool.Exec(ctx, `INSERT INTO alert_policies (id, tree, updated_by) VALUES (1, jsonb_build_object('contact_point', $1::text), 'u')`, c.ID); err != nil {
		t.Fatal(err)
	}
	if st, err := s.Status(ctx); err != nil || !st.DefaultContact {
		t.Fatalf("with a policy: %+v, %v", st, err)
	}
	if _, err := pool.Exec(ctx, `UPDATE alert_contact_points SET last_error = 'webhook slack: HTTP 500' WHERE id = $1`, c.ID); err != nil {
		t.Fatal(err)
	}
	if st, err := s.Status(ctx); err != nil || st.FailingContacts != 1 {
		t.Fatalf("with a failed send: %+v, %v", st, err)
	}
	if _, err := s.CreateContactPoint(ctx, ContactPoint{ID: "am", Name: "am", Kind: "alertmanager", SecretName: "x", AllClusters: true}); err != nil {
		t.Fatal(err)
	}
	if st, err := s.Status(ctx); err != nil || !st.AlertmanagerContact {
		t.Fatalf("with an Alertmanager: %+v, %v", st, err)
	}
	// a failure counts where alerts go: a route's contact point and an Alertmanager, not one the policy does not use
	for _, id := range []string{"deep", "spare"} {
		if _, err := s.CreateContactPoint(ctx, ContactPoint{ID: id, Name: id, Kind: "slack", SecretName: "x", AllClusters: true}); err != nil {
			t.Fatal(err)
		}
	}
	if _, err := pool.Exec(ctx, `UPDATE alert_policies SET tree = '{"contact_point":"c","routes":[{"routes":[{"contact_point":"deep"}]}]}'`); err != nil {
		t.Fatal(err)
	}
	if _, err := pool.Exec(ctx, `UPDATE alert_contact_points SET last_error = 'webhook slack: HTTP 500'`); err != nil {
		t.Fatal(err)
	}
	if st, err := s.Status(ctx); err != nil || st.FailingContacts != 3 {
		t.Fatalf("of four failing, one unused: %+v, %v", st, err)
	}
}
