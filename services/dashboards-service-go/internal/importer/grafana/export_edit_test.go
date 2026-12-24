package grafana

import (
	"bytes"
	"encoding/json"
	"reflect"
	"testing"

	"github.com/junginho0901/kubeast/services/dashboards-service-go/internal/model"
)

// editedSource is a classic dashboard whose import keeps Grafana's originals in ext: a fixed colour and threshold
// colours that no theme colour is, a colour key the model has no field for (seriesBy), a refresh shorter than the
// shortest, a legacy panel type, custom and interval variables whose query gives their options, and a query variable
// whose query Grafana wrote as an object.
var editedSource = []byte(`{"uid": "edited-src", "title": "Edited", "schemaVersion": 39, "refresh": "1s",
  "templating": {"list": [
    {"name": "env", "type": "custom", "query": "prod,stage", "current": {"text": "prod", "value": "prod"}},
    {"name": "zone", "type": "custom", "query": "a,b", "current": {"text": "a", "value": "a"},
     "options": [{"text": "a", "value": "a", "selected": true}, {"text": "b", "value": "b", "selected": false}]},
    {"name": "step", "type": "interval", "query": "1m,5m", "auto": true, "auto_count": 30, "auto_min": "10s"},
    {"name": "job", "type": "query", "datasource": {"type": "prometheus", "uid": "prom"}, "refresh": 1,
     "definition": "label_values(up, job)", "query": {"query": "label_values(up, job)", "refId": "PrometheusVariableQueryEditor-VariableQuery"}},
    {"name": "keep", "type": "custom", "query": "x,y"}]},
  "panels": [
    {"id": 1, "type": "stat", "title": "Changed", "gridPos": {"x": 0, "y": 0, "w": 12, "h": 6},
     "fieldConfig": {"defaults": {
       "color": {"mode": "fixed", "fixedColor": "#ABCDEF", "seriesBy": "max"},
       "thresholds": {"mode": "absolute", "steps": [{"color": "#123456", "value": null}, {"color": "red", "value": 80}]},
       "custom": {"lineWidth": 2}}, "overrides": []}},
    {"id": 2, "type": "stat", "title": "Untouched", "gridPos": {"x": 12, "y": 0, "w": 12, "h": 6},
     "fieldConfig": {"defaults": {
       "color": {"mode": "fixed", "fixedColor": "#ABCDEF", "seriesBy": "max"},
       "thresholds": {"mode": "absolute", "steps": [{"color": "#123456", "value": null}, {"color": "red", "value": 80}]}}, "overrides": []}},
    {"id": 3, "type": "graph", "title": "Old graph", "gridPos": {"x": 0, "y": 6, "w": 12, "h": 6}}]}`)

// panelNamed is the name of the panel with that title.
func panelNamed(t *testing.T, d *model.Dashboard, title string) string {
	t.Helper()
	for name, p := range d.Spec.Panels {
		if p.Title == title {
			return name
		}
	}
	t.Fatalf("no panel %q", title)
	return ""
}

func variableAt(t *testing.T, d *model.Dashboard, name string) *model.Variable {
	t.Helper()
	for i := range d.Spec.Variables {
		if d.Spec.Variables[i].Name == name {
			return &d.Spec.Variables[i]
		}
	}
	t.Fatalf("no variable %q", name)
	return nil
}

// classic is a classic export read back: its panels by title and its variables by name.
type classic struct {
	panels, vars map[string]map[string]any
	root         map[string]any
}

func readClassic(t *testing.T, out []byte) classic {
	t.Helper()
	c := classic{panels: map[string]map[string]any{}, vars: map[string]map[string]any{}}
	if err := json.Unmarshal(out, &c.root); err != nil {
		t.Fatal(err)
	}
	for _, p := range c.root["panels"].([]any) {
		pm := p.(map[string]any)
		c.panels[pm["title"].(string)] = pm
	}
	for _, v := range c.root["templating"].(map[string]any)["list"].([]any) {
		vm := v.(map[string]any)
		c.vars[vm["name"].(string)] = vm
	}
	return c
}

func defaultsOf(p map[string]any) map[string]any {
	return p["fieldConfig"].(map[string]any)["defaults"].(map[string]any)
}

// asValue is v as JSON decodes it, to compare with a decoded export.
func asValue(t *testing.T, v any) any {
	t.Helper()
	b, err := json.Marshal(v)
	if err != nil {
		t.Fatal(err)
	}
	var out any
	if err := json.Unmarshal(b, &out); err != nil {
		t.Fatal(err)
	}
	return out
}

func wantValue(t *testing.T, what string, got, want any) {
	t.Helper()
	if g, w := asValue(t, got), asValue(t, want); !reflect.DeepEqual(g, w) {
		t.Errorf("%s = %v, want %v", what, g, w)
	}
}

