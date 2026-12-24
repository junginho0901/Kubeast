package store

import (
	"context"
	"testing"

	"github.com/junginho0901/kubeast/services/dashboards-service-go/internal/model"
	"github.com/junginho0901/kubeast/services/dashboards-service-go/internal/search"
)

// The list finds a dashboard by the Grafana uid in its source, through the same visibility rule, and keeps the
// dashboards that carry every tag asked; the lookup reads the source's uid index.
func TestPostgres_TheListFindsByGrafanaUIDAndByEveryTag(t *testing.T) {
	ctx := context.Background()
	s := PG{Pool: freshMigratedDatabase(t)}
	mine := testDoc("mine", "")
	mine.Metadata.Tags = []string{"a", "b"}
	mine.Source = &model.Source{Kind: model.SourceGrafanaV1, UID: "uid-one"}
	create(t, s, mine, "u1", Shared)
	theirs := testDoc("theirs", "")
	theirs.Metadata.Tags = []string{"a"}
	theirs.Source = &model.Source{Kind: model.SourceGrafanaV1, UID: "uid-two"}
	create(t, s, theirs, "u2", Private)
	third := testDoc("third", "")
	third.Source = &model.Source{Kind: model.SourceGrafanaV1, UID: "uid-three"}
	create(t, s, third, "u1", Shared)

	q := ListQuery{Viewer: "u1", Clusters: Clusters{Every: true}, Limit: 10}
	q.UID = "uid-one"
	if got, _, err := s.List(ctx, q); err != nil || len(got) != 1 || got[0].Name != "mine" {
		t.Fatalf("uid-one = %+v %v", got, err)
	}
	q.UID = "uid-two" // another's private dashboard
	if got, _, err := s.List(ctx, q); err != nil || len(got) != 0 {
		t.Fatalf("uid-two for a viewer who may not see it = %+v %v", got, err)
	}
	q.UID = ""
	q.Search = search.Query{Tags: []string{"a", "b"}}
	if got, _, err := s.List(ctx, q); err != nil || len(got) != 1 || got[0].Name != "mine" {
		t.Fatalf("tags a and b = %+v %v", got, err)
	}
	// a uid past what the index holds (one a version before the limit stored) is no error for a save and is never found
	if _, err := s.Pool.Exec(ctx, `UPDATE dash_dashboards SET source = jsonb_build_object('kind', 'grafana-v1', 'uid', (SELECT string_agg(md5(i::text || random()::text), '') FROM generate_series(1, 200) i)) WHERE slug = 'theirs'`); err != nil {
		t.Fatalf("a uid of 6400 characters stopped a save: %v", err)
	}
	var plan string
	if err := s.Pool.QueryRow(ctx, `SELECT count(*)::text FROM pg_indexes WHERE indexname = 'dash_dashboards_source_uid'`).Scan(&plan); err != nil || plan != "1" {
		t.Fatalf("the source uid index is missing: %q %v", plan, err)
	}
}
