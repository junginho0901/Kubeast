package api

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"slices"
	"strconv"
	"testing"

	"github.com/junginho0901/kubeast/services/pkg/auth"
)

// listedVersions is the version numbers of a versions answer, in order, after a check that the answer holds the items
// alone: no count, no total, nothing of what was left out.
func listedVersions(t *testing.T, rec *httptest.ResponseRecorder) []int {
	t.Helper()
	var body map[string]json.RawMessage
	if err := json.Unmarshal(rec.Body.Bytes(), &body); err != nil {
		t.Fatalf("body %.200q is not JSON: %v", rec.Body.String(), err)
	}
	keys := make([]string, 0, len(body))
	for k := range body {
		keys = append(keys, k)
	}
	if !slices.Equal(keys, []string{"items"}) {
		t.Fatalf("versions answer keys = %v, want the items alone", keys)
	}
	var items []map[string]json.RawMessage
	if err := json.Unmarshal(body["items"], &items); err != nil {
		t.Fatal(err)
	}
	var out []int
	for _, item := range items {
		if _, ok := item["cluster"]; ok {
			t.Errorf("a version item names its cluster: %v", item)
		}
		var v int
		if err := json.Unmarshal(item["version"], &v); err != nil {
			t.Fatal(err)
		}
		out = append(out, v)
	}
	slices.Sort(out)
	return out
}

// The versions list leaves out a version saved while the dashboard was of a cluster the person may not read, by the
// rule that version's document is read by: a grant there limited to namespaces reads it, one limited to no namespace
// does not. The rest of the list is as before, and no read leaves an audit row.
func TestTheVersionListLeavesOutTheVersionsOfAClusterTheReaderDoesNotRead(t *testing.T) {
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
	everyButTheOld := auth.TokenPayload{UserID: "u-every-but-old", Email: "eo@example.com",
		Perms: auth.PermissionMatrix{"*": {"resource.*.read"}}, Namespaces: map[string][]string{"c2": {}}}

	hs := newHarness(t)
	// versions 1 and 2 of c2, version 3 moved to c1, version 4 of c1
	first := doc("web")
	first.Metadata.Scope.Cluster = "c2"
	created := hs.create(both, first, "shared").Dashboard
	id := created.Metadata.ID
	next := created
	for _, cluster := range []string{"c2", "c1", "c1"} {
		next.Metadata.Scope.Cluster = cluster
		rec := hs.do(both, http.MethodPut, "/"+id, map[string]any{"dashboard": next, "message": "to " + cluster})
		if rec.Code != http.StatusOK {
			t.Fatalf("save to %s = %d %s", cluster, rec.Code, rec.Body.String())
		}
		next.Metadata.Version++
	}
	hs.rows.take()

	for _, c := range []struct {
		name string
		p    auth.TokenPayload
		want []int
	}{
		{"read on c1 alone", reader, []int{3, 4}},
		{"read on both", readsBoth, []int{1, 2, 3, 4}},
		{"write on both", both, []int{1, 2, 3, 4}},
		{"every cluster", admin, []int{1, 2, 3, 4}},
		{"a grant of c1 limited to namespaces, none on c2", limited, []int{3, 4}},
		{"grants limited to namespaces on both", limitedOnBoth, []int{1, 2, 3, 4}},
		{"a grant limited to namespaces on the old cluster", limitedOnTheOld, []int{1, 2, 3, 4}},
		{"a grant limited to no namespace on the old cluster", noneOnTheOld, []int{3, 4}},
		{"read on every cluster, limited to no namespace on the old one", everyButTheOld, []int{3, 4}},
	} {
		rec := hs.do(c.p, http.MethodGet, "/"+id+"/versions", nil)
		if rec.Code != http.StatusOK {
			t.Errorf("%s: versions = %d %s", c.name, rec.Code, rec.Body.String())
			continue
		}
		if got := listedVersions(t, rec); !slices.Equal(got, c.want) {
			t.Errorf("%s: versions listed %v, want %v", c.name, got, c.want)
		}
		// the list and the document of each agree on what the person reads
		for v := 1; v <= 4; v++ {
			code := hs.do(c.p, http.MethodGet, "/"+id+"/versions/"+strconv.Itoa(v), nil).Code
			if listed := slices.Contains(c.want, v); listed != (code == http.StatusOK) {
				t.Errorf("%s: version %d listed %v, its document %d", c.name, v, listed, code)
			}
		}
	}
	// the dashboard's own cluster refuses first, as for the dashboard itself: not found, naming no cluster
	if rec := hs.do(elsewhere, http.MethodGet, "/"+id+"/versions", nil); rec.Code != http.StatusNotFound ||
		detail(t, rec) != "No dashboard has this id" {
		t.Errorf("read on c2 alone: versions = %d %s", rec.Code, rec.Body.String())
	}
	if got := hs.rows.take(); len(got) != 0 {
		t.Fatalf("versions reads left %d audit rows", len(got))
	}
}

// A version saved while the dashboard was of every cluster ("*") is listed only to a person who may read a dashboard
// of every cluster, as such a dashboard is read: a grant of one cluster, whole or limited to namespaces, lists it not.
func TestTheVersionListLeavesOutAVersionOfEveryClusterToAReaderOfOne(t *testing.T) {
	everyLimited := auth.TokenPayload{UserID: "u-every-limited", Email: "el@example.com",
		Perms: auth.PermissionMatrix{"*": {"resource.*.read"}}, Namespaces: map[string][]string{"c1": {"web"}}}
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
		want []int
	}{
		{"read on c1", reader, []int{2}},
		{"a grant of c1 limited to namespaces", limited, []int{2}},
		{"read on every cluster, limited to namespaces on c1", everyLimited, []int{1, 2}},
		{"every cluster", admin, []int{1, 2}},
	} {
		rec := hs.do(c.p, http.MethodGet, "/"+id+"/versions", nil)
		if rec.Code != http.StatusOK {
			t.Errorf("%s: versions = %d %s", c.name, rec.Code, rec.Body.String())
			continue
		}
		if got := listedVersions(t, rec); !slices.Equal(got, c.want) {
			t.Errorf("%s: versions listed %v, want %v", c.name, got, c.want)
		}
	}
	if got := hs.rows.take(); len(got) != 0 {
		t.Fatalf("versions reads left %d audit rows", len(got))
	}
}