// edit changes the dashboard through the model as the editor does, leaving ext as it came: the changed panel's colour,
// its thresholds' mode, a step's value and colour, the custom, interval and query variables' options and query, the
// refresh and the legacy panel's kind.
func edit(t *testing.T, d *model.Dashboard) {
	t.Helper()
	p := d.Spec.Panels[panelNamed(t, d, "Changed")]
	p.FieldDefaults.Color = &model.Color{Mode: "fixed", Token: "state-crit"}
	th := *p.FieldDefaults.Thresholds
	th.Mode = "percentage"
	th.Steps = append([]model.ThresholdStep(nil), th.Steps...)
	ninety := 90.0
	th.Steps[1] = model.ThresholdStep{Value: &ninety, Color: "state-warn"}
	p.FieldDefaults.Thresholds = &th
	d.Spec.Panels[panelNamed(t, d, "Changed")] = p
	old := panelNamed(t, d, "Old graph")
	g := d.Spec.Panels[old]
	g.Kind = "stat"
	d.Spec.Panels[old] = g
	variableAt(t, d, "env").Options = []model.VariableOption{{Text: "prod", Value: "prod"}, {Text: "dev", Value: "dev"}, {Text: "Staging, EU", Value: "stage"}}
	variableAt(t, d, "zone").Options = []model.VariableOption{{Text: "a", Value: "a"}}
	variableAt(t, d, "step").Options = []model.VariableOption{{Text: "1m", Value: "1m"}, {Text: "15m", Value: "15m"}}
	job := variableAt(t, d, "job")
	q := *job.Query
	q.Label = "instance"
	job.Query = &q
	d.Spec.Refresh = "30s"
}

// TestExport_EditedValuesGoOutOverTheKeptOriginals: a value the import kept as Grafana wrote it goes out as kept while
// the dashboard holds what the import read of it, and as the dashboard holds it once edited through the model — also
// from the stored form — with the kept keys the model has no field for (D-12). Importing the export gives the edits.
func TestExport_EditedValuesGoOutOverTheKeptOriginals(t *testing.T) {
	first, _, err := Import(editedSource)
	if err != nil {
		t.Fatal(err)
	}
	changed := first.Spec.Panels[panelNamed(t, first, "Changed")]
	for _, k := range []string{"fieldConfig.defaults.color", "fieldConfig.defaults.thresholds", "fieldConfig.defaults.custom"} {
		if changed.Ext[k] == nil {
			t.Fatalf("the import kept no %s: %v", k, keysOf(changed.Ext))
		}
	}
	if first.Spec.Ext["refresh"] == nil || first.Spec.Panels[panelNamed(t, first, "Old graph")].Ext["legacyType"] == nil {
		t.Fatalf("the import kept no refresh or legacy type")
	}
	for _, name := range []string{"env", "zone", "step", "job"} {
		if variableAt(t, first, name).Ext["query"] == nil {
			t.Fatalf("the import kept no query of %s", name)
		}
	}
	origColour := map[string]any{"mode": "fixed", "fixedColor": "#ABCDEF", "seriesBy": "max"}
	origThresholds := map[string]any{"mode": "absolute", "steps": []any{map[string]any{"color": "#123456", "value": nil}, map[string]any{"color": "red", "value": 80}}}

	// not edited: the originals as Grafana wrote them
	plain, _, err := Export(asStored(t, first))
	if err != nil {
		t.Fatal(err)
	}
	pc := readClassic(t, plain)
	wantValue(t, "an unedited colour", defaultsOf(pc.panels["Changed"])["color"], origColour)
	wantValue(t, "unedited thresholds", defaultsOf(pc.panels["Changed"])["thresholds"], origThresholds)
	wantValue(t, "an unedited refresh", pc.root["refresh"], "1s")
	wantValue(t, "an unedited legacy type", pc.panels["Old graph"]["type"], "graph")
	wantValue(t, "an unedited custom query", pc.vars["env"]["query"], "prod,stage")
	wantValue(t, "an unedited query variable", pc.vars["job"]["definition"], "label_values(up, job)")

	edited, _, _ := Import(editedSource)
	edit(t, edited)
	stepColour := ColorOf(edited.Spec.Panels[panelNamed(t, edited, "Changed")].FieldDefaults.Thresholds.Steps[0].Color)
	for _, run := range []struct {
		d      *model.Dashboard
		export func(*model.Dashboard) ([]byte, *ExportReport, error)
	}{{edited, Export}, {asStored(t, edited), Export}, {asStored(t, edited), ExportShared}} {
		out, _, err := run.export(run.d)
		if err != nil {
			t.Fatal(err)
		}
		c := readClassic(t, out)
		defs := defaultsOf(c.panels["Changed"])
		wantValue(t, "the edited colour", defs["color"], map[string]any{"mode": "fixed", "fixedColor": "red", "seriesBy": "max"})
		wantValue(t, "the edited thresholds", defs["thresholds"], map[string]any{"mode": "percentage",
			"steps": []any{map[string]any{"color": stepColour, "value": nil}, map[string]any{"color": "orange", "value": 90}}})
		wantValue(t, "the custom options the model has no field for", defs["custom"], map[string]any{"lineWidth": 2})
		untouched := defaultsOf(c.panels["Untouched"])
		wantValue(t, "the untouched panel's colour", untouched["color"], origColour)
		wantValue(t, "the untouched panel's thresholds", untouched["thresholds"], origThresholds)
		wantValue(t, "the edited refresh", c.root["refresh"], "30s")
		wantValue(t, "the edited legacy panel's type", c.panels["Old graph"]["type"], "stat")
		wantValue(t, "the edited custom query", c.vars["env"]["query"], `prod,dev,Staging\, EU : stage`)
		wantValue(t, "the edited custom options", c.vars["env"]["options"], []any{
			map[string]any{"text": "prod", "value": "prod", "selected": true},
			map[string]any{"text": "dev", "value": "dev", "selected": false},
			map[string]any{"text": "Staging, EU", "value": "stage", "selected": false}})
		wantValue(t, "the edited custom query with options", c.vars["zone"]["query"], "a")
		wantValue(t, "the edited interval query", c.vars["step"]["query"], "1m,15m")
		wantValue(t, "the interval's auto key", c.vars["step"]["auto"], true)
		wantValue(t, "the edited query variable", c.vars["job"]["query"], "label_values(up, instance)")
		wantValue(t, "the edited query variable's definition", c.vars["job"]["definition"], "label_values(up, instance)")
		wantValue(t, "an untouched custom query", c.vars["keep"]["query"], "x,y")
		if _, ok := c.vars["keep"]["options"]; ok {
			t.Error("an untouched custom variable whose options came from its query got options written")
		}

		again, _, err := Import(out)
		if err != nil {
			t.Fatal(err)
		}
		ap := again.Spec.Panels[panelNamed(t, again, "Changed")]
		ep := edited.Spec.Panels[panelNamed(t, edited, "Changed")]
		wantValue(t, "the re-imported colour", ap.FieldDefaults.Color, ep.FieldDefaults.Color)
		wantValue(t, "the re-imported thresholds", ap.FieldDefaults.Thresholds, ep.FieldDefaults.Thresholds)
		for _, name := range []string{"env", "zone", "step"} {
			wantValue(t, "the re-imported options of "+name, variableAt(t, again, name).Options, variableAt(t, edited, name).Options)
		}
		wantValue(t, "the re-imported query", variableAt(t, again, "job").Query, variableAt(t, edited, "job").Query)
		wantValue(t, "the re-imported refresh", again.Spec.Refresh, "30s")
		wantValue(t, "the re-imported kind", again.Spec.Panels[panelNamed(t, again, "Old graph")].Kind, "stat")
	}
}

