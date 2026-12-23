package api

import (
	"encoding/json"
	"net/http"
	"slices"
	"strings"
	"testing"

	"github.com/junginho0901/kubeast/services/dashboards-service-go/internal/store"
	"github.com/junginho0901/kubeast/services/pkg/auth"
)

// On PostgreSQL the versions list reads each version's cluster from the document it saved and leaves out, whole, a
// version of a cluster the person may not read: its message and time are nowhere in the answer, and the versions it
// lists keep their order, the newest first.
func TestPostgres_TheVersionListLeavesOutAnotherClustersVersionWhole(t *testing.T) {
	readsBoth := auth.TokenPayload{UserID: "u-reads-both", Email: "rb@example.com",
		Perms: auth.PermissionMatrix{"c1": {"resource.*.read"}, "c2": {"resource.*.read"}}}
	hs := newHarnessOn(t, store.PG{Pool: freshMigratedDatabase(t)})

	// version 1 of c2, version 2 moved to c1, version 3 of every cluster, version 4 back on c1, each move by its owner
	first := doc("web")
	first.Metadata.Scope.Cluster = "c2"
	rec := hs.do(admin, http.MethodPost, "/", map[string]any{"dashboard": first, "visibility": "shared", "message": "made on c2"})
	if rec.Code != http.StatusCreated {
		t.Fatalf("create = %d %s", rec.Code, rec.Body.String())
	}
	var e envelope
	if err := json.Unmarshal(rec.Body.Bytes(), &e); err != nil {
		t.Fatal(err)
	}
	id, next := e.Dashboard.Metadata.ID, e.Dashboard
	for _, s := range []struct {
		p                auth.TokenPayload
		cluster, message string
	}{{admin, "c1", "moved to c1"}, {admin, "*", "of every cluster"}, {admin, "c1", "back on c1"}} {
		next.Metadata.Scope.Cluster = s.cluster
		if rec := hs.do(s.p, http.MethodPut, "/"+id, map[string]any{"dashboard": next, "message": s.message}); rec.Code != http.StatusOK {
			t.Fatalf("save to %s = %d %s", s.cluster, rec.Code, rec.Body.String())
		}
		next.Metadata.Version++
	}
	hs.rows.take()

	type item struct {
		Version   int    `json:"version"`
		Message   string `json:"message"`
		CreatedAt string `json:"created_at"`
	}
	read := func(p auth.TokenPayload) ([]item, string) {
		t.Helper()
		rec := hs.do(p, http.MethodGet, "/"+id+"/versions", nil)
		if rec.Code != http.StatusOK {
			t.Fatalf("%s: versions = %d %s", p.UserID, rec.Code, rec.Body.String())
		}
		listedVersions(t, rec)
		var body struct {
			Items []item `json:"items"`
		}
		if err := json.Unmarshal(rec.Body.Bytes(), &body); err != nil {
			t.Fatal(err)
		}
		return body.Items, rec.Body.String()
	}
	all, _ := read(admin)
	numbers := func(items []item) []int {
		var out []int
		for _, it := range items {
			out = append(out, it.Version)
		}
		return out
	}
	if got := numbers(all); !slices.Equal(got, []int{4, 3, 2, 1}) {
		t.Fatalf("every cluster lists %v", got)
	}
	byVersion := map[int]item{}
	for _, it := range all {
		byVersion[it.Version] = it
	}
	if byVersion[1].Message != "made on c2" || byVersion[3].Message != "of every cluster" {
		t.Fatalf("every cluster reads %+v", all)
	}

	for _, c := range []struct {
		name string
		p    auth.TokenPayload
		want []int
	}{
		{"read on c1 alone", reader, []int{4, 2}},
		{"a grant of c1 limited to namespaces", limited, []int{4, 2}},
		{"read on c1 and c2", readsBoth, []int{4, 2, 1}},
		{"every cluster", admin, []int{4, 3, 2, 1}},
	} {
		items, body := read(c.p)
		if got := numbers(items); !slices.Equal(got, c.want) {
			t.Errorf("%s: versions listed %v, want %v", c.name, got, c.want)
		}
		for v, it := range byVersion {
			if slices.Contains(c.want, v) {
				if !slices.Contains(items, it) {
					t.Errorf("%s: version %d is not listed as it is to every cluster: %+v", c.name, v, items)
				}
				continue
			}
			if strings.Contains(body, it.Message) {
				t.Errorf("%s: the answer holds the message of version %d, left out: %s", c.name, v, body)
			}
			if !slices.ContainsFunc(items, func(listed item) bool { return listed.CreatedAt == it.CreatedAt }) && strings.Contains(body, it.CreatedAt) {
				t.Errorf("%s: the answer holds the time of version %d, left out: %s", c.name, v, body)
			}
		}
	}
	if got := hs.rows.take(); len(got) != 0 {
		t.Fatalf("versions reads left %d audit rows", len(got))
	}
}
