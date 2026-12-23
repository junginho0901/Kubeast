package grafana

import (
	"encoding/json"
	"os"
	"regexp"
	"strings"
	"testing"

	"github.com/junginho0901/kubeast/services/dashboards-service-go/internal/model"
)

// Grafana's state timeline, status history, trend, XY chart and candlestick panels: the screens draw them (the five
// kinds are in the frontend's DRAWN_KINDS), so an import keeps each kind, its options under Grafana's names and the
// custom field config the panel reads, and an export writes them back where Grafana reads them.

const stateKindsDashboard = `{
  "uid": "state-kinds", "title": "State kinds", "schemaVersion": 41, "panels": [
    {"id": 1, "type": "state-timeline", "title": "Pods", "gridPos": {"x":0,"y":0,"w":24,"h":8},
     "targets": [{"refId":"A","expr":"kube_pod_status_ready","datasource":{"type":"prometheus","uid":"p"}}],
     "fieldConfig": {"defaults": {"custom": {"fillOpacity": 70, "lineWidth": 1, "hideFrom": {"legend": false}}, "mappings": [{"type":"value","options":{"1":{"text":"Ready","color":"green","index":0}}}]}, "overrides": []},
     "options": {"mergeValues": true, "showValue": "auto", "alignValue": "left", "rowHeight": 0.9, "legend": {"showLegend": true, "displayMode": "list", "placement": "bottom"}}},
    {"id": 2, "type": "status-history", "title": "Nodes", "gridPos": {"x":0,"y":8,"w":24,"h":8},
     "targets": [{"refId":"A","expr":"kube_node_status_condition","datasource":{"type":"prometheus","uid":"p"}}],
     "fieldConfig": {"defaults": {"custom": {"fillOpacity": 70, "lineWidth": 1}}, "overrides": []},
     "options": {"showValue": "never", "rowHeight": 0.7, "colWidth": 0.8, "legend": {"showLegend": false, "displayMode": "list", "placement": "bottom"}}},
    {"id": 3, "type": "trend", "title": "Latency by load", "gridPos": {"x":0,"y":16,"w":12,"h":8},
     "targets": [{"refId":"A","expr":"sum(rate(a[5m]))","datasource":{"type":"prometheus","uid":"p"}},{"refId":"B","expr":"sum(rate(b[5m]))","datasource":{"type":"prometheus","uid":"p"}}],
     "fieldConfig": {"defaults": {"custom": {"drawStyle": "line", "lineWidth": 2, "showPoints": "always"}}, "overrides": []},
     "options": {"xField": "A", "legend": {"showLegend": true, "displayMode": "list", "placement": "bottom"}}},
    {"id": 4, "type": "xychart", "title": "CPU against rps", "gridPos": {"x":12,"y":16,"w":12,"h":8},
     "targets": [{"refId":"A","expr":"sum(rate(a[5m]))","datasource":{"type":"prometheus","uid":"p"}},{"refId":"B","expr":"sum(rate(b[5m]))","datasource":{"type":"prometheus","uid":"p"}}],
     "fieldConfig": {"defaults": {"custom": {"show": "points", "pointSize": {"fixed": 6, "min": 3, "max": 20}, "lineWidth": 1}}, "overrides": []},
     "pluginVersion": "13.0.0",
     "options": {"mapping": "manual", "series": [{"frame": {"matcher": {"id": "byIndex", "options": 0}}, "x": {"matcher": {"id": "byName", "options": "A"}}, "y": {"matcher": {"id": "byName", "options": "B"}}}], "legend": {"showLegend": true, "displayMode": "list", "placement": "bottom"}}},
    {"id": 5, "type": "candlestick", "title": "Price", "gridPos": {"x":0,"y":24,"w":24,"h":8},
     "targets": [{"refId":"A","expr":"price","datasource":{"type":"prometheus","uid":"p"}}],
     "fieldConfig": {"defaults": {"custom": {"lineWidth": 1}}, "overrides": []},
     "options": {"mode": "candles+volume", "candleStyle": "candles", "colorStrategy": "open-close", "includeAllFields": false, "fields": {"open": "o", "high": "h", "low": "l", "close": "c", "volume": "v"}}}
  ]}`