// TestExportV2_EditedValuesGoOutOverTheKeptOriginals: the v2 exports write the edits too — a classic import's,
// converted from its classic export, and a v2 import's, written into its v2 file (patchedV2) — and keep the originals
// of what was not edited.
func TestExportV2_EditedValuesGoOutOverTheKeptOriginals(t *testing.T) {
	first, _, err := Import(editedSource)
	if err != nil {
		t.Fatal(err)
	}
	v2file, _, err := ExportV2(first)
	if err != nil {
		t.Fatal(err)
	}
	fromV2, _, err := Import(v2file)
	if err != nil {
		t.Fatal(err)
	}
	if fromV2.Source == nil || fromV2.Source.Kind != model.SourceGrafanaV2 {
		t.Fatalf("the v2 export imports as %+v, want a v2 source", fromV2.Source)
	}
	for _, c := range []struct {
		name string
		d    *model.Dashboard
	}{{"classic import", first}, {"v2 import", fromV2}} {
		d := asStored(t, c.d)
		p := d.Spec.Panels[panelNamed(t, d, "Changed")]
		p.FieldDefaults.Color = &model.Color{Mode: "fixed", Token: "state-crit"}
		d.Spec.Panels[panelNamed(t, d, "Changed")] = p
		variableAt(t, d, "env").Options = []model.VariableOption{{Text: "prod", Value: "prod"}, {Text: "dev", Value: "dev"}}
		for _, export := range []func(*model.Dashboard) ([]byte, *ExportReport, error){ExportV2, ExportV2Shared} {
			out, _, err := export(d)
			if err != nil {
				t.Fatalf("%s: %v", c.name, err)
			}
			for _, want := range []string{`"fixedColor": "red"`, `"fixedColor": "#ABCDEF"`, `"query": "prod,dev"`} {
				if !bytes.Contains(out, []byte(want)) {
					t.Errorf("%s: the v2 export lacks %s", c.name, want)
				}
			}
			if bytes.Contains(out, []byte(`"query": "prod,stage"`)) {
				t.Errorf("%s: the v2 export keeps the custom query from before the edit", c.name)
			}
			again, _, err := Import(out)
			if err != nil {
				t.Fatalf("%s: %v", c.name, err)
			}
			if tok := again.Spec.Panels[panelNamed(t, again, "Changed")].FieldDefaults.Color.Token; tok != "state-crit" {
				t.Errorf("%s: the v2 export re-imports the colour as %q", c.name, tok)
			}
		}
	}
}
