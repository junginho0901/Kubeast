package store

import (
	"context"
	"errors"
	"fmt"
	"slices"
	"sort"
	"testing"
	"time"

	"github.com/junginho0901/kubeast/services/dashboards-service-go/internal/model"
	"github.com/junginho0901/kubeast/services/dashboards-service-go/internal/search"
)

// listAll puts together the pages of q at q.Limit, following each page's cursor to the end.
func listAll(t *testing.T, s PG, q ListQuery) []string {
	t.Helper()
	var ids []string
	for pages := 0; ; pages++ {
		if pages > 100 {
			t.Fatalf("%+v: more than 100 pages", q)
		}
		got, next, err := s.List(context.Background(), q)
		if err != nil {
			t.Fatalf("%+v: %v", q, err)
		}
		if len(got) > q.Limit || (next != "" && len(got) != q.Limit) {
			t.Fatalf("%+v: a page of %d with next %q", q, len(got), next)
		}
		for _, d := range got {
			ids = append(ids, d.ID)
		}
		if next == "" {
			return ids
		}
		q.After = next
	}
}

// The list filters in SQL before its limit and pages to the end: for each question, its pages put together are the
// dashboards that the visibility, the clusters and search.Match on the whole document find, the newest change first and
// then by id, many of them changed at the same instant. It reads no spec or source: a spec no dashboard could hold
// leaves its answers as they were.
func TestPostgres_TheListFindsWhatTheRulesFindAndPagesToTheEnd(t *testing.T) {
	ctx := context.Background()
	s := PG{Pool: freshMigratedDatabase(t)}
	titles := []string{"Web RED", "API latency", "Ünïcode Straße", "50% done_x", `back\slash`, "노드 대시보드", "Web a*y"}
	exprs := []string{`sum(rate(http_requests_total[5m]))`, `up`, `node_cpu_seconds_total`}
	type row struct {
		doc               model.Dashboard
		owner, visibility string
	}
	rows := map[string]row{}
	for i := 0; i < 40; i++ {
		doc := testDoc(fmt.Sprintf("d%d", i), []string{"team-a", "team-b", ""}[i%3])
		doc.Metadata.Title = titles[i%len(titles)]
		doc.Metadata.Tags = [][]string{{"web"}, {"web", "red"}, nil, {"db"}}[i%4]
		doc.Metadata.Scope = model.Scope{Cluster: []string{"c1", "c2", "*", "c3", "c1"}[i%5]}
		doc.Spec.Panels = map[string]model.Panel{"p": {Kind: "timeseries", Queries: []model.Query{{RefID: "A", Store: model.StorePrometheus, Expr: exprs[i%len(exprs)]}}}}
		doc.Spec.Layout = model.Layout{Items: []model.LayoutItem{{Panel: "p", W: 12, H: 8}}}
		owner, visibility := []string{"u1", "u2", "u3"}[i%3], []string{Shared, Private}[(i/3)%2]
		d := create(t, s, doc, owner, visibility)
		rows[d.Doc.Metadata.ID] = row{doc: d.Doc, owner: owner, visibility: visibility}
	}
	if _, err := s.Pool.Exec(ctx, `UPDATE dash_dashboards SET updated_at = '2026-01-01T00:00:00Z' WHERE slug ~ '^d[0-9]*[05]$'`); err != nil {
		t.Fatal(err)
	}
	changed := map[string]time.Time{}
	timeRows, err := s.Pool.Query(ctx, `SELECT id::text, updated_at FROM dash_dashboards`)
	if err != nil {
		t.Fatal(err)
	}
	for timeRows.Next() {
		var id string
		var at time.Time
		if err := timeRows.Scan(&id, &at); err != nil {
			t.Fatal(err)
		}
		changed[id] = at
	}
	timeRows.Close()

	every := Clusters{Every: true}
	questions := []ListQuery{
		{Viewer: "u1", Clusters: every},
		{Viewer: "u2", Clusters: Clusters{Only: []string{"c1"}}},
		{Viewer: "u3", Clusters: Clusters{Only: []string{"c1", "*"}}},
		{Viewer: "u1", Clusters: Clusters{Every: true, Except: []string{"c2", "*"}}},
		{Viewer: "u1", Clusters: Clusters{}},
		{Viewer: "u2", Clusters: every, Search: search.Query{Text: "web"}},
		{Viewer: "u2", Clusters: every, Search: search.Query{Text: "STRASSE"}},
		{Viewer: "u2", Clusters: every, Search: search.Query{Text: "straße"}},
		{Viewer: "u3", Clusters: every, Search: search.Query{Text: "50%"}},
		{Viewer: "u3", Clusters: every, Search: search.Query{Text: "e_x"}},
		{Viewer: "u3", Clusters: every, Search: search.Query{Text: "w?b"}},
		{Viewer: "u3", Clusters: every, Search: search.Query{Text: "a*y"}},
		{Viewer: "u1", Clusters: every, Search: search.Query{Text: `k\s`}},
		{Viewer: "u1", Clusters: every, Search: search.Query{Text: "대시"}},
		{Viewer: "u1", Clusters: every, Search: search.Query{Tags: []string{"web"}}},
		{Viewer: "u1", Clusters: every, Search: search.Query{Tags: []string{"web", "red"}}},
		{Viewer: "u2", Clusters: every, Search: search.Query{Folders: []string{"", "team-b"}}},
		{Viewer: "u2", Clusters: every, Search: search.Query{Metrics: []string{"up"}}},
		{Viewer: "u3", Clusters: Clusters{Only: []string{"c1", "c3"}}, Search: search.Query{Text: "web", Tags: []string{"web"}, Metrics: []string{"http_requests_total"}}},
	}
	answers := map[int][]string{}
	for i, q := range questions {
		var want []string
		for id, r := range rows {
			doc := r.doc
			if (r.visibility == Shared || r.owner == q.Viewer) && q.Clusters.Has(doc.Metadata.Scope.Cluster) && search.Match(&doc, q.Search) {
				want = append(want, id)
			}
		}
		sort.Slice(want, func(a, b int) bool {
			if !changed[want[a]].Equal(changed[want[b]]) {
				return changed[want[a]].After(changed[want[b]])
			}
			return want[a] < want[b]
		})
		for _, limit := range []int{1, 3, 1000} {
			q.Limit = limit
			if got := listAll(t, s, q); !slices.Equal(got, want) && !(len(got) == 0 && len(want) == 0) {
				t.Errorf("question %d at limit %d: %d dashboards %v, want %d %v", i, limit, len(got), got, len(want), want)
			}
		}
		answers[i] = want
	}
	if len(answers[0]) == 0 || len(answers[5]) == 0 || len(answers[7]) == 0 || len(answers[9]) == 0 || len(answers[12]) == 0 {
		t.Fatalf("the questions find too little to test: %v", answers)
	}

	if _, _, err := s.List(ctx, ListQuery{Viewer: "u1", Clusters: every, Limit: 10, After: "not-a-cursor"}); !errors.Is(err, ErrBadCursor) {
		t.Fatalf("a cursor no list gave: %v", err)
	}
	if _, err := s.Pool.Exec(ctx, `UPDATE dash_dashboards SET spec = '"not a spec"', source = '"not a source"'`); err != nil {
		t.Fatal(err)
	}
	if got := listAll(t, s, ListQuery{Viewer: "u1", Clusters: every, Limit: 3}); !slices.Equal(got, answers[0]) {
		t.Fatalf("with specs no dashboard holds the list gave %v, want %v", got, answers[0])
	}
}
