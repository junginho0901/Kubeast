package api

import (
	"context"
	"encoding/json"
	"net/http"
	"testing"

	"github.com/junginho0901/kubeast/services/dashboards-service-go/internal/store"
	"github.com/junginho0901/kubeast/services/pkg/auth"
)

// fullReads counts the reads of a whole dashboard (Get) the API makes.
type fullReads struct {
	*memStore
	gets int
}

func (s *fullReads) Get(ctx context.Context, id string) (store.Dashboard, error) {
	s.gets++
	return s.memStore.Get(ctx, id)
}

// GET /{id}/scope is the query pool's question (k8s-service query_pool_dashboards.go): whether the person may read the
// dashboard, answered as GET /{id} answers it, and its scope, read from the dashboard's metadata alone. A dashboard at
// the stored cap is answered in a few bytes, and its document is not read.
func TestTheScopeOfADashboardAtTheStoredCapIsAnsweredInAFewBytes(t *testing.T) {
	hs := newHarness(t)
	id := "00000000-0000-4000-8000-000000000911"
	storeAtTheCap(t, hs, id, "<")
	st := &fullReads{memStore: hs.store}
	a := &API{Store: st, Audit: hs.rows, Keep: store.Retention{Keep: 50}}
	for _, p := range []auth.TokenPayload{reader, limited, admin} {
		rec := serveAs(a, p, http.MethodGet, "/"+id+"/scope", nil)
		if rec.Code != http.StatusOK || rec.Body.Len() > 256 {
			t.Fatalf("%s: GET /{id}/scope = %d, %d bytes %.200s", p.UserID, rec.Code, rec.Body.Len(), rec.Body.String())
		}
		var got struct {
			ID    string `json:"id"`
			Scope struct {
				Cluster string `json:"cluster"`
			} `json:"scope"`
		}
		if err := json.Unmarshal(rec.Body.Bytes(), &got); err != nil || got.ID != id || got.Scope.Cluster != "c1" {
			t.Fatalf("%s: GET /{id}/scope = %s (%v)", p.UserID, rec.Body.String(), err)
		}
	}
	if st.gets != 0 {
		t.Errorf("the scope reads read the whole dashboard %d times", st.gets)
	}
}

// The scope is refused as the dashboard is: 400 for an id that is no UUID, 404 for none and for another's private one,
// and for one on a cluster the person cannot read, 403 for a grant limited to no namespace there.
func TestTheScopeIsRefusedAsTheDashboardIs(t *testing.T) {
	hs := newHarness(t)
	private := hs.create(writer, doc("mine"), "private").Dashboard.Metadata.ID
	shared := hs.create(writer, doc("ours"), "shared").Dashboard.Metadata.ID
	none := auth.TokenPayload{UserID: "u-none", Perms: auth.PermissionMatrix{"c1": {"resource.*.read"}}, Namespaces: map[string][]string{"c1": {}}}
	for _, c := range []struct {
		name string
		p    auth.TokenPayload
		path string
		want int
	}{
		{"an id that is no UUID", reader, "/not-a-uuid/scope", http.StatusBadRequest},
		{"no dashboard", reader, "/00000000-0000-4000-8000-0000000009ff/scope", http.StatusNotFound},
		{"another's private one", reader, "/" + private + "/scope", http.StatusNotFound},
		{"its owner's private one", writer, "/" + private + "/scope", http.StatusOK},
		{"no read on its cluster", elsewhere, "/" + shared + "/scope", http.StatusNotFound},
		{"a grant limited to no namespace", none, "/" + shared + "/scope", http.StatusForbidden},
	} {
		got, read := hs.do(c.p, http.MethodGet, c.path, nil), hs.do(c.p, http.MethodGet, c.path[:len(c.path)-len("/scope")], nil)
		if got.Code != c.want || got.Code != read.Code {
			t.Errorf("%s: GET /{id}/scope = %d %s, GET /{id} = %d, want %d both", c.name, got.Code, got.Body.String(), read.Code, c.want)
		}
	}
	if rows := hs.rows.take(); len(rows) != 0 {
		t.Errorf("a scope read wrote %d audit rows", len(rows))
	}
}