func TestStateKinds_ImportKeepsEachKindAndItsOptions(t *testing.T) {
	d, report, err := Import([]byte(stateKindsDashboard))
	if err != nil {
		t.Fatal(err)
	}
	if len(report.Unsupported) != 0 {
		t.Errorf("unsupported: %v", report.Unsupported)
	}
	for _, kind := range []string{"state-timeline", "status-history", "trend", "xychart", "candlestick"} {
		found := false
		for _, p := range d.Spec.Panels {
			if p.Kind == kind {
				found = true
				checkKeptPanel(t, kind, p.Options, len(p.Queries))
			}
		}
		if !found {
			t.Fatalf("no %s panel in %v", kind, d.Spec.Panels)
		}
	}
}

func checkKeptPanel(t *testing.T, kind string, options json.RawMessage, queries int) {
	t.Helper()
	var opts map[string]any
	if err := json.Unmarshal(options, &opts); err != nil || len(opts) == 0 {
		t.Errorf("%s: options not kept: %v %s", kind, err, options)
	}
	if queries == 0 {
		t.Errorf("%s: no queries", kind)
	}
}

func TestStateKinds_ExportWritesThemBackWhereGrafanaReadsThem(t *testing.T) {
	first, again, out := importExport(t, "state kinds", []byte(stateKindsDashboard))
	// the one thing the export adds: an XY chart of several queries is joined by time so Grafana finds x and y in one frame
	xy := first.Spec.Panels["p4"]
	xy.Transforms = []model.Transform{{ID: "joinByField", Options: json.RawMessage(`{"byField":"Time","mode":"outer"}`)}}
	first.Spec.Panels["p4"] = xy
	if diff := diffPaths("", withoutSource(t, first), withoutSource(t, again), 8); len(diff) > 0 {
		t.Errorf("the export imports differently at %v", diff)
	}
	var doc struct {
		Panels []struct {
			Type        string         `json:"type"`
			Options     map[string]any `json:"options"`
			FieldConfig struct {
				Defaults struct {
					Custom map[string]any `json:"custom"`
				} `json:"defaults"`
			} `json:"fieldConfig"`
		} `json:"panels"`
	}
	if err := json.Unmarshal(out, &doc); err != nil {
		t.Fatal(err)
	}
	got := map[string]int{}
	for _, p := range doc.Panels {
		got[p.Type]++
		if len(p.Options) == 0 {
			t.Errorf("%s: the export dropped the options", p.Type)
		}
		switch p.Type {
		case "state-timeline":
			if p.Options["mergeValues"] != true || p.Options["rowHeight"] != 0.9 || p.FieldConfig.Defaults.Custom["fillOpacity"] != float64(70) {
				t.Errorf("state-timeline lost its options: %v %v", p.Options, p.FieldConfig.Defaults.Custom)
			}
		case "status-history":
			if p.Options["colWidth"] != 0.8 || p.Options["showValue"] != "never" {
				t.Errorf("status-history lost its options: %v", p.Options)
			}
		case "trend":
			if p.Options["xField"] != "A" || p.FieldConfig.Defaults.Custom["showPoints"] != "always" {
				t.Errorf("trend lost its options: %v %v", p.Options, p.FieldConfig.Defaults.Custom)
			}
		case "xychart":
			s, _ := p.Options["series"].([]any)
			if len(s) == 0 {
				t.Fatalf("xychart lost its series mapping: %v", p.Options)
			}
			first, _ := s[0].(map[string]any)
			x, _ := first["x"].(map[string]any)
			matcher, _ := x["matcher"].(map[string]any)
			if p.Options["mapping"] != "manual" || len(s) != 1 || matcher["options"] != "A" || first["y"] == nil || first["frame"] == nil {
				t.Errorf("xychart lost its series mapping: %v", p.Options)
			}
		case "candlestick":
			fields, _ := p.Options["fields"].(map[string]any)
			if fields["open"] != "o" || fields["volume"] != "v" || p.Options["candleStyle"] != "candles" {
				t.Errorf("candlestick lost its options: %v", p.Options)
			}
		}
	}
	for _, k := range []string{"state-timeline", "status-history", "trend", "xychart", "candlestick"} {
		if got[k] != 1 {
			t.Errorf("the export holds %d %s panels, want 1", got[k], k)
		}
	}
}

