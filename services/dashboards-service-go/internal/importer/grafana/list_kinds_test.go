package grafana

import (
	"encoding/json"
	"testing"

	"github.com/junginho0901/kubeast/services/dashboards-service-go/internal/model"
)

// The panel types of Grafana's lists, node graph and datagrid are kinds of the model, so a classic dashboard that holds
// them is imported as drawn panels with their options as written, and goes out again under the same type.
const listKindsDashboard = `{
  "schemaVersion": 39, "title": "Lists", "uid": "lists1", "time": {"from": "now-6h", "to": "now"},
  "panels": [
    {"id": 1, "type": "alertlist", "title": "Alerts", "gridPos": {"x": 0, "y": 0, "w": 12, "h": 8},
     "options": {"maxItems": 5, "stateFilter": {"firing": true, "normal": false}, "alertName": "disk"}},
    {"id": 2, "type": "dashlist", "title": "Dashboards", "gridPos": {"x": 12, "y": 0, "w": 12, "h": 8},
     "options": {"showStarred": true, "query": "cpu", "tags": ["ops"], "maxItems": 7}},
    {"id": 3, "type": "annolist", "title": "Annotations", "gridPos": {"x": 0, "y": 8, "w": 12, "h": 8},
     "options": {"limit": 6, "onlyInTimeRange": true}},
    {"id": 4, "type": "nodeGraph", "title": "Map", "gridPos": {"x": 12, "y": 8, "w": 12, "h": 8},
     "options": {"namespace": "$ns"}},
    {"id": 5, "type": "datagrid", "title": "Grid", "gridPos": {"x": 0, "y": 16, "w": 12, "h": 8},
     "targets": [{"refId": "A", "expr": "up"}]}
  ]
}`

func TestListKindsImportAsDrawnKindsAndExportUnderTheirType(t *testing.T) {
	d, rep, err := Import([]byte(listKindsDashboard))
	if err != nil {
		t.Fatalf("Import: %v", err)
	}
	if len(rep.Unsupported) != 0 {
		t.Errorf("none of the five is a plugin panel: %+v", rep.Unsupported)
	}
	want := map[string]string{"p1": "alertlist", "p2": "dashlist", "p3": "annolist", "p4": "nodeGraph", "p5": "datagrid"}
	for name, kind := range want {
		p, ok := d.Spec.Panels[name]
		if !ok {
			t.Fatalf("panel %s missing; have %v", name, keysOf(d.Spec.Panels))
		}
		if p.Kind != kind {
			t.Errorf("%s kind = %q, want %q", name, p.Kind, kind)
		}
	}
	var opts map[string]any
	if err := json.Unmarshal(d.Spec.Panels["p1"].Options, &opts); err != nil || opts["maxItems"] != float64(5) || opts["alertName"] != "disk" {
		t.Errorf("the alert list keeps its options as written: %v %v", opts, err)
	}
	if err := json.Unmarshal(d.Spec.Panels["p2"].Options, &opts); err != nil || opts["showStarred"] != true {
		t.Errorf("an option the console does not read stays in the file: %v %v", opts, err)
	}
	if got := d.Spec.Panels["p5"].Queries; len(got) != 1 || got[0].Expr != "up" {
		t.Errorf("a datagrid keeps its query: %+v", got)
	}
	if problems := model.Validate(d); len(problems) != 0 {
		t.Errorf("the imported dashboard is a valid document: %v", problems)
	}
	out, _, err := Export(d)
	if err != nil {
		t.Fatalf("Export: %v", err)
	}
	var back struct {
		Panels []struct {
			Type string `json:"type"`
		} `json:"panels"`
	}
	if err := json.Unmarshal(out, &back); err != nil {
		t.Fatal(err)
	}
	got := map[string]bool{}
	for _, p := range back.Panels {
		got[p.Type] = true
	}
	for _, kind := range want {
		if !got[kind] {
			t.Errorf("the export has no %s panel: %v", kind, got)
		}
	}
}
