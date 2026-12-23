package store

import (
	"context"
	"encoding/json"
	"slices"
	"testing"
)

// Each kept version says the scope cluster of the document it saved, read from that document (the dashboard's own row
// moves on with each save), and a version whose cluster the list does not name is the four fields it held before.
func TestPostgres_EachVersionSaysTheClusterOfTheDocumentItSaved(t *testing.T) {
	ctx := context.Background()
	s := PG{Pool: freshMigratedDatabase(t)}
	first := testDoc("web", "")
	first.Metadata.Scope.Cluster = "c2"
	d := create(t, s, first, "u1", Shared)
	for _, cluster := range []string{"c1", "*"} {
		next := d.Doc
		next.Metadata.Scope.Cluster = cluster
		got, err := s.Update(ctx, d.Doc.Metadata.ID, d.Doc.Metadata.Version, next, d.Visibility, "u2", "to "+cluster, keepAll, nil)
		if err != nil {
			t.Fatalf("save to %s: %v", cluster, err)
		}
		d = got
	}
	vs, err := s.Versions(ctx, d.Doc.Metadata.ID)
	if err != nil {
		t.Fatal(err)
	}
	type kept struct {
		version          int
		cluster, message string
	}
	var got []kept
	for _, v := range vs {
		got = append(got, kept{v.Version, v.Cluster, v.Message})
	}
	want := []kept{{3, "*", "to *"}, {2, "c1", "to c1"}, {1, "c2", "first"}}
	if !slices.Equal(got, want) {
		t.Fatalf("versions = %+v, want %+v", got, want)
	}
	unnamed := vs[0]
	unnamed.Cluster = "" // as the versions list answers without with_cluster
	b, err := json.Marshal(unnamed)
	if err != nil {
		t.Fatal(err)
	}
	var fields map[string]any
	if err := json.Unmarshal(b, &fields); err != nil {
		t.Fatal(err)
	}
	keys := make([]string, 0, len(fields))
	for k := range fields {
		keys = append(keys, k)
	}
	slices.Sort(keys)
	if want := []string{"author_user_id", "created_at", "message", "version"}; !slices.Equal(keys, want) {
		t.Fatalf("a version's JSON fields = %v, want %v", keys, want)
	}
}
