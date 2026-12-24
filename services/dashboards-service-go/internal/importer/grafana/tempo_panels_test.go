package grafana

import (
	"bytes"
	"encoding/json"
	"sort"
	"strings"
	"testing"

	"github.com/junginho0901/kubeast/services/dashboards-service-go/internal/model"
)

// A Grafana dashboard of Tempo and Loki panels as the screens now draw them: a traces panel of $traceId, a table of a
// TraceQL search (its limit, spans per spanset, filters and table type), a timeseries of a TraceQL metrics query, a
// timeseries of a LogQL metric query, a stat of an instant LogQL metric query and a logs panel.
const tempoLoki = "testdata/tempo-loki-panels.json"

// They import as the kinds and stores the screens draw, each Grafana target's own keys kept beside the query, and
// nothing of them is reported unsupported.
func TestTempoAndLokiPanelsImportAsTheScreensDrawThem(t *testing.T) {
	d, rep, err := Import(mustRead(t, tempoLoki))
	if err != nil {
		t.Fatal(err)
	}
	got := map[string]string{}
	for name, p := range d.Spec.Panels {
		q := p.Queries[0]
		got[name] = p.Kind + " " + q.Store + " " + q.Expr
	}
	want := map[string]string{
		"p1": `traces tempo $traceId`,
		"p2": `table tempo { resource.service.name = "cart" && status = error }`,
		"p3": `timeseries tempo { resource.service.name = "cart" } | rate() by (span.http.route)`,
		"p4": `timeseries loki sum by (pod) (count_over_time({namespace="web"} |= "error" [$__auto]))`,
		"p5": `stat loki sum(count_over_time({namespace="web"} |= "error" [$__range]))`,
		"p6": `logs loki {namespace="web"} |= "error"`,
	}
	for name, w := range want {
		if got[name] != w {
			t.Errorf("%s: %q, want %q", name, got[name], w)
		}
	}
	search := d.Spec.Panels["p2"].Queries[0].Ext
	for key, w := range map[string]string{"limit": "50", "spss": "5", "tableType": `"traces"`, "queryType": `"traceql"`} {
		if string(search[key]) != w {
			t.Errorf("search %s: %s, want %s", key, search[key], w)
		}
	}
	if string(d.Spec.Panels["p5"].Queries[0].Ext["queryType"]) != `"instant"` || string(d.Spec.Panels["p3"].Queries[0].Ext["metricsQueryType"]) != `"range"` {
		t.Errorf("instant %s, metrics %s", d.Spec.Panels["p5"].Queries[0].Ext["queryType"], d.Spec.Panels["p3"].Queries[0].Ext["metricsQueryType"])
	}
	for _, f := range rep.Unsupported {
		t.Errorf("reported unsupported: %s %s", f.Path, f.Reason)
	}
	if probs := model.Validate(d); len(probs) != 0 {
		t.Fatalf("invalid: %v", probs)
	}
}

// Import, export and import again give the same model; every value of the Grafana file comes back at its path; and
// each of the four export forms writes the traces panel and the Tempo and Loki targets, which import again as the same
// kinds, stores and queries.
func TestTempoAndLokiPanelsRoundTripWithNothingLost(t *testing.T) {
	raw := mustRead(t, tempoLoki)
	first, again, out := importExport(t, "tempo-loki", raw)
	if diff := diffPaths("", withoutSource(t, first), withoutSource(t, again), 8); len(diff) > 0 {
		t.Fatalf("the export imports differently at %v", diff)
	}
	if twice, _, _ := Export(again); !bytes.Equal(normalUID(out), normalUID(twice)) {
		t.Fatal("exporting the re-import gives different bytes")
	}
	var root, got map[string]any
	_ = json.Unmarshal(raw, &root)
	_ = json.Unmarshal(out, &got)
	delete(root, "id")
	delete(root, "version")
	want, have := map[string]int{}, map[string]int{}
	leaves(root, "", want)
	leaves(got, "", have)
	var missing []string
	for k, n := range want {
		if have[k] < n {
			missing = append(missing, k)
		}
	}
	sort.Strings(missing)
	if len(missing) > 0 {
		t.Fatalf("%d values do not come back: %v", len(missing), missing)
	}
	shapeOf := func(d *model.Dashboard) string {
		var lines []string
		for _, p := range d.Spec.Panels {
			for _, q := range p.Queries {
				lines = append(lines, p.Title+" | "+p.Kind+" "+q.Store+" "+q.Expr)
			}
		}
		sort.Strings(lines)
		return strings.Join(lines, "\n")
	}
	for form, export := range map[string]func(*model.Dashboard) ([]byte, *ExportReport, error){"classic-shared": ExportShared, "v2": ExportV2, "v2-shared": ExportV2Shared} {
		b, _, err := export(first)
		if err != nil {
			t.Fatalf("%s: %v", form, err)
		}
		if !bytes.Contains(b, []byte(`"traces"`)) || !bytes.Contains(b, []byte(`rate() by (span.http.route)`)) || !bytes.Contains(b, []byte(`"spss"`)) {
			t.Fatalf("%s lacks the traces panel or a Tempo target: %.400s", form, b)
		}
		back, _, err := Import(b)
		if err != nil {
			t.Fatalf("%s: import of the export: %v", form, err)
		}
		if shapeOf(back) != shapeOf(first) {
			t.Errorf("%s imports as\n%s\nwant\n%s", form, shapeOf(back), shapeOf(first))
		}
	}
}