// The screens' list of drawn kinds is the one the model, the schema and the export's panel titles know.
func TestStateKinds_TheModelTheSchemaAndTheScreensAgree(t *testing.T) {
	schema, err := os.ReadFile("../../../schema/dashboard.v1alpha1.json")
	if err != nil {
		t.Fatal(err)
	}
	drawn := drawnKinds(t)
	for _, k := range []string{"state-timeline", "status-history", "trend", "xychart", "candlestick"} {
		if !drawn[k] {
			t.Errorf("the screens do not draw %s", k)
		}
		if !strings.Contains(string(schema), `"`+k+`"`) {
			t.Errorf("the schema has no kind %s", k)
		}
	}
	if !regexp.MustCompile(`"candlestick": "Candlestick"`).Match(mustRead(t, "export_share.go")) {
		t.Error("the shared export does not title a candlestick panel")
	}
}

// An XY chart made in Kubeast reaches Grafana with what its mapping needs (xychart utils.ts, v13.4.0, measured on
// Grafana 13.4.0): a join by time so the x and the ys are in one frame, whatever the number of queries; the auto
// mapping with the x when every other number field is a y, since a manual series configuration makes one series; a
// named y stays manual with its frame, x and y. A panel that already has transformations keeps just those.
func TestStateKinds_AnXYChartMadeHereIsReadByGrafana(t *testing.T) {
	d, _, err := Import([]byte(stateKindsDashboard))
	if err != nil {
		t.Fatal(err)
	}
	made := d.Spec.Panels["p4"]
	made.Options = json.RawMessage(`{"mapping":"manual","series":[{"frame":{"matcher":{"id":"byIndex","options":0}},"x":{"matcher":{"id":"byName","options":"A"}},"y":{"matcher":{"id":"byType","options":"number"}}}]}`)
	made.Transforms = nil
	own := made
	own.Transforms = []model.Transform{{ID: "organize"}}
	oneQuery := made
	oneQuery.Queries = made.Queries[:1]
	named := made
	named.Options = json.RawMessage(`{"mapping":"manual","series":[{"frame":{"matcher":{"id":"byIndex","options":0}},"x":{"matcher":{"id":"byName","options":"A"}},"y":{"matcher":{"id":"byName","options":"B"}}}]}`)
	d.Spec.Panels["p4"] = made
	d.Spec.Panels["p5x"] = own
	d.Spec.Panels["p6x"] = oneQuery
	d.Spec.Panels["p7x"] = named
	for i, name := range []string{"p5x", "p6x", "p7x"} {
		d.Spec.Layout.Items = append(d.Spec.Layout.Items, model.LayoutItem{Panel: name, X: 0, Y: 99 + 6*i, W: 12, H: 6})
	}
	out, _, err := Export(d)
	if err != nil {
		t.Fatal(err)
	}
	var doc struct {
		Panels []struct {
			ID      int            `json:"id"`
			Type    string         `json:"type"`
			Options map[string]any `json:"options"`
			Trans   []struct {
				ID string `json:"id"`
			} `json:"transformations"`
		} `json:"panels"`
	}
	if err := json.Unmarshal(out, &doc); err != nil {
		t.Fatal(err)
	}
	joined, others, auto, manual := 0, 0, 0, 0
	for _, p := range doc.Panels {
		if p.Type != "xychart" {
			continue
		}
		series, _ := p.Options["series"].([]any)
		first, _ := series[0].(map[string]any)
		if first["x"] == nil {
			t.Errorf("xychart %d: no x matcher in %v", p.ID, p.Options)
		}
		switch p.Options["mapping"] {
		case "auto":
			// every other number field is a y, as Kubeast draws it: the series carries no frame and no y
			auto++
			if first["frame"] != nil || first["y"] != nil {
				t.Errorf("xychart %d: auto mapping with a frame or y: %v", p.ID, p.Options)
			}
		case "manual":
			// a named y is one series of Grafana's: written with the frame, x and y it needs
			manual++
			for _, k := range []string{"frame", "y"} {
				if first[k] == nil {
					t.Errorf("xychart %d: no %s matcher in %v", p.ID, k, p.Options)
				}
			}
		default:
			t.Errorf("xychart %d: mapping %v", p.ID, p.Options["mapping"])
		}
		if len(p.Trans) == 1 && p.Trans[0].ID == "joinByField" {
			joined++
		} else if len(p.Trans) == 1 && p.Trans[0].ID == "organize" {
			others++
		}
	}
	// joined: the two-query panel, the one-query panel (its query can answer several series) and the named-y panel
	if joined != 3 || others != 1 || auto != 3 || manual != 1 {
		t.Errorf("want 3 joined by time, 1 with its own transformation left alone, 3 auto and 1 manual, got %d, %d, %d, %d: %s", joined, others, auto, manual, out)
	}
}
