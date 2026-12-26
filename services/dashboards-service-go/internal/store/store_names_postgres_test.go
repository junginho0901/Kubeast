package store

import (
	"context"
	"slices"
	"testing"
)

func TestPostgres_StoreNamesReadsTheCoresStores(t *testing.T) {
	ctx := context.Background()
	s := PG{Pool: freshMigratedDatabase(t)}
	for _, q := range []string{
		`INSERT INTO clusters (id, display_name, mode) VALUES ('c1', 'c1', 'external'), ('c2', 'c2', 'external')`,
		`INSERT INTO cluster_stores (cluster_id, signal, name, kind, service, url) VALUES
			('c1', 'metrics', 'mine', 'prometheus', 'ns/prom:9090', NULL),
			('c1', 'logs', 'far', 'loki', NULL, 'https://logs.example.com'),
			('c2', 'metrics', 'theirs', 'prometheus', 'ns/prom:9090', NULL)`,
	} {
		if _, err := s.Pool.Exec(ctx, q); err != nil {
			t.Fatal(err)
		}
	}
	got, err := s.StoreNames(ctx, "c1")
	if err != nil {
		t.Fatal(err)
	}
	slices.SortFunc(got, func(a, b StoreName) int {
		if a.Name < b.Name {
			return -1
		}
		return 1
	})
	want := []StoreName{{Signal: "logs", Name: "far", External: true}, {Signal: "metrics", Name: "mine"}}
	if !slices.Equal(got, want) {
		t.Fatalf("StoreNames = %+v, want %+v", got, want)
	}
}
