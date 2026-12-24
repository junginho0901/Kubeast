package grafana

import (
	"encoding/json"
	"strings"
	"testing"

	"github.com/junginho0901/kubeast/services/dashboards-service-go/internal/model"
)

const vlPanels = "testdata/victorialogs-panels.json"

// Grafana's VictoriaLogs plugin reads a target's queryType: stats is one time, statsRange a series, instant raw log
// lines (the reverse of Loki's instant), hits is not run. The import turns that into the model's store and instant
// and keeps queryType in ext, so the export writes it back.
func TestImport_VictoriaLogsQueryTypesBecomeTheModelsReads(t *testing.T) {
	d, rep, err := Import(mustRead(t, vlPanels))
	if err != nil {
		t.Fatal(err)
	}
	if probs := model.Validate(d); len(probs) != 0 {
		t.Fatalf("not valid: %v", probs)
	}
	type seen struct {
		store   string
		instant bool
		qt      string
	}
	want := map[string]seen{
		"p1": {"victorialogs", false, `"instant"`},
		"p2": {"victorialogs", true, `"stats"`},
		"p3": {"victorialogs", false, `"statsRange"`},
		"p4": {"victorialogs", false, `"hits"`},
	}
	for name, w := range want {
		q := d.Spec.Panels[name].Queries[0]
		if got := (seen{q.Store, q.Instant, string(q.Ext["queryType"])}); got != w {
			t.Errorf("%s: %+v, want %+v", name, got, w)
		}
	}
	if len(rep.Unsupported) != 1 || !strings.Contains(rep.Unsupported[0].Reason, "hits") {
		t.Errorf("unsupported %+v: only the hits query", rep.Unsupported)
	}
	if v := d.Spec.Variables; len(v) != 2 || v[1].Query == nil || v[1].Query.Fn != "logsql" || v[1].Store != model.StoreVictoriaLogs {
		t.Errorf("query variable %+v", v)
	}
	if missing, err := unaccounted(mustRead(t, vlPanels), rep); err != nil || len(missing) != 0 {
		t.Errorf("keys read by nobody: %v %v", missing, err)
	}
	var textbox int
	for _, f := range rep.Adjusted {
		if strings.Contains(f.Reason, `textbox variable "search"`) {
			textbox++
		}
	}
	if textbox != 1 {
		t.Errorf("a textbox inside ~\"$search\" is listed once, got %d: %+v", textbox, rep.Adjusted)
	}
}

// The export writes the plugin's type and queryType, no instant key, and imports to the same model.
func TestExport_VictoriaLogsGoesOutAsThePluginWritesIt(t *testing.T) {
	first, again, out := importExport(t, "vl", mustRead(t, vlPanels))
	if diff := diffPaths("", withoutSource(t, first), withoutSource(t, again), 8); len(diff) > 0 {
		t.Errorf("the export imports differently at %v", diff)
	}
	var got struct {
		Panels []struct {
			Datasource map[string]string            `json:"datasource"`
			Targets    []map[string]json.RawMessage `json:"targets"`
		} `json:"panels"`
	}
	if err := json.Unmarshal(out, &got); err != nil {
		t.Fatal(err)
	}
	for i, qt := range []string{`"instant"`, `"stats"`, `"statsRange"`, `"hits"`} {
		tg := got.Panels[i].Targets[0]
		if string(tg["queryType"]) != qt {
			t.Errorf("panel %d queryType %s, want %s", i, tg["queryType"], qt)
		}
		if _, has := tg["instant"]; has {
			t.Errorf("panel %d has an instant key", i)
		}
	}
}

// A query made in Kubeast has no queryType to restore: a logs panel is written instant (lines), an instant query stats,
// any other statsRange; the shared export names the plugin and asks for ${DS_VICTORIALOGS}.
func TestExport_AVictoriaLogsQueryMadeInKubeastGetsItsQueryType(t *testing.T) {
	d := &model.Dashboard{APIVersion: model.APIVersion, Kind: model.Kind, Metadata: model.Metadata{Name: "vl-own", Title: "vl", Scope: model.Scope{Cluster: "*"}}}
	d.Spec.Panels = map[string]model.Panel{
		"lines": {Kind: "logs", Title: "l", Queries: []model.Query{{RefID: "A", Store: model.StoreVictoriaLogs, Expr: `{"k8s.namespace.name"="a"} error`}}},
		"now":   {Kind: "stat", Title: "n", Queries: []model.Query{{RefID: "A", Store: model.StoreVictoriaLogs, Expr: `* | stats count()`, Instant: true}}},
		"over":  {Kind: "timeseries", Title: "o", Queries: []model.Query{{RefID: "A", Store: model.StoreVictoriaLogs, Expr: `* | stats count()`}}},
	}
	d.Spec.Layout = model.Layout{Items: []model.LayoutItem{{Panel: "lines", W: 24, H: 8}, {Panel: "now", Y: 8, W: 8, H: 8}, {Panel: "over", Y: 16, W: 8, H: 8}}}
	out, rep, err := Export(d)
	if err != nil {
		t.Fatal(err)
	}
	s := string(out)
	for _, w := range []string{`"queryType": "instant"`, `"queryType": "stats"`, `"queryType": "statsRange"`, `"type": "victoriametrics-logs-datasource"`, `"pluginId": "victoriametrics-logs-datasource"`} {
		if !strings.Contains(strings.ReplaceAll(s, `":"`, `": "`), w) {
			t.Errorf("export lacks %s", w)
		}
	}
	if len(rep.Inputs) != 1 || rep.Inputs[0] != "DS_VICTORIALOGS" {
		t.Errorf("inputs %v", rep.Inputs)
	}
	if strings.Contains(s, `"instant":true`) || strings.Contains(s, `"instant": true`) {
		t.Errorf("an instant key was written")
	}
}

// A data source named by its plugin id, ${DS_VICTORIALOGS} or a name holding victorialogs is the VictoriaLogs store.
func TestStoreOfType_VictoriaLogs(t *testing.T) {
	for _, in := range []string{"victoriametrics-logs-datasource", "victorialogs", "VictoriaLogs"} {
		if got := storeOfType(in); got != model.StoreVictoriaLogs {
			t.Errorf("%q → %q", in, got)
		}
	}
	if got := storeOfType("victoriametrics-metrics-datasource"); got != "" {
		t.Errorf("another plugin → %q", got)
	}
	if s, ok := nameStore("My VictoriaLogs"); !ok || s != vlPluginID {
		t.Errorf("nameStore %q %v", s, ok)
	}
}

// A string after ~ (=~, !~, :~ or a bare ~) is a regex in LogsQL; LogQL's rule is unchanged for the others.
func TestRegexStringsBeforeLogsQL(t *testing.T) {
	expr := `{"k8s.namespace.name"=~"a|b"} ~"c.*" k8s.pod.name:~"d" "plain" `
	got := regexStringsBefore(expr, regexBeforeLogsQL)
	if strings.Join(got, ",") != "a|b,c.*,d" {
		t.Errorf("got %q", got)
	}
	if got := regexStrings(`{a="b"} ~"c"`); len(got) != 0 {
		t.Errorf("LogQL rule changed: %q", got)
	}
}
