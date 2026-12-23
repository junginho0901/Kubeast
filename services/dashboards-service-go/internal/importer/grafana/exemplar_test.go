package grafana

import (
	"encoding/json"
	"strings"
	"testing"

	"github.com/junginho0901/kubeast/services/dashboards-service-go/internal/model"
)

// exemplarDashboard has a Prometheus target with exemplar on, one with it off, one on a Loki target and one through a
// data source variable of type prometheus, which the import reads as Prometheus.
const exemplarDashboard = `{
  "title": "Exemplars", "uid": "ex1", "schemaVersion": 41,
  "templating": {"list": [{"name": "ds", "type": "datasource", "query": "prometheus"}]},
  "panels": [
    {"id": 1, "type": "timeseries", "title": "Latency", "gridPos": {"x": 0, "y": 0, "w": 12, "h": 8},
     "datasource": {"type": "prometheus", "uid": "prom"},
     "targets": [
       {"refId": "A", "expr": "histogram_quantile(0.9, sum by (le) (rate(http_seconds_bucket[5m])))", "exemplar": true},
       {"refId": "B", "expr": "sum(rate(http_seconds_count[5m]))", "exemplar": false},
       {"refId": "C", "expr": "up", "datasource": {"type": "prometheus", "uid": "${ds}"}, "exemplar": true, "instant": true}
     ]},
    {"id": 2, "type": "logs", "title": "Logs", "gridPos": {"x": 12, "y": 0, "w": 12, "h": 8},
     "datasource": {"type": "loki", "uid": "loki"},
     "targets": [{"refId": "A", "expr": "{app=\"web\"}", "exemplar": true}]}
  ]
}`

// The import moves a Prometheus target's exemplar: true into the model's field and keeps it nowhere else (not in ext,
// reported mapped, not preserved); an exemplar: false and a Loki target's exemplar stay in ext as they came. The export
// writes each back where it came from, and the export imports to the same model.
func TestImport_AnExemplarThatIsOnBecomesTheQuerysField(t *testing.T) {
	d, rep, err := Import([]byte(exemplarDashboard))
	if err != nil {
		t.Fatal(err)
	}
	if probs := model.Validate(d); len(probs) != 0 {
		t.Fatalf("not valid: %v", probs)
	}
	lat, logs := d.Spec.Panels["p1"].Queries, d.Spec.Panels["p2"].Queries
	type seen struct {
		on    bool
		kept  string
		store string
	}
	got := []seen{}
	for _, q := range append(append([]model.Query{}, lat...), logs...) {
		got = append(got, seen{q.Exemplar, string(q.Ext["exemplar"]), q.Store})
	}
	want := []seen{{true, "", "prometheus"}, {false, "false", "prometheus"}, {true, "", "prometheus"}, {false, "true", "loki"}}
	if len(got) != len(want) {
		t.Fatalf("queries %+v", got)
	}
	for i := range want {
		if got[i] != want[i] {
			t.Errorf("query %d: %+v, want %+v", i, got[i], want[i])
		}
	}
	var preserved []string
	for _, p := range rep.Preserved {
		if strings.HasSuffix(p, ".exemplar") {
			preserved = append(preserved, p)
		}
	}
	if strings.Join(preserved, " ") != "panels[0].targets[1].exemplar panels[1].targets[0].exemplar" {
		t.Errorf("preserved exemplars %v: only the ones kept in ext", preserved)
	}
	if missing, err := unaccounted([]byte(exemplarDashboard), rep); err != nil || len(missing) != 0 {
		t.Errorf("keys read by nobody: %v %v", missing, err)
	}

	first, again, out := importExport(t, "exemplars", []byte(exemplarDashboard))
	if diff := diffPaths("", withoutSource(t, first), withoutSource(t, again), 8); len(diff) > 0 {
		t.Errorf("the export imports differently at %v", diff)
	}
	var exported struct {
		Panels []struct {
			Targets []map[string]json.RawMessage `json:"targets"`
		} `json:"panels"`
	}
	if err := json.Unmarshal(out, &exported); err != nil {
		t.Fatal(err)
	}
	var written []string
	for _, p := range exported.Panels {
		for _, tg := range p.Targets {
			written = append(written, string(tg["exemplar"]))
		}
	}
	if strings.Join(written, ",") != "true,false,true,true" {
		t.Errorf("exported exemplars %v, want them as they came", written)
	}
}

