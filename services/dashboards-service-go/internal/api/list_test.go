package api

import (
	"encoding/json"
	"fmt"
	"math/rand/v2"
	"net/http"
	"net/url"
	"slices"
	"testing"

	"github.com/go-chi/chi/v5"

	"github.com/junginho0901/kubeast/services/pkg/auth"
)

// The list answers a page at the limit and the cursor of the next one: following them reaches every dashboard the
// person may read, and no other, whatever the others around them.
func TestTheListPagesToEveryReadableDashboard(t *testing.T) {
	hs := newHarness(t)
	var want []string
	for i := 0; i < 5; i++ {
		e := hs.create(writer, doc(fmt.Sprintf("ours-%d", i)), "shared")
		want = append(want, e.Dashboard.Metadata.Name)
	}
	for i := 0; i < 3; i++ {
		d := doc(fmt.Sprintf("theirs-%d", i))
		d.Metadata.Scope.Cluster = "c2"
		hs.create(elsewhere, d, "shared")
		hs.create(otherWriter, doc(fmt.Sprintf("private-%d", i)), "private")
	}
	hs.h = withListLimit(t, hs, 2)
	var got []string
	path := "/"
	for pages := 1; ; pages++ {
		rec := hs.do(reader, http.MethodGet, path, nil)
		var list struct {
			Items []summary `json:"items"`
			Total int       `json:"total"`
			More  bool      `json:"more"`
			Next  string    `json:"next"`
		}
		if err := json.Unmarshal(rec.Body.Bytes(), &list); err != nil || rec.Code != http.StatusOK {
			t.Fatalf("page %d = %d %s", pages, rec.Code, rec.Body.String())
		}
		if list.Total != len(list.Items) || list.More != (list.Next != "") || len(list.Items) > 2 || pages > 5 {
			t.Fatalf("page %d = %+v", pages, list)
		}
		for _, it := range list.Items {
			got = append(got, it.Name)
		}
		if list.Next == "" {
			break
		}
		path = "/?after=" + url.QueryEscape(list.Next)
	}
	slices.Sort(got)
	if !slices.Equal(got, want) {
		t.Fatalf("the pages list %v, want %v", got, want)
	}
	if rec := hs.do(reader, http.MethodGet, "/?after=nothing-a-list-gave", nil); rec.Code != http.StatusBadRequest {
		t.Fatalf("a cursor no list gave = %d %s", rec.Code, rec.Body.String())
	}
	if n := len(hs.rows.take()); n != 0 {
		t.Fatalf("lists left %d rows", n)
	}
}

// withListLimit is the harness's API with another list limit on the same store and rows.
func withListLimit(t *testing.T, hs *harness, limit int) http.Handler {
	t.Helper()
	a := &API{Store: hs.store, Audit: hs.rows, ListLimit: limit, NewID: func() string { return "unused" }}
	r := chi.NewRouter()
	a.Routes(r, func(next http.Handler) http.Handler { return next })
	return r
}

// readableClusters says of each cluster what the check of one dashboard says: read there, by its entry or every
// cluster's, and a grant there not limited to no namespace (one limited to namespaces reads), for random grants and
// clusters.
func TestReadableClustersIsTheCheckOfEachDashboard(t *testing.T) {
	rng := rand.New(rand.NewPCG(4, 12))
	keys := []string{"*", "c1", "c2", "c3", ""}
	perms := [][]string{nil, {PermRead}, {"resource.*.read"}, {"*"}, {PermWrite}, {"menu.dashboard"}}
	scopes := [][]string{{"web"}, {"web", "api"}, {}}
	for i := 0; i < 2000; i++ {
		p := auth.TokenPayload{UserID: "u", Perms: auth.PermissionMatrix{}, Namespaces: map[string][]string{}}
		for _, k := range keys {
			if rng.IntN(2) == 0 {
				p.Perms[k] = perms[rng.IntN(len(perms))]
			}
			if rng.IntN(4) == 0 {
				p.Namespaces[k] = scopes[rng.IntN(len(scopes))]
			}
		}
		set := readableClusters(p)
		for _, c := range append(keys, "c4") {
			if want := may(p, PermRead, c) && !limitedToNone(p, c); set.Has(c) != want {
				t.Fatalf("%+v %+v: cluster %q readable %v, set %+v says %v", p.Perms, p.Namespaces, c, want, set, set.Has(c))
			}
		}
	}
}

// A caller that shows a few rows asks for that many, and no more than the list's own limit is ever answered.
func TestTheListTakesALimitUpToItsOwn(t *testing.T) {
	hs := newHarness(t)
	h := withListLimit(t, hs, 3)
	for i := 0; i < 5; i++ {
		hs.create(writer, doc(fmt.Sprintf("limited-%d", i)), "shared")
	}
	hs.h = h
	list := func(query string) (int, int) {
		rec := hs.do(reader, http.MethodGet, query, nil)
		var out struct {
			Items []json.RawMessage `json:"items"`
		}
		_ = json.Unmarshal(rec.Body.Bytes(), &out)
		return rec.Code, len(out.Items)
	}
	for query, want := range map[string]int{"/?limit=2": 2, "/?limit=1000": 3, "/": 3} {
		if code, n := list(query); code != http.StatusOK || n != want {
			t.Errorf("%s = %d with %d rows, want %d", query, code, n, want)
		}
	}
	for _, query := range []string{"/?limit=0", "/?limit=-1", "/?limit=x"} {
		if code, _ := list(query); code != http.StatusBadRequest {
			t.Errorf("%s = %d, want 400", query, code)
		}
	}
}
