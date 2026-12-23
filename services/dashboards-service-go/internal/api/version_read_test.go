package api

import (
	"encoding/json"
	"net/http"
	"strconv"
	"testing"

	"github.com/junginho0901/kubeast/services/dashboards-service-go/internal/model"
	"github.com/junginho0901/kubeast/services/pkg/auth"
)

type versionAnswer struct {
	Version   int             `json:"version"`
	Dashboard model.Dashboard `json:"dashboard"`
}

// A kept version reads as it was saved, with the dashboard's id and that version's number, beside the current one; a
// version the dashboard does not keep is a 404 and a number that is no version a 400. No read leaves an audit row.
func TestAKeptVersionReadsAsItWasSaved(t *testing.T) {
	hs := newHarness(t)
	created := hs.create(writer, doc("web"), "shared").Dashboard
	id := created.Metadata.ID
	changed := created
	changed.Metadata.Title = "Web, changed"
	if rec := hs.do(writer, http.MethodPut, "/"+id, map[string]any{"dashboard": changed}); rec.Code != http.StatusOK {
		t.Fatalf("update = %d %s", rec.Code, rec.Body.String())
	}
	hs.rows.take()

	for v, title := range map[int]string{1: "Web web", 2: "Web, changed"} {
		rec := hs.do(reader, http.MethodGet, "/"+id+"/versions/"+strconv.Itoa(v), nil)
		if rec.Code != http.StatusOK {
			t.Fatalf("version %d = %d %s", v, rec.Code, rec.Body.String())
		}
		var got versionAnswer
		if err := json.Unmarshal(rec.Body.Bytes(), &got); err != nil {
			t.Fatal(err)
		}
		m := got.Dashboard.Metadata
		if got.Version != v || m.Version != v || m.ID != id || m.Title != title || m.Name != "web" || len(got.Dashboard.Spec.Panels) != 1 {
			t.Errorf("version %d = version %d, metadata %+v, %d panels", v, got.Version, m, len(got.Dashboard.Spec.Panels))
		}
	}
	for _, c := range []struct {
		path   string
		status int
		detail string
	}{
		{"/" + id + "/versions/3", 404, "The dashboard keeps no version 3"},
		{"/" + id + "/versions/0", 400, "The version is not a version number"},
		{"/" + id + "/versions/two", 400, "The version is not a version number"},
		{"/00000000-0000-4000-8000-999999999999/versions/1", 404, "No dashboard has this id"},
	} {
		rec := hs.do(reader, http.MethodGet, c.path, nil)
		if rec.Code != c.status || detail(t, rec) != c.detail {
			t.Errorf("%s = %d %q, want %d %q", c.path, rec.Code, detail(t, rec), c.status, c.detail)
		}
	}
	if got := hs.rows.take(); len(got) != 0 {
		t.Fatalf("version reads left %d audit rows", len(got))
	}
}

// A version is read with resource.dashboard.read on the dashboard's cluster, as the dashboard itself is, a grant there
// limited to namespaces too: another's private dashboard is not there, and a deleted dashboard's versions are not read.
func TestAVersionAsksReadOnTheDashboardsCluster(t *testing.T) {
	hs := newHarness(t)
	shared := hs.create(writer, doc("web"), "shared").Dashboard.Metadata.ID
	private := hs.create(writer, doc("mine"), "private").Dashboard.Metadata.ID
	gone := hs.create(writer, doc("gone"), "shared").Dashboard.Metadata.ID
	if rec := hs.do(writer, http.MethodDelete, "/"+gone, nil); rec.Code != http.StatusNoContent {
		t.Fatalf("delete = %d", rec.Code)
	}
	hs.rows.take()
	for _, c := range []struct {
		name   string
		id     string
		p      auth.TokenPayload
		status int
	}{
		{"no read anywhere", shared, nobody, 404},
		{"read on another cluster", shared, elsewhere, 404},
		{"a grant limited to namespaces", shared, limited, 200},
		{"read on the cluster", shared, reader, 200},
		{"every cluster", shared, admin, 200},
		{"another's private dashboard", private, otherWriter, 404},
		{"the owner's private dashboard", private, writer, 200},
		{"a deleted dashboard", gone, writer, 404},
	} {
		if rec := hs.do(c.p, http.MethodGet, "/"+c.id+"/versions/1", nil); rec.Code != c.status {
			t.Errorf("%s: %d %s, want %d", c.name, rec.Code, rec.Body.String(), c.status)
		}
	}
	if got := hs.rows.take(); len(got) != 0 {
		t.Fatalf("version reads left %d audit rows", len(got))
	}
}
