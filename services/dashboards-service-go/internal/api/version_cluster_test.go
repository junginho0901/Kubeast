package api

import (
	"net/http"
	"strconv"
	"strings"
	"testing"

	"github.com/junginho0901/kubeast/services/pkg/auth"
)

// A version saved while the dashboard was of another cluster is read only by a person who may read a dashboard of that
// cluster too, by the rule a dashboard's own cluster is read by: a grant there limited to namespaces reads it, one
// limited to no namespace does not. The refusal names no cluster, and no read leaves an audit row.
func TestAVersionOfAnotherClusterAsksReadOnThatClusterToo(t *testing.T) {
	both := auth.TokenPayload{UserID: "u-both", Email: "both@example.com",
		Perms: auth.PermissionMatrix{"c1": {"resource.*.read", "resource.dashboard.write"}, "c2": {"resource.*.read", "resource.dashboard.write"}}}
	readsBoth := auth.TokenPayload{UserID: "u-reads-both", Email: "rb@example.com",
		Perms: auth.PermissionMatrix{"c1": {"resource.*.read"}, "c2": {"resource.*.read"}}}
	limitedOnBoth := auth.TokenPayload{UserID: "u-limited-both", Email: "lb@example.com",
		Perms: auth.PermissionMatrix{"c1": {"resource.*.read"}, "c2": {"resource.*.read"}}, Namespaces: map[string][]string{"c1": {"web"}, "c2": {"api"}}}
	limitedOnTheOld := auth.TokenPayload{UserID: "u-limited-old", Email: "lo@example.com",
		Perms: auth.PermissionMatrix{"c1": {"resource.*.read"}, "c2": {"resource.*.read"}}, Namespaces: map[string][]string{"c2": {"api"}}}
	noneOnTheOld := auth.TokenPayload{UserID: "u-none-old", Email: "no@example.com",
		Perms: auth.PermissionMatrix{"c1": {"resource.*.read"}, "c2": {"resource.*.read"}}, Namespaces: map[string][]string{"c2": {}}}

	hs := newHarness(t)
	// version 1 of c2, version 2 moved to c1, version 3 of c1
	first := doc("web")
	first.Metadata.Scope.Cluster = "c2"
	created := hs.create(both, first, "shared").Dashboard
	id := created.Metadata.ID
	moved := created
	moved.Metadata.Scope.Cluster = "c1"
	if rec := hs.do(both, http.MethodPut, "/"+id, map[string]any{"dashboard": moved}); rec.Code != http.StatusOK {
		t.Fatalf("move = %d %s", rec.Code, rec.Body.String())
	}
	moved.Metadata.Version = 2
	moved.Metadata.Title = "Web on c1"
	if rec := hs.do(both, http.MethodPut, "/"+id, map[string]any{"dashboard": moved}); rec.Code != http.StatusOK {
		t.Fatalf("update = %d %s", rec.Code, rec.Body.String())
	}
	hs.rows.take()

	const refused = "Version 1 of this dashboard was of a cluster whose dashboards you do not read"
	for _, c := range []struct {
		name string
		p    auth.TokenPayload
		want map[int]int
	}{
		{"read on c1 alone", reader, map[int]int{1: 403, 2: 200, 3: 200}},
		{"read on both", readsBoth, map[int]int{1: 200, 2: 200, 3: 200}},
		{"write on both", both, map[int]int{1: 200, 2: 200, 3: 200}},
		{"every cluster", admin, map[int]int{1: 200, 2: 200, 3: 200}},
		{"a grant of c1 limited to namespaces, none on c2", limited, map[int]int{1: 403, 2: 200, 3: 200}},
		{"grants limited to namespaces on both", limitedOnBoth, map[int]int{1: 200, 2: 200, 3: 200}},
		{"a grant limited to namespaces on the old cluster", limitedOnTheOld, map[int]int{1: 200, 2: 200, 3: 200}},
		{"a grant limited to no namespace on the old cluster", noneOnTheOld, map[int]int{1: 403, 2: 200, 3: 200}},
		{"read on c2 alone", elsewhere, map[int]int{1: 404, 2: 404, 3: 404}},
	} {
		for v := 1; v <= 3; v++ {
			rec := hs.do(c.p, http.MethodGet, "/"+id+"/versions/"+strconv.Itoa(v), nil)
			if rec.Code != c.want[v] {
				t.Errorf("%s: version %d = %d %s, want %d", c.name, v, rec.Code, rec.Body.String(), c.want[v])
				continue
			}
			if rec.Code != http.StatusForbidden {
				continue
			}
			if got := detail(t, rec); got != refused || strings.Contains(rec.Body.String(), "c2") {
				t.Errorf("%s: version %d refused with %q, want %q naming no cluster", c.name, v, got, refused)
			}
		}
	}
	if got := hs.rows.take(); len(got) != 0 {
		t.Fatalf("version reads left %d audit rows", len(got))
	}
}

// A version saved while the dashboard was of every cluster ("*") is read only by a person who may read a dashboard of
// every cluster, as such a dashboard is.
func TestAVersionOfEveryClusterAsksReadOnEveryCluster(t *testing.T) {
	hs := newHarness(t)
	first := doc("web")
	first.Metadata.Scope.Cluster = "*"
	created := hs.create(admin, first, "shared").Dashboard
	id := created.Metadata.ID
	moved := created
	moved.Metadata.Scope.Cluster = "c1"
	if rec := hs.do(admin, http.MethodPut, "/"+id, map[string]any{"dashboard": moved}); rec.Code != http.StatusOK {
		t.Fatalf("move = %d %s", rec.Code, rec.Body.String())
	}
	hs.rows.take()
	for _, c := range []struct {
		name string
		p    auth.TokenPayload
		want map[int]int
	}{
		{"read on c1", reader, map[int]int{1: 403, 2: 200}},
		{"a grant of c1 limited to namespaces", limited, map[int]int{1: 403, 2: 200}},
		{"every cluster", admin, map[int]int{1: 200, 2: 200}},
	} {
		for v := 1; v <= 2; v++ {
			if rec := hs.do(c.p, http.MethodGet, "/"+id+"/versions/"+strconv.Itoa(v), nil); rec.Code != c.want[v] {
				t.Errorf("%s: version %d = %d %s, want %d", c.name, v, rec.Code, rec.Body.String(), c.want[v])
			}
		}
	}
	if got := hs.rows.take(); len(got) != 0 {
		t.Fatalf("version reads left %d audit rows", len(got))
	}
}
