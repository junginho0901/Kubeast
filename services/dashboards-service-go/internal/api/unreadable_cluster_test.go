package api

import (
	"net/http"
	"strings"
	"testing"

	"github.com/junginho0901/kubeast/services/pkg/audit"
	"github.com/junginho0901/kubeast/services/pkg/auth"
)

// A shared dashboard of a cluster the person cannot read is answered as another's private one and as none: 404 with the
// same body, naming no cluster, in every read, so the answer does not tell that the dashboard exists or where.
func TestADashboardOfAClusterThePersonCannotReadIsNotFoundAndNamesNoCluster(t *testing.T) {
	hs := newHarness(t)
	id := hs.create(writer, doc("web"), "shared").Dashboard.Metadata.ID
	const none = "00000000-0000-4000-8000-999999999999"
	hs.rows.take()
	for _, p := range []string{"", "/scope", "/versions", "/versions/1"} {
		missing := hs.do(elsewhere, http.MethodGet, "/"+none+p, nil)
		for _, who := range []string{"elsewhere", "nobody"} {
			tok := elsewhere
			if who == "nobody" {
				tok = nobody
			}
			rec := hs.do(tok, http.MethodGet, "/"+id+p, nil)
			if rec.Code != http.StatusNotFound || rec.Body.String() != missing.Body.String() || strings.Contains(rec.Body.String(), "c1") {
				t.Errorf("%s GET /{id}%s = %d %s, want the 404 of a dashboard that is none: %s", who, p, rec.Code, rec.Body.String(), missing.Body.String())
			}
		}
	}
	for _, tok := range []string{"elsewhere", "nobody"} {
		p := elsewhere
		if tok == "nobody" {
			p = nobody
		}
		if rec, _ := hs.export(p, id, "classic"); rec.Code != http.StatusNotFound || strings.Contains(rec.Body.String(), "c1") {
			t.Errorf("%s export = %d %s, want 404 naming no cluster", tok, rec.Code, rec.Body.String())
		}
	}
	if got := hs.rows.take(); len(got) != 0 {
		t.Errorf("the refused reads left %d audit rows", len(got))
	}
}

// A write of a shared dashboard by a person with neither write nor read on its cluster is the same 404 naming no cluster;
// the audit row of the failure keeps the cluster. One who reads the cluster and may not write is still refused 403.
func TestAWriteOnAClusterThePersonNeitherReadsNorWritesIsNotFound(t *testing.T) {
	hs := newHarness(t)
	id := hs.create(writer, doc("web"), "shared").Dashboard.Metadata.ID
	hs.rows.take()
	for _, action := range writes {
		method, path, body := hs.writeCall(id, action)
		for name, p := range map[string]auth.TokenPayload{"elsewhere": elsewhere, "nobody": nobody} {
			rec := hs.do(p, method, path, body)
			if rec.Code != http.StatusNotFound || strings.Contains(rec.Body.String(), "c1") || detail(t, rec) != "No dashboard has this id" {
				t.Errorf("%s %s: %d %s, want the 404 of no dashboard", name, action, rec.Code, rec.Body.String())
			}
			row := one(t, hs.rows.take())
			if row.Result != audit.ResultFailure || row.Error != errNotFound || row.Cluster != "c1" || row.TargetID != id {
				t.Errorf("%s %s: row = %+v, want a failure %q of cluster c1", name, action, row, errNotFound)
			}
		}
		rec := hs.do(reader, method, path, body)
		if rec.Code != http.StatusForbidden {
			t.Errorf("a reader of the cluster, %s: %d %s, want 403", action, rec.Code, rec.Body.String())
		}
		hs.rows.take()
	}
}
