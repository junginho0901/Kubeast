package api

import (
	"context"
	"encoding/json"
	"net/http"
	"slices"
	"testing"

	"github.com/junginho0901/kubeast/services/dashboards-service-go/internal/store"
	"github.com/junginho0901/kubeast/services/pkg/auth"
)

// Through the API on PostgreSQL, the version row of a create, a save, a restore and an import holds the scope cluster
// of the document it keeps, which the versions list reads in place of the document.
func TestPostgres_SavesRestoresAndImportsFillTheVersionRowsCluster(t *testing.T) {
	both := auth.TokenPayload{UserID: "u-both", Email: "both@example.com",
		Perms: auth.PermissionMatrix{"c1": {"resource.*.read", "resource.dashboard.write"}, "c2": {"resource.*.read", "resource.dashboard.write"}}}
	ctx := context.Background()
	pool := freshMigratedDatabase(t)
	hs := newHarnessOn(t, store.PG{Pool: pool})

	first := doc("web")
	first.Metadata.Scope.Cluster = "c2"
	rec := hs.do(both, http.MethodPost, "/", map[string]any{"dashboard": first, "visibility": "shared"})
	if rec.Code != http.StatusCreated {
		t.Fatalf("create = %d %s", rec.Code, rec.Body.String())
	}
	var e envelope
	if err := json.Unmarshal(rec.Body.Bytes(), &e); err != nil {
		t.Fatal(err)
	}
	id, next := e.Dashboard.Metadata.ID, e.Dashboard
	next.Metadata.Scope.Cluster = "c1"
	if rec := hs.do(both, http.MethodPut, "/"+id, map[string]any{"dashboard": next}); rec.Code != http.StatusOK {
		t.Fatalf("save on c1 = %d %s", rec.Code, rec.Body.String())
	}
	if rec := hs.do(both, http.MethodPost, "/"+id+"/versions/1/restore", nil); rec.Code != http.StatusOK {
		t.Fatalf("restore of version 1 = %d %s", rec.Code, rec.Body.String())
	}
	grafana := json.RawMessage(`{"title":"Imported","schemaVersion":39,"panels":[{"id":1,"type":"stat","title":"Up","gridPos":{"x":0,"y":0,"w":6,"h":4},"targets":[{"refId":"A","expr":"up"}]}]}`)
	rec, imported := hs.importDoc(both, map[string]any{"grafana": grafana, "cluster": "c1"})
	if rec.Code != http.StatusCreated {
		t.Fatalf("import = %d %s", rec.Code, rec.Body.String())
	}

	clusters := func(dashboard string) []string {
		t.Helper()
		rows, err := pool.Query(ctx, `SELECT version, scope_cluster, COALESCE(document->'metadata'->'scope'->>'cluster', '')
			FROM dash_versions WHERE dashboard_id = $1 ORDER BY version`, dashboard)
		if err != nil {
			t.Fatal(err)
		}
		defer rows.Close()
		var out []string
		for rows.Next() {
			var v int
			var column, inDocument string
			if err := rows.Scan(&v, &column, &inDocument); err != nil {
				t.Fatal(err)
			}
			if column != inDocument {
				t.Errorf("%s version %d: scope_cluster %q, the document's %q", dashboard, v, column, inDocument)
			}
			out = append(out, column)
		}
		if err := rows.Err(); err != nil {
			t.Fatal(err)
		}
		return out
	}
	if got, want := clusters(id), []string{"c2", "c1", "c2"}; !slices.Equal(got, want) {
		t.Fatalf("created, saved, restored: scope_cluster of versions 1 to 3 = %v, want %v", got, want)
	}
	if got, want := clusters(imported.Dashboard.Metadata.ID), []string{"c1"}; !slices.Equal(got, want) {
		t.Fatalf("imported: scope_cluster = %v, want %v", got, want)
	}
}
