package api

import (
	"encoding/json"
	"net/http"
	"testing"

	"github.com/junginho0901/kubeast/services/dashboards-service-go/internal/model"
	"github.com/junginho0901/kubeast/services/dashboards-service-go/internal/store"
)

// On PostgreSQL, which gives the stored document back through jsonb (keys of each object in its own order), a file that
// holds editable: false comes in locked and is unlocked by a PUT and by a patch of the lock alone.
func TestPostgres_AnImportedLockedDashboardIsUnlockedByPutAndByPatch(t *testing.T) {
	onPG := newHarnessOn(t, store.PG{Pool: freshMigratedDatabase(t)})
	src := `{"title":"Fixed","schemaVersion":39,"editable":false,"panels":[{"id":1,"type":"timeseries","title":"Up","gridPos":{"x":0,"y":0,"w":6,"h":4},` +
		`"options":{"legend":{"calcs":[],"placement":"bottom","showLegend":true,"displayMode":"list"},"tooltip":{"sort":"none","mode":"single"}},` +
		`"targets":[{"refId":"A","expr":"up"}]}]}`
	for i, way := range []string{"put", "patch"} {
		rec, got := onPG.importDoc(writer, map[string]any{"grafana": json.RawMessage(src), "folder": way, "cluster": "c1", "name": way + "-" + string(rune('a'+i))})
		if rec.Code != http.StatusCreated || !got.Dashboard.Locked() {
			t.Fatalf("%s: import = %d %.300s", way, rec.Code, rec.Body.String())
		}
		id := got.Dashboard.Metadata.ID
		stored := onPG.get(writer, id).Dashboard
		if way == "put" {
			d := sortedKeys(t, stored)
			d.Spec.Ext[model.ExtEditable] = json.RawMessage("true")
			if rec, out := onPG.put(writer, d, "private"); rec.Code != http.StatusOK || out.Dashboard.Locked() {
				t.Fatalf("unlock by put = %d %.300s", rec.Code, rec.Body.String())
			}
			continue
		}
		ops := operations(t, `[{"op":"replace","path":"/spec/ext/editable","value":true}]`)
		if rec, out := onPG.patchDoc(writer, id, map[string]any{"version": stored.Metadata.Version, "operations": ops}); rec.Code != http.StatusOK || out.Dashboard.Locked() {
			t.Fatalf("unlock by patch = %d %.300s", rec.Code, rec.Body.String())
		}
	}
}
