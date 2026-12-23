package grafana

import (
	"encoding/json"
	"reflect"
	"testing"
)

// The heatmap, histogram, bar chart and pie chart panels of a classic dashboard: each imports as the kind the screens
// draw with its options as Grafana names them (the screens read those names, see frontend panels/distribution.ts), and
// exports back as the same type and options.
func TestDistributionKinds_ClassicOptionsGoInAndOutByTheirGrafanaNames(t *testing.T) {
	const classic = `{
  "title": "Distribution", "schemaVersion": 41, "time": {"from": "now-6h", "to": "now"},
  "panels": [
    {"id": 1, "type": "heatmap", "title": "Latency", "gridPos": {"x": 0, "y": 0, "w": 12, "h": 8},
     "targets": [{"refId": "A", "datasource": {"type": "prometheus", "uid": "p"}, "expr": "sum by (le) (rate(x_bucket[$__rate_interval]))", "format": "heatmap"}],
     "options": {"calculate": false, "rowsFrame": {"layout": "auto"}, "yAxis": {"reverse": true}, "cellGap": 2, "legend": {"show": false}, "color": {"scheme": "Oranges", "mode": "scheme"}}},
    {"id": 2, "type": "histogram", "title": "Spread", "gridPos": {"x": 12, "y": 0, "w": 12, "h": 8},
     "targets": [{"refId": "A", "datasource": {"type": "prometheus", "uid": "p"}, "expr": "up"}],
     "options": {"bucketCount": 20, "bucketOffset": 0, "combine": true, "legend": {"showLegend": true}}},
    {"id": 3, "type": "barchart", "title": "Bars", "gridPos": {"x": 0, "y": 8, "w": 12, "h": 8},
     "targets": [{"refId": "A", "datasource": {"type": "prometheus", "uid": "p"}, "expr": "up", "instant": true}],
     "options": {"orientation": "horizontal", "showValue": "always", "barWidth": 0.5, "xField": "pod", "stacking": "none"}},
    {"id": 4, "type": "piechart", "title": "Share", "gridPos": {"x": 12, "y": 8, "w": 12, "h": 8},
     "targets": [{"refId": "A", "datasource": {"type": "prometheus", "uid": "p"}, "expr": "up", "instant": true}],
     "options": {"pieType": "donut", "displayLabels": ["percent"], "reduceOptions": {"calcs": ["mean"]}, "legend": {"showLegend": true, "values": ["value"]}}}
  ]
}`
	d, report, err := Import([]byte(classic))
	if err != nil {
		t.Fatal(err)
	}
	want := map[string]string{"p1": "heatmap", "p2": "histogram", "p3": "barchart", "p4": "piechart"}
	for _, f := range report.Unsupported {
		t.Errorf("unsupported: %+v", f)
	}
	var original struct {
		Panels []struct {
			ID      int             `json:"id"`
			Options json.RawMessage `json:"options"`
		} `json:"panels"`
	}
	if err := json.Unmarshal([]byte(classic), &original); err != nil {
		t.Fatal(err)
	}
	sameJSON := func(a, b []byte) bool {
		var x, y any
		if json.Unmarshal(a, &x) != nil || json.Unmarshal(b, &y) != nil {
			return false
		}
		return reflect.DeepEqual(x, y)
	}
	for _, p := range original.Panels {
		id := "p" + string(rune('0'+p.ID))
		got, ok := d.Spec.Panels[id]
		if !ok {
			t.Fatalf("panel %s missing; have %v", id, keysOf(d.Spec.Panels))
		}
		if got.Kind != want[id] {
			t.Errorf("panel %s kind = %q, want %q", id, got.Kind, want[id])
		}
		if !sameJSON(got.Options, p.Options) {
			t.Errorf("panel %s options = %s, want %s", id, got.Options, p.Options)
		}
		if len(got.Queries) != 1 || got.Queries[0].Store != "prometheus" {
			t.Errorf("panel %s queries = %+v", id, got.Queries)
		}
	}
	if q := d.Spec.Panels["p3"].Queries[0]; !q.Instant {
		t.Errorf("the bar chart's instant query lost its instant: %+v", q)
	}
	out, _, err := Export(d)
	if err != nil {
		t.Fatal(err)
	}
	var exported struct {
		Panels []struct {
			ID      int             `json:"id"`
			Type    string          `json:"type"`
			Options json.RawMessage `json:"options"`
		} `json:"panels"`
	}
	if err := json.Unmarshal(out, &exported); err != nil {
		t.Fatal(err)
	}
	if len(exported.Panels) != 4 {
		t.Fatalf("exported %d panels, want 4", len(exported.Panels))
	}
	for i, p := range exported.Panels {
		if p.Type != want["p"+string(rune('0'+original.Panels[i].ID))] || !sameJSON(p.Options, original.Panels[i].Options) {
			t.Errorf("exported panel %d = %s %s, want the type and options it came with", i, p.Type, p.Options)
		}
	}
}
