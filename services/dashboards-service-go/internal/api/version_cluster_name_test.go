package api

import (
	"encoding/json"
	"net/http"
	"strings"
	"testing"

	"github.com/junginho0901/kubeast/services/dashboards-service-go/internal/model"
	"github.com/junginho0901/kubeast/services/pkg/auth"
)

// With with_cluster=1 the versions list names each version's cluster, of the versions the person may read alone; and a
// read of a dashboard of every cluster names each library panel's cluster, a dashboard of one cluster none.
func TestTheClustersOfVersionsAndLibraryPanelsAreNamedForAWayInThatAsksThem(t *testing.T) {
	hs := newHarness(t)
	first := doc("web")
	first.Metadata.Scope.Cluster = "*"
	id := hs.create(admin, first, "shared").Dashboard.Metadata.ID
	rec := hs.do(admin, http.MethodGet, "/"+id+"/versions?with_cluster=1", nil)
	var list struct{ Items []map[string]any }
	if err := json.Unmarshal(rec.Body.Bytes(), &list); err != nil || len(list.Items) != 1 || list.Items[0]["cluster"] != "*" {
		t.Fatalf("versions with clusters = %d %s", rec.Code, rec.Body.String())
	}
	listedVersions(t, hs.do(admin, http.MethodGet, "/"+id+"/versions", nil)) // fails on an item that names one

	// a dashboard of every cluster links a panel of every cluster, which its owner then moves to one
	body := map[string]any{"name": "moved", "cluster": "*", "visibility": "shared", "panel": libPanel("up")}
	made := hs.do(admin, http.MethodPost, "/library-panels", body)
	var moved libraryEnvelope
	if err := json.Unmarshal(made.Body.Bytes(), &moved); err != nil || made.Code != http.StatusCreated {
		t.Fatalf("create library panel = %d %s", made.Code, made.Body.String())
	}
	every := linkedDoc("every", moved.ID, "p")
	every.Metadata.Scope.Cluster = "*"
	all := hs.create(admin, every, "shared").Dashboard.Metadata.ID
	body["cluster"], body["version"] = "c1", 1
	if rec := hs.do(admin, http.MethodPut, "/library-panels/"+moved.ID, body); rec.Code != http.StatusOK {
		t.Fatalf("move library panel = %d %s", rec.Code, rec.Body.String())
	}
	if got := hs.get(admin, all).Dashboard.Spec.Panels["p"].Library; got == nil || got.Cluster != "c1" {
		t.Fatalf("library link of a dashboard of every cluster = %+v", got)
	}
	lib := hs.createLibrary(admin, "cpu", "shared", libPanel("up"))
	one := hs.create(writer, linkedDoc("one", lib.ID, "p"), "shared").Dashboard.Metadata.ID
	if got := hs.get(writer, one).Dashboard.Spec.Panels["p"].Library; got == nil || got.Cluster != "" {
		t.Fatalf("library link of a dashboard of one cluster = %+v", got)
	}
	// its owner moves the panel to another cluster: the dashboard of one cluster then says whose it is
	moving := map[string]any{"name": "cpu", "cluster": "c2", "visibility": "shared", "panel": libPanel("up"), "version": 1}
	if rec := hs.do(admin, http.MethodPut, "/library-panels/"+lib.ID, moving); rec.Code != http.StatusOK {
		t.Fatalf("move the linked library panel = %d %s", rec.Code, rec.Body.String())
	}
	if got := hs.get(admin, one).Dashboard.Spec.Panels["p"].Library; got == nil || got.Cluster != "c2" {
		t.Fatalf("library link of a panel moved to another cluster = %+v", got)
	}

	// a writer who may not read the panel any more is refused a save without a word of the panel
	refused := func(p auditPerson, change func(*model.Dashboard)) {
		t.Helper()
		d := hs.get(p, one).Dashboard
		change(&d)
		rec := hs.do(p, http.MethodPut, "/"+one, map[string]any{"dashboard": d, "message": "m"})
		if body := rec.Body.String(); rec.Code != http.StatusBadRequest || !strings.Contains(body, "unlink the panel") ||
			strings.Contains(body, `\"cpu\"`) || strings.Contains(body, "c2") || strings.Contains(body, "dashboards use") {
			t.Fatalf("save beside a panel that cannot be read = %d %s", rec.Code, body)
		}
	}
	refused(writer, func(d *model.Dashboard) {
		own := d.Spec.Panels["p"]
		own.Title = "mine"
		d.Spec.Panels["p"] = own
	})
	// an export says that nothing of it was written, not that its content was
	exported := hs.do(writer, http.MethodGet, "/"+one+"/export", nil)
	if body := exported.Body.String(); exported.Code != http.StatusOK || !strings.Contains(body, "written as an empty panel") || strings.Contains(body, "with its content as of now") {
		t.Fatalf("export of a panel that cannot be read = %d %s", exported.Code, body)
	}
	both := writer
	both.Perms = auth.PermissionMatrix{"c1": writer.Perms["c1"], "c3": writer.Perms["c1"]}
	refused(both, func(d *model.Dashboard) { d.Metadata.Scope.Cluster = "c3" })
}