// A query turned on in Kubeast over an exemplar: false the import kept is written on, once; one made in Kubeast is
// written with exemplar true in the classic and the v2 export.
func TestExport_TheExemplarFieldGoesOutAsGrafanasToggle(t *testing.T) {
	d, _, err := Import([]byte(exemplarDashboard))
	if err != nil {
		t.Fatal(err)
	}
	p := d.Spec.Panels["p1"]
	p.Queries[1].Exemplar = true
	d.Spec.Panels["p1"] = p
	out, _, err := Export(d)
	if err != nil {
		t.Fatal(err)
	}
	var exported struct {
		Panels []struct {
			Targets []map[string]json.RawMessage `json:"targets"`
		} `json:"panels"`
	}
	if err := json.Unmarshal(out, &exported); err != nil || len(exported.Panels) == 0 || len(exported.Panels[0].Targets) != 3 {
		t.Fatalf("export: %v %s", err, out)
	}
	if b := exported.Panels[0].Targets[1]; string(b["refId"]) != `"B"` || string(b["exemplar"]) != "true" {
		t.Errorf("the query turned on goes out as %v", b)
	}

	made := &model.Dashboard{
		APIVersion: model.APIVersion, Kind: model.Kind,
		Metadata: model.Metadata{Name: "made", Title: "Made", Scope: model.Scope{Cluster: "*"}},
		Spec: model.Spec{
			Time: model.TimeRange{From: "now-1h", To: "now"},
			Panels: map[string]model.Panel{"lat": {Kind: "timeseries", Title: "Latency", Queries: []model.Query{
				{RefID: "A", Store: model.StorePrometheus, Expr: "rate(http_seconds_sum[5m])", Exemplar: true},
				{RefID: "B", Store: model.StorePrometheus, Expr: "rate(http_seconds_count[5m])"},
			}}},
			Layout: model.Layout{Items: []model.LayoutItem{{Panel: "lat", W: 12, H: 8}}},
		},
	}
	if probs := model.Validate(made); len(probs) != 0 {
		t.Fatalf("not valid: %v", probs)
	}
	for name, export := range map[string]func(*model.Dashboard) ([]byte, *ExportReport, error){"classic": Export, "v2": ExportV2} {
		out, _, err := export(made)
		if err != nil {
			t.Fatalf("%s: %v", name, err)
		}
		if n := exemplarsOn(t, out); n != 1 {
			t.Errorf("%s: %d exemplar: true, want the one query's", name, n)
		}
		back, _, err := Import(out)
		if err != nil {
			t.Fatalf("%s: import of the export: %v", name, err)
		}
		if qs := back.Spec.Panels[onlyPanel(back)].Queries; len(qs) != 2 || !qs[0].Exemplar || qs[1].Exemplar {
			t.Errorf("%s: the export imports with %+v", name, qs)
		}
	}
}

// The corpus: 195 Prometheus targets have exemplar: true and the import gives each its field, none kept in ext; the 68
// with exemplar: false keep it in ext. Grafana's v2 of each corpus file imports with the same number on as its v1.
func TestCorpus_EveryExemplarThatIsOnIsTheField(t *testing.T) {
	on, keptOn, keptOff := 0, 0, 0
	for _, f := range corpusFiles(t) {
		d, _, err := Import(mustRead(t, f))
		if err != nil {
			t.Fatalf("%s: %v", f, err)
		}
		for _, p := range d.Spec.Panels {
			for _, q := range p.Queries {
				if q.Exemplar {
					on++
					if q.Store != model.StorePrometheus {
						t.Errorf("%s: an exemplar on a %s query", f, q.Store)
					}
				}
				switch string(q.Ext["exemplar"]) {
				case "true":
					keptOn++
				case "false":
					keptOff++
				}
			}
		}
	}
	if on != 195 || keptOn != 0 || keptOff != 68 {
		t.Errorf("exemplar on %d (want 195), kept on in ext %d (want 0), kept off in ext %d (want 68)", on, keptOn, keptOff)
	}
	for _, pr := range corpusPairs(t) {
		v1, _, err1 := Import(pr.v1)
		v2, _, err2 := Import(pr.v2)
		if err1 != nil || err2 != nil {
			t.Fatalf("%s: %v %v", pr.name, err1, err2)
		}
		if a, b := countOn(v1), countOn(v2); a != b {
			t.Errorf("%s: %d exemplars on from Grafana's v1, %d from the v2", pr.name, a, b)
		}
	}
}

func countOn(d *model.Dashboard) int {
	n := 0
	for _, p := range d.Spec.Panels {
		for _, q := range p.Queries {
			if q.Exemplar {
				n++
			}
		}
	}
	return n
}

// onlyPanel is the name of a dashboard's one panel.
func onlyPanel(d *model.Dashboard) string {
	for name := range d.Spec.Panels {
		return name
	}
	return ""
}

// exemplarsOn counts the keys "exemplar" whose value is true anywhere in a JSON document.
func exemplarsOn(t *testing.T, b []byte) int {
	t.Helper()
	var doc any
	if err := json.Unmarshal(b, &doc); err != nil {
		t.Fatal(err)
	}
	n := 0
	var walk func(v any)
	walk = func(v any) {
		switch x := v.(type) {
		case map[string]any:
			for k, e := range x {
				if k == "exemplar" && e == true {
					n++
				}
				walk(e)
			}
		case []any:
			for _, e := range x {
				walk(e)
			}
		}
	}
	walk(doc)
	return n
}