// A dashboard made in Kubeast with a traces panel and Tempo and LogQL metric queries exports with a ${DS_TEMPO} and a
// ${DS_LOKI} input, its traces panel as Grafana's traces type with the TraceQL in query, and imports again as it was.
func TestAKubeastMadeTracesPanelExportsForGrafana(t *testing.T) {
	d := &model.Dashboard{
		APIVersion: model.APIVersion, Kind: model.Kind,
		Metadata: model.Metadata{Name: "cart", Title: "Cart", Scope: model.Scope{Cluster: "c1"}},
		Spec: model.Spec{
			Time:      model.TimeRange{From: "now-1h", To: "now"},
			Variables: []model.Variable{{Name: "traceId", Kind: model.VarTextbox}},
			Panels: map[string]model.Panel{
				"trace":  {Kind: "traces", Title: "Trace", Queries: []model.Query{{RefID: "A", Store: model.StoreTempo, Expr: "$traceId"}}},
				"search": {Kind: "table", Title: "Search", Queries: []model.Query{{RefID: "A", Store: model.StoreTempo, Expr: `{ status = error }`}}},
				"errors": {Kind: "timeseries", Title: "Errors", Queries: []model.Query{{RefID: "A", Store: model.StoreLoki, Expr: `sum(count_over_time({app="web"} |= "error" [5m]))`}}},
			},
			Layout: model.Layout{Items: []model.LayoutItem{{Panel: "trace", X: 0, Y: 0, W: 24, H: 10}, {Panel: "search", X: 0, Y: 10, W: 12, H: 8}, {Panel: "errors", X: 12, Y: 10, W: 12, H: 8}}},
		},
	}
	if probs := model.Validate(d); len(probs) != 0 {
		t.Fatalf("invalid: %v", probs)
	}
	out, rep, err := ExportShared(d)
	if err != nil {
		t.Fatal(err)
	}
	inputs := strings.Join(rep.Inputs, ",")
	if !strings.Contains(inputs, "DS_TEMPO") || !strings.Contains(inputs, "DS_LOKI") {
		t.Fatalf("inputs %v", rep.Inputs)
	}
	var g struct {
		Panels []struct {
			Type    string           `json:"type"`
			Targets []map[string]any `json:"targets"`
		} `json:"panels"`
	}
	if err := json.Unmarshal(out, &g); err != nil {
		t.Fatal(err)
	}
	found := map[string]bool{}
	for _, p := range g.Panels {
		for _, tg := range p.Targets {
			if q, ok := tg["query"].(string); ok {
				found[p.Type+" "+q] = true
			}
		}
	}
	if !found["traces $traceId"] || !found["table { status = error }"] {
		t.Fatalf("the Tempo targets are not Grafana's query: %v", found)
	}
	back, _, err := Import(out)
	if err != nil {
		t.Fatal(err)
	}
	kinds := map[string]string{}
	for _, p := range back.Spec.Panels {
		kinds[p.Title] = p.Kind + " " + p.Queries[0].Store
	}
	if kinds["Trace"] != "traces tempo" || kinds["Search"] != "table tempo" || kinds["Errors"] != "timeseries loki" {
		t.Fatalf("imported again as %v", kinds)
	}
}
