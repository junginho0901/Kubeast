package grafana

import (
	"bytes"
	"cmp"
	"encoding/json"
	"fmt"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/junginho0901/kubeast/services/dashboards-service-go/internal/model"
)

// a logs panel every row of fillRows applies to, one with none of the options the rows ask about, and a library one
const fillClassic = `{"title": "fill", "schemaVersion": 42, "panels": [
  {"id": 1, "type": "logs", "title": "all", "gridPos": {"x": 0, "y": 0, "w": 12, "h": 8},
   "options": {"wrapLogMessage": true, "showLabels": true, "displayedFields": ["code"], "dedupStrategy": "exact", "madeUp": 1}},
  {"id": 2, "type": "logs", "title": "bare", "gridPos": {"x": 12, "y": 0, "w": 12, "h": 8}},
  {"id": 3, "type": "logs", "title": "empty", "gridPos": {"x": 0, "y": 8, "w": 12, "h": 8}, "options": {}},
  {"id": 4, "gridPos": {"x": 12, "y": 8, "w": 12, "h": 8}, "libraryPanel": {"uid": "lib-logs", "name": "Lib"}}
], "__elements": {"lib-logs": {"name": "Lib", "uid": "lib-logs", "kind": 1, "model": {"type": "logs", "title": "Lib", "options": {"showTime": true}}}}}`

func fillV2(t *testing.T) []byte {
	t.Helper()
	// without the library reference, whose definition a v2 file does not carry
	plain, _, _ := strings.Cut(fillClassic, ",\n  {\"id\": 4,")
	spec, err := ConvertV2([]byte(plain+"]}"), DataSources{{Type: model.StorePrometheus, Default: true}})
	if err != nil {
		t.Fatal(err)
	}
	return []byte(`{"apiVersion": "dashboard.grafana.app/v2", "kind": "Dashboard", "metadata": {"name": "fill"}, "spec": ` + string(spec) + `}`)
}

// filledDoc is raw imported and filled as the API does it, and as the store gives it back.
func filledDoc(t *testing.T, raw []byte) (*model.Dashboard, *Report) {
	t.Helper()
	d, rep, err := Import(raw)
	if err == nil {
		err = Fill(d, rep)
	}
	if err != nil {
		t.Fatal(err)
	}
	return asStored(t, d), rep
}

func optionsOfPanel(t *testing.T, d *model.Dashboard, name string) string {
	t.Helper()
	p, ok := d.Spec.Panels[name]
	if !ok {
		t.Fatalf("no panel %s in %v", name, sortedKeys(d.Spec.Panels))
	}
	return string(p.Options)
}

func wantJSON(t *testing.T, what, got, want string) {
	t.Helper()
	if !sameJSON(json.RawMessage(got), json.RawMessage(want)) {
		t.Errorf("%s = %s, want %s", what, got, want)
	}
}

func TestFill_EveryRowNamesItsCheckAndAKeyTheScreenReads(t *testing.T) {
	for _, row := range fillRows {
		if row.check == "" {
			t.Errorf("%s %s has no check number", row.kind, row.path)
		}
		at := pointer(row.path)
		if len(at) < 2 || !strings.HasPrefix(row.path, customAt) && !(row.path == thresholdsAt && slices.Contains([]string{"stat", "gauge", "bargauge"}, row.kind)) && (at[0] != "options" || at[1] != drawKey && !slices.Contains(readOptions[row.kind], at[1])) {
			t.Errorf("%s %s is no option the screen reads", row.kind, row.path)
		}
	}
}

func TestFill_WritesTheRowsThatApply(t *testing.T) {
	d, rep := filledDoc(t, []byte(fillClassic))
	wantJSON(t, "all", optionsOfPanel(t, d, "p1"), `{"wrapLogMessage": true, "showLabels": true, "displayedFields": ["code"], "dedupStrategy": "exact", "madeUp": 1,
		"prettifyLogMessage": true, "syntaxHighlighting": true, "showControls": false, "timestampResolution": "ms", "detailsMode": "inline",
		"kubeast.draw": {"labels": "unique", "fieldsOnly": true, "dedup": "grafana"}}`)
	wantJSON(t, "bare", optionsOfPanel(t, d, "p2"), `{"syntaxHighlighting": true, "showControls": false, "timestampResolution": "ms", "detailsMode": "inline"}`)
	var lines []filledLine
	if err := json.Unmarshal(d.Spec.Panels["p2"].Ext[filledKey], &lines); err != nil || len(lines) != 5 || lines[0].Path != "/options" || string(lines[0].Value) != "{}" {
		t.Errorf("the lines of a panel without options: %v %+v", err, lines)
	}
	if len(rep.Filled) != 8+4+4+4 {
		t.Errorf("reported %d written, want 20: %+v", len(rep.Filled), rep.Filled)
	}
	if !slices.ContainsFunc(rep.Unsupported, func(f Finding) bool { return f.Path == "panels.p1.options" && strings.Contains(f.Reason, "madeUp") }) {
		t.Errorf("the key no panel reads is not reported: %+v", rep.Unsupported)
	}
}

func TestFill_KeepsWhatTheFileSaysAndKubeastPlain(t *testing.T) {
	d, _ := filledDoc(t, []byte(`{"title": "d", "schemaVersion": 42, "panels": [
	  {"id": 1, "type": "logs", "gridPos": {"x": 0, "y": 0, "w": 12, "h": 8}, "options": {"showControls": true, "kubeast:plain": ["/options/detailsMode"]}},
	  {"id": 2, "type": "logs", "gridPos": {"x": 12, "y": 0, "w": 12, "h": 8}, "options": {"kubeast:plain": true}},
	  {"id": 3, "type": "nodeGraph", "gridPos": {"x": 0, "y": 8, "w": 12, "h": 8}, "options": {"kubeast:plain": true}}]}`))
	wantJSON(t, "a list", optionsOfPanel(t, d, "p1"), `{"showControls": true, "kubeast:plain": ["/options/detailsMode"], "syntaxHighlighting": true, "timestampResolution": "ms"}`)
	wantJSON(t, "true", optionsOfPanel(t, d, "p2"), `{"kubeast:plain": true}`)
}

func TestFill_ReportsOtherDataAndColours(t *testing.T) {
	_, rep := filledDoc(t, []byte(`{"title": "d", "schemaVersion": 42, "panels": [
	  {"id": 1, "type": "alertlist", "gridPos": {"x": 0, "y": 0, "w": 12, "h": 8}},
	  {"id": 2, "type": "stat", "gridPos": {"x": 12, "y": 0, "w": 12, "h": 8}, "fieldConfig": {
	    "defaults": {"mappings": [{"type": "value", "options": {"1": {"color": "light-green", "text": "up"}}}]},
	    "overrides": [{"matcher": {"id": "byName", "options": "x"}, "properties": [{"id": "color", "value": {"mode": "fixed", "fixedColor": "#123456"}}]},
	      {"matcher": {"id": "byName", "options": "y"}, "properties": [{"id": "color", "value": {"mode": "fixed", "fixedColor": "green"}}]}]}}]}`))
	for path, part := range map[string]string{"panels.p1": "alert inbox", "panels": "2 colours"} {
		if !slices.ContainsFunc(rep.Adjusted, func(f Finding) bool { return f.Path == path && strings.Contains(f.Reason, part) }) {
			t.Errorf("no finding at %s with %q: %+v", path, part, rep.Adjusted)
		}
	}
}

// Every sample, imported and filled and not changed since, exports the files and reports a 0.9.2 import of it does.
func TestFill_UntouchedExportsAsWithout(t *testing.T) {
	docs := map[string][]byte{"fill": []byte(fillClassic), "fill v2": fillV2(t), "library": mustRead(t, "testdata/library-panels.json")}
	for _, p := range append(nativePairs(t), corpusPairs(t)...) {
		docs[p.name+" v1"], docs[p.name+" v2"] = p.v1, p.v2
	}
	for _, name := range sortedKeys(docs) {
		old, _, err := Import(docs[name])
		if err != nil {
			continue // a sample an import refuses
		}
		filled, _ := filledDoc(t, docs[name])
		want, got := savedExports(t, "x", asStored(t, old)), savedExports(t, "x", filled)
		for file, b := range want {
			if !bytes.Equal(b, got[file]) {
				t.Errorf("%s: %s differs once filled", name, file)
			}
		}
	}
}

// exportedOptions are the panels' options of a classic or v2 export, by panel title.
func exportedOptions(t *testing.T, out []byte) map[string]map[string]any {
	t.Helper()
	var root struct {
		Panels []struct {
			Type    string
			Title   string
			Options map[string]any
		}
		Spec struct {
			Elements map[string]struct {
				Spec struct {
					Title     string
					VizConfig struct {
						Spec struct{ Options map[string]any }
					}
				}
			}
		}
	}
	if err := json.Unmarshal(out, &root); err != nil {
		t.Fatal(err)
	}
	got := map[string]map[string]any{}
	for _, p := range root.Panels {
		if p.Type != "row" {
			got[p.Title] = p.Options
		}
	}
	for _, e := range root.Spec.Elements {
		got[e.Spec.Title] = e.Spec.VizConfig.Spec.Options
	}
	return got
}

// A value the person turned off, took out or changed after the import comes back as they left it.
func TestFill_WhatAPersonChangedSurvivesTheRoundTrip(t *testing.T) {
	for source, raw := range map[string][]byte{"classic": []byte(fillClassic), "v2": fillV2(t)} {
		for format, export := range map[string]func(*model.Dashboard) ([]byte, *ExportReport, error){"classic": Export, "v2": ExportV2} {
			d, _ := filledDoc(t, raw)
			for _, name := range sortedKeys(d.Spec.Panels) {
				p := d.Spec.Panels[name]
				if p.Title != "all" && p.Title != "Lib" {
					continue
				}
				o, _ := asObj(p.Options)
				o["showControls"] = json.RawMessage(`true`) // turned off again in the editor: the default written out
				delete(o, "detailsMode")                    // taken out in the JSON
				o["timestampResolution"] = json.RawMessage(`"ns"`)
				p.Options = mustJSON(o)
				d.Spec.Panels[name] = p
			}
			before := fmt.Sprintf("%s", mustJSON(d))
			out, _, err := export(d)
			if err != nil {
				t.Fatalf("%s as %s: %v", source, format, err)
			}
			if string(mustJSON(d)) != before {
				t.Errorf("%s as %s: the export changed the dashboard", source, format)
			}
			if strings.Contains(string(out), filledKey) {
				t.Errorf("%s as %s: the mark went out", source, format)
			}
			again, _ := filledDoc(t, out)
			for _, p := range again.Spec.Panels {
				if p.Title != "all" && p.Title != "Lib" {
					continue
				}
				o, _ := asObj(p.Options)
				if string(o["showControls"]) != "true" || o["detailsMode"] != nil || strOf(o["timestampResolution"]) != "ns" {
					t.Errorf("%s as %s: %s comes back as %s", source, format, p.Title, p.Options)
				}
			}
		}
	}
}

// A dashboard made in Kubeast goes out with every panel marked, and importing that file writes no default into it.
func TestFill_KubeastMadeGainsNoGrafanaDefault(t *testing.T) {
	made := readStored(t, "kubeast-made")
	made.Spec.Panels["logs-made"] = model.Panel{Kind: "logs", Title: "made logs"}
	made.Spec.Layout.Items = append(made.Spec.Layout.Items, model.LayoutItem{Panel: "logs-made", Y: 90, W: 12, H: 8})
	for format, export := range map[string]func(*model.Dashboard) ([]byte, *ExportReport, error){"classic": Export, "v2": ExportV2} {
		out, _, err := export(made)
		if err != nil {
			t.Fatal(err)
		}
		for title, o := range exportedOptions(t, out) {
			if o[plainKey] != true {
				t.Errorf("%s: %q goes out without the mark: %v", format, title, o)
			}
		}
		again, rep := filledDoc(t, out)
		if len(rep.Filled) != 0 {
			t.Errorf("%s: written into a Kubeast panel: %+v", format, rep.Filled)
		}
		for _, p := range again.Spec.Panels {
			if p.Ext[filledKey] != nil {
				t.Errorf("%s: %s was filled", format, p.Title)
			}
		}
	}
}

// A panel added to an imported dashboard is marked; the file's own are not.
func TestFill_APanelAddedAfterTheImportIsMarked(t *testing.T) {
	d, _ := filledDoc(t, []byte(fillClassic))
	d.Spec.Panels["added"] = model.Panel{Kind: "logs", Title: "added"}
	d.Spec.Layout.Items = append(d.Spec.Layout.Items, model.LayoutItem{Panel: "added", Y: 90, W: 12, H: 8})
	out, _, err := Export(d)
	if err != nil {
		t.Fatal(err)
	}
	got := exportedOptions(t, out)
	if got["added"][plainKey] != true || got["all"][plainKey] != nil || got["bare"] != nil {
		t.Errorf("marks: added %v, all %v, bare %v", got["added"], got["all"], got["bare"])
	}
}

// sameDrawing exports d in both forms, imports each file as the API does and wants every panel's options back as d holds
// them, kubeast:plain aside: a file that draws otherwise once imported again has lost what the person saw.
func sameDrawing(t *testing.T, what string, d *model.Dashboard) {
	t.Helper()
	for format, export := range map[string]func(*model.Dashboard) ([]byte, *ExportReport, error){"classic": Export, "v2": ExportV2} {
		out, _, err := export(d)
		if err != nil {
			t.Fatalf("%s as %s: %v", what, format, err)
		}
		again, _ := filledDoc(t, out)
		back := map[string]model.Panel{}
		for _, p := range again.Spec.Panels {
			back[p.Title] = p
		}
		for _, p := range d.Spec.Panels {
			if got, ok := back[p.Title]; !ok || !sameDrawn(p, got) {
				t.Errorf("%s as %s: %q went out as %s and came back as %s", what, format, p.Title, mustJSON(p), mustJSON(got))
			}
		}
	}
}

// fillSource is one panel of this type and options, as a classic file and as a v2 one.
func fillSource(t *testing.T, kind, options string) map[string][]byte {
	t.Helper()
	classic := []byte(`{"title": "one", "schemaVersion": 42, "panels": [{"id": 1, "type": "` + kind + `", "title": "p", "gridPos": {"x": 0, "y": 0, "w": 12, "h": 8}, "options": ` + options + `}]}`)
	spec, err := ConvertV2(classic, DataSources{{Type: model.StorePrometheus, Default: true}})
	if err != nil {
		t.Fatal(err)
	}
	return map[string][]byte{"classic": classic, "v2": []byte(`{"apiVersion": "dashboard.grafana.app/v2", "kind": "Dashboard", "metadata": {"name": "one"}, "spec": ` + string(spec) + `}`)}
}

func editPanel(d *model.Dashboard, kind string, set map[string]string) {
	p := d.Spec.Panels["p1"]
	o := optionsOf(p)
	for k, v := range set {
		if v == "" {
			delete(o, k)
		} else {
			o[k] = json.RawMessage(v)
		}
	}
	p.Kind, p.Options = kind, mustJSON(o)
	d.Spec.Panels["p1"] = p
}

// The options of Fill(bare(p)) are those of p, kubeast:plain aside, whatever a person changed after the import.
func TestFill_AnEditedPanelDrawsTheSameAfterTheRoundTrip(t *testing.T) {
	on := map[string]string{"wrapLogMessage": `true`, "showLabels": `true`, "displayedFields": `["app"]`, "dedupStrategy": `"signature"`}
	allOn := `{"wrapLogMessage": true, "showLabels": true, "displayedFields": ["app"], "dedupStrategy": "signature"}`
	for _, c := range []struct {
		name, from, options, to string
		set                     map[string]string
	}{
		{"fields turned on", "logs", `{}`, "logs", map[string]string{"displayedFields": `["app"]`}},
		{"labels turned on", "logs", `{}`, "logs", map[string]string{"showLabels": `true`}},
		{"folding turned on", "logs", `{}`, "logs", map[string]string{"dedupStrategy": `"exact"`}},
		{"wrap turned on", "logs", `{}`, "logs", map[string]string{"wrapLogMessage": `true`}},
		{"all turned on", "logs", `{}`, "logs", on},
		{"wrap turned off", "logs", `{"wrapLogMessage": true}`, "logs", map[string]string{"wrapLogMessage": ""}},
		{"all turned off", "logs", allOn, "logs", map[string]string{"wrapLogMessage": "", "showLabels": "", "displayedFields": "", "dedupStrategy": ""}},
		{"reset", "logs", allOn, "logs", map[string]string{"wrapLogMessage": "", "showControls": "", "syntaxHighlighting": "", "kubeast.draw": ""}},
		{"a time series turned to logs", "timeseries", `{}`, "logs", nil},
		{"a time series turned to logs with fields", "timeseries", `{}`, "logs", on},
		{"logs turned to a stat", "logs", allOn, "stat", nil},
	} {
		for form, raw := range fillSource(t, c.from, c.options) {
			d, _ := filledDoc(t, raw)
			editPanel(d, c.to, c.set)
			sameDrawing(t, c.name+" from "+form, d)
		}
	}
}

// A panel imported from a file Kubeast wrote keeps its mark when its options are replaced whole.
func TestFill_AResetOfAMarkedPanelKeepsTheMark(t *testing.T) {
	d, _ := filledDoc(t, []byte(fillSource(t, "logs", `{"kubeast:plain": true}`)["classic"]))
	p := d.Spec.Panels["p1"]
	p.Options = nil
	d.Spec.Panels["p1"] = p
	out, _, err := Export(d)
	if err != nil {
		t.Fatal(err)
	}
	if got := exportedOptions(t, out)["p"]; got[plainKey] != true {
		t.Errorf("options %v", got)
	}
}

func TestFill_TheMarkIsAddedOnlyWhereItCanBe(t *testing.T) {
	d, _ := filledDoc(t, []byte(fillClassic))
	d.Spec.Panels["unsupported"] = model.Panel{Kind: model.Unsupported, Title: "u"}
	d.Spec.Panels["gone"] = model.Panel{Kind: "logs", Library: &model.LibraryRef{ID: "x", Missing: true}}
	got, err := bare(d)
	if err != nil {
		t.Fatal(err)
	}
	for _, name := range []string{"unsupported", "gone"} {
		if got.Spec.Panels[name].Options != nil {
			t.Errorf("%s was marked: %s", name, got.Spec.Panels[name].Options)
		}
	}
	// a source that no longer imports cannot tell which panels were its own
	broken := *d
	broken.Source = &model.Source{Kind: model.SourceGrafanaV1, Raw: json.RawMessage(`[]`)}
	broken.Spec.Panels = map[string]model.Panel{"added": {Kind: "logs"}}
	if got, err = bare(&broken); err != nil || got.Spec.Panels["added"].Options != nil {
		t.Errorf("marked without a source: %v %s", err, got.Spec.Panels["added"].Options)
	}
}

func TestFill_ADeletedDefaultIsAddedToTheList(t *testing.T) {
	d, _ := filledDoc(t, []byte(fillSource(t, "logs", `{"kubeast:plain": ["/options/detailsMode"]}`)["classic"]))
	editPanel(d, "logs", map[string]string{"showControls": ""})
	got, err := bare(d)
	if err != nil {
		t.Fatal(err)
	}
	wantJSON(t, "the list", string(optionsOf(got.Spec.Panels["p1"])[plainKey]), `["/options/detailsMode", "/options/showControls"]`)
}

func TestFill_OnlyDrawnColoursAreCountedAndAMarkedPanelIsNotCalledOther(t *testing.T) {
	_, rep := filledDoc(t, []byte(`{"title": "d", "schemaVersion": 42, "panels": [
	  {"id": 1, "type": "nodeGraph", "gridPos": {"x": 0, "y": 0, "w": 12, "h": 8}, "options": {"kubeast:plain": true}},
	  {"id": 2, "type": "stat", "gridPos": {"x": 12, "y": 0, "w": 12, "h": 8}, "fieldConfig": {"defaults": {}, "overrides": [
	    {"matcher": {"id": "byName", "options": "x"}, "properties": [
	      {"id": "color", "value": {"mode": "palette-classic", "fixedColor": "#123456"}},
	      {"id": "mappings", "value": [{"type": "value", "options": {"1": {"color": "#123456"}}}]}]}]}}]}`))
	for _, f := range rep.Adjusted {
		// the override mapping is drawn and counted; a fixedColor outside the fixed mode is not
		if strings.Contains(f.Reason, "call map") || strings.Contains(f.Reason, "colours of overrides") && !strings.HasPrefix(f.Reason, "1 ") {
			t.Errorf("unwanted: %+v", f)
		}
	}
}

const fillSeries = `{"title": "d", "schemaVersion": 42, "panels": [
  {"id": 1, "type": "timeseries", "title": "lines", "gridPos": {"x": 0, "y": 0, "w": 12, "h": 8},
    "fieldConfig": {"defaults": {"mappings": [{"type": "value", "options": {"1": {"text": "up"}}}]},
      "overrides": [{"matcher": {"id": "byName", "options": "x"}, "properties": [{"id": "custom.thresholdsStyle", "value": {"mode": "line"}}]}]}},
  {"id": 2, "type": "state-timeline", "title": "states", "gridPos": {"x": 12, "y": 0, "w": 12, "h": 8}, "fieldConfig": {"defaults": {"custom": {"spanNulls": true}}, "overrides": []}},
  {"id": 3, "type": "status-history", "title": "history", "gridPos": {"x": 0, "y": 8, "w": 12, "h": 8}}]}`

func TestFill_SeriesAndStateRows(t *testing.T) {
	d, _ := filledDoc(t, []byte(fillSeries))
	wantJSON(t, "lines", optionsOfPanel(t, d, "p1"), `{"tooltip": {"mode": "single"}, "kubeast.draw": {"thresholdLine": "solid", "axisText": "mapped"}}`)
	wantJSON(t, "states", optionsOfPanel(t, d, "p2"), `{"perPage": 0}`)
	wantJSON(t, "states custom", string(d.Spec.Panels["p2"].Ext["fieldConfig.defaults.custom"]), `{"spanNulls": true, "fillOpacity": 70, "lineWidth": 0}`)
	wantJSON(t, "history custom", string(d.Spec.Panels["p3"].Ext["fieldConfig.defaults.custom"]), `{"fillOpacity": 70}`)
}

// A draw setting the person changes or takes out after the import comes back as they left it.
func TestFill_ADrawSettingSurvivesTheRoundTrip(t *testing.T) {
	spec, err := ConvertV2([]byte(fillSeries), DataSources{{Type: model.StorePrometheus, Default: true}})
	if err != nil {
		t.Fatal(err)
	}
	v2 := `{"apiVersion": "dashboard.grafana.app/v2", "kind": "Dashboard", "metadata": {"name": "d"}, "spec": ` + string(spec) + `}`
	for form, raw := range map[string]string{"classic": fillSeries, "v2": v2} {
		for name, custom := range map[string]string{"untouched": "", "removed": `{}`, "changed": `{"fillOpacity": 30}`} {
			d, _ := filledDoc(t, []byte(raw))
			if custom != "" {
				p := d.Spec.Panels["p2"]
				p.Ext["fieldConfig.defaults.custom"] = json.RawMessage(custom)
				d.Spec.Panels["p2"] = p
			}
			sameDrawing(t, name+" from "+form, d)
		}
		d, _ := filledDoc(t, []byte(raw))
		p := d.Spec.Panels["p1"]
		p.FieldDefaults.Mappings, p.Overrides = nil, nil
		d.Spec.Panels["p1"] = p
		sameDrawing(t, "conditions gone from "+form, d)
	}
}

// numberPanels is one panel of each kind the number rows write into, saved by the Grafana version named.
func numberPanels(version string) string {
	out := []string{}
	for i, kind := range []string{"stat", "gauge", "bargauge", "barchart", "piechart", "heatmap"} {
		extra := ""
		if version != "" {
			extra = `, "pluginVersion": "` + version + `"`
		}
		out = append(out, fmt.Sprintf(`{"id": %d, "type": %q, "title": %q, "gridPos": {"x": 0, "y": %d, "w": 12, "h": 8}%s}`, i+1, kind, kind, i*8, extra))
	}
	return `{"title": "n", "schemaVersion": 42, "panels": [` + strings.Join(out, ",") + `]}`
}

func panelTitled(t *testing.T, d *model.Dashboard, title string) model.Panel {
	t.Helper()
	for _, p := range d.Spec.Panels {
		if p.Title == title {
			return p
		}
	}
	t.Fatalf("no panel %s", title)
	return model.Panel{}
}

func TestFill_NumberPanelRows(t *testing.T) {
	d, rep := filledDoc(t, []byte(numberPanels("13.2.1")))
	for title, want := range map[string]string{
		"stat":     `{}`,
		"gauge":    `{"effects": {"gradient": true}, "barShape": "flat"}`,
		"bargauge": `{"displayMode": "gradient", "valueMode": "color", "namePlacement": "auto"}`,
		"piechart": `{"sort": "desc", "legend": {"placement": "bottom"}}`,
		"heatmap":  `{"color": {"mode": "scheme", "scheme": "Oranges"}}`,
	} {
		got := string(panelTitled(t, d, title).Options)
		if got == "" {
			got = `{}`
		}
		wantJSON(t, title, got, want)
	}
	wantJSON(t, "barchart custom", string(panelTitled(t, d, "barchart").Ext["fieldConfig.defaults.custom"]), `{"fillOpacity": 80, "lineWidth": 1}`)
	for _, title := range []string{"stat", "gauge", "bargauge"} {
		wantJSON(t, title+" thresholds", string(mustJSON(panelTitled(t, d, title).FieldDefaults.Thresholds)), grafanaThresholds)
	}
	for _, title := range []string{"barchart", "piechart", "heatmap"} {
		if panelTitled(t, d, title).FieldDefaults.Thresholds != nil {
			t.Errorf("%s was given thresholds", title)
		}
	}
	if !slices.ContainsFunc(rep.Adjusted, func(f Finding) bool { return strings.Contains(f.Reason, "Oranges drawn in theme colours") }) {
		t.Errorf("the scheme is not reported: %+v", rep.Adjusted)
	}
}

func TestFill_PinnedRowsNeedTheirGrafanaVersion(t *testing.T) {
	for _, version := range []string{"", "13.1.0", "13.20.0"} {
		d, rep := filledDoc(t, []byte(numberPanels(version)))
		for _, title := range []string{"gauge", "heatmap"} {
			p := panelTitled(t, d, title)
			if p.Ext[filledKey] != nil || p.FieldDefaults.Thresholds != nil {
				t.Errorf("%q: %s was filled: %s", version, title, p.Options)
			}
		}
		said := 0
		for _, f := range rep.Adjusted {
			if strings.HasPrefix(f.Reason, "no Grafana default written") {
				said++
			}
		}
		if said != 2 {
			t.Errorf("%q: %d findings, want 2: %+v", version, said, rep.Adjusted)
		}
	}
}

func TestFill_EachValueFollowsTheFile(t *testing.T) {
	d, _ := filledDoc(t, []byte(fillSource(t, "piechart", `{"reduceOptions": {"values": true}}`)["classic"]))
	wantJSON(t, "pie", optionsOfPanel(t, d, "p1"), `{"reduceOptions": {"values": true}, "sort": "desc", "legend": {"placement": "bottom"}, "kubeast.draw": {"eachValue": true}}`)
}

// Gradient modes the screen does not draw are said.
func TestFill_ReportsAGradientDrawnSolid(t *testing.T) {
	_, rep := filledDoc(t, []byte(`{"title": "d", "schemaVersion": 42, "panels": [{"id": 1, "type": "barchart", "gridPos": {"x": 0, "y": 0, "w": 12, "h": 8}, "fieldConfig": {"defaults": {"custom": {"gradientMode": "hue"}}, "overrides": []}}]}`))
	said := func(f Finding) bool { return strings.Contains(f.Reason, "gradient") }
	if slices.ContainsFunc(rep.Adjusted, said) || !slices.ContainsFunc(rep.Unsupported, func(f Finding) bool { return strings.Contains(f.Reason, "gradient shading (hue)") }) {
		t.Errorf("not said once: %+v %+v", rep.Adjusted, rep.Unsupported)
	}
}

// What a person changed or took out of the number panels' defaults comes back as they left it.
func TestFill_NumberPanelEditsSurviveTheRoundTrip(t *testing.T) {
	spec, err := ConvertV2([]byte(numberPanels("13.2.1")), DataSources{{Type: model.StorePrometheus, Default: true}})
	if err != nil {
		t.Fatal(err)
	}
	v2 := `{"apiVersion": "dashboard.grafana.app/v2", "kind": "Dashboard", "metadata": {"name": "n"}, "spec": ` + string(spec) + `}`
	for form, raw := range map[string]string{"classic": numberPanels("13.2.1"), "v2": v2} {
		for _, change := range []string{"untouched", "removed", "changed"} {
			d, _ := filledDoc(t, []byte(raw))
			for name, p := range d.Spec.Panels {
				switch change {
				case "removed":
					p.Options, p.FieldDefaults.Thresholds = nil, nil
				case "changed":
					if p.FieldDefaults.Thresholds != nil {
						at := 50.0
						p.FieldDefaults.Thresholds = &model.Thresholds{Mode: "absolute", Steps: []model.ThresholdStep{{Color: "state-ok"}, {Value: &at, Color: "state-warn"}}}
					}
				}
				d.Spec.Panels[name] = p
			}
			sameDrawing(t, change+" from "+form, d)
		}
	}
}

// A migrated graph is told to show one series only where its old tooltip says it does not show all.
func TestFill_AnOldGraphThatSharesItsTooltipKeepsIt(t *testing.T) {
	d, _ := filledDoc(t, []byte(`{"title": "d", "schemaVersion": 42, "panels": [
  {"id": 1, "type": "graph", "title": "all", "gridPos": {"x": 0, "y": 0, "w": 12, "h": 8}, "tooltip": {"shared": true}},
  {"id": 2, "type": "graph", "title": "one", "gridPos": {"x": 12, "y": 0, "w": 12, "h": 8}, "tooltip": {"shared": false}},
  {"id": 3, "type": "graph", "title": "none", "gridPos": {"x": 0, "y": 8, "w": 12, "h": 8}}]}`))
	for _, p := range []string{"p1", "p2", "p3"} {
		want := `{}`
		if p == "p2" {
			want = `{"tooltip": {"mode": "single"}}`
		}
		wantJSON(t, p, cmp.Or(optionsOfPanel(t, d, p), "{}"), want)
	}
}

// A panel of an old kind keeps its own settings: no default of the new kind is written over them.
func TestFill_AnOldPanelKindTakesNoNewDefault(t *testing.T) {
	d, rep := filledDoc(t, []byte(`{"title": "d", "schemaVersion": 42, "panels": [
  {"id": 1, "type": "singlestat", "title": "one", "gridPos": {"x": 0, "y": 0, "w": 12, "h": 8}, "thresholds": "90,95"},
  {"id": 2, "type": "grafana-piechart-panel", "title": "pie", "gridPos": {"x": 12, "y": 0, "w": 12, "h": 8}}]}`))
	for _, title := range []string{"one", "pie"} {
		// the old settings are moved, but no default is filled in
		if p := panelTitled(t, d, title); strings.Contains(string(p.Ext[filledKey]), `"`+whyFilled+`"`) || p.FieldDefaults.Thresholds != nil {
			t.Errorf("%s was filled: %s %s", title, p.Options, mustJSON(p.FieldDefaults))
		}
	}
	if len(rep.Filled) != 0 {
		t.Errorf("reported: %+v", rep.Filled)
	}
}

func TestFill_APinnedVersionMayBeginWithV(t *testing.T) {
	d, _ := filledDoc(t, []byte(numberPanels("v13.2.1")))
	for _, title := range []string{"gauge", "heatmap"} {
		if panelTitled(t, d, title).Ext[filledKey] == nil {
			t.Errorf("%s of v13.2.1 was not filled", title)
		}
	}
}

// axisPanels is one panel of each kind that draws on the axes, saved by the Grafana version named ("": none).
func axisPanels(version string) string {
	extra := ""
	if version != "" {
		extra = `, "pluginVersion": "` + version + `"`
	}
	out := []string{}
	for i, kind := range []string{"histogram", "candlestick", "trend", "xychart"} {
		out = append(out, fmt.Sprintf(`{"id": %d, "type": %q, "title": %q, "gridPos": {"x": 0, "y": %d, "w": 12, "h": 8}%s}`, i+1, kind, kind, i*8, extra))
	}
	return `{"title": "a", "schemaVersion": 42, "panels": [` + strings.Join(out, ",") + `]}`
}

func TestFill_AxisPanelRows(t *testing.T) {
	d, _ := filledDoc(t, []byte(axisPanels("13.2.4")))
	for title, want := range map[string]string{
		"histogram":   `{"kubeast.draw": {"axes": true}}`,
		"candlestick": `{"colors": {"up": "green", "down": "red"}, "kubeast.draw": {"axes": true, "marks": true}}`,
		"trend":       `{"tooltip": {"mode": "single"}, "kubeast.draw": {"axes": true}}`,
		"xychart":     `{"tooltip": {"mode": "single"}, "kubeast.draw": {"axes": true}}`,
	} {
		wantJSON(t, title, string(panelTitled(t, d, title).Options), want)
	}
	wantJSON(t, "histogram custom", string(panelTitled(t, d, "histogram").Ext["fieldConfig.defaults.custom"]), `{"fillOpacity": 80, "lineWidth": 1}`)
	wantJSON(t, "xy custom", string(panelTitled(t, d, "xychart").Ext["fieldConfig.defaults.custom"]), `{"pointSize": {"fixed": 5}, "fillOpacity": 50, "pointStrokeWidth": 1}`)
}

// An XY chart of a Grafana version that was not checked, or of none, takes no default and no switch; the other kinds do.
func TestFill_AnXYChartOfAnotherVersionTakesNothing(t *testing.T) {
	for _, version := range []string{"", "13.1.0"} {
		d, rep := filledDoc(t, []byte(axisPanels(version)))
		if p := panelTitled(t, d, "xychart"); p.Ext[filledKey] != nil || p.Ext["fieldConfig.defaults.custom"] != nil {
			t.Errorf("%q: the XY chart was filled: %s", version, p.Options)
		}
		if panelTitled(t, d, "trend").Ext[filledKey] == nil || panelTitled(t, d, "candlestick").Ext[filledKey] == nil {
			t.Errorf("%q: the kinds that do not depend on the version were not filled", version)
		}
		if !slices.ContainsFunc(rep.Adjusted, func(f Finding) bool { return strings.HasPrefix(f.Reason, "no Grafana default written") }) {
			t.Errorf("%q: not said: %+v", version, rep.Adjusted)
		}
	}
}

func TestFill_AxisPanelEditsSurviveTheRoundTrip(t *testing.T) {
	raw := []byte(axisPanels("13.2.4"))
	for _, change := range []string{"untouched", "removed"} {
		d, _ := filledDoc(t, raw)
		if change == "removed" {
			for name, p := range d.Spec.Panels {
				p.Options = nil
				d.Spec.Panels[name] = p
			}
		}
		sameDrawing(t, change, d)
	}
}

// A map's scale is written off only where the file has no control of its own, and such a line does not go out.
func TestFill_TheMapScaleIsWrittenOffOnlyWithoutControls(t *testing.T) {
	for _, c := range []struct{ options, want string }{
		{`{}`, `{"controls": {"showScale": false}}`},
		{`{"controls": {"showScale": true}}`, `{"controls": {"showScale": true}}`},
		{`{"controls": {"showZoom": true}}`, `{"controls": {"showZoom": true}}`},
	} {
		for format, raw := range fillSource(t, "geomap", c.options) {
			d, _ := filledDoc(t, raw)
			wantJSON(t, format+" "+c.options, optionsOfPanel(t, d, "p1"), c.want)
		}
	}
	d, _ := filledDoc(t, fillSource(t, "geomap", `{}`)["classic"])
	for format, export := range map[string]func(*model.Dashboard) ([]byte, *ExportReport, error){"classic": Export, "v2": ExportV2} {
		out, _, err := export(d)
		if err != nil {
			t.Fatal(err)
		}
		if got := exportedOptions(t, out)["p"]; got["controls"] != nil {
			t.Errorf("%s: went out with %v", format, got)
		}
	}
	// another control added afterwards: the scale stays off through a file and back
	editPanel(d, "geomap", map[string]string{"controls": `{"showZoom": false, "showScale": false}`})
	sameDrawing(t, "another control", d)
}

// A canvas's constraints and its connections' direction are not read yet, and the report says so.
func TestFill_ReportsWhatACanvasDoesNotDrawYet(t *testing.T) {
	const at = "panels.p1.options"
	said := func(options string) string {
		_, rep := filledDoc(t, fillSource(t, "canvas", options)["classic"])
		for _, f := range rep.Unsupported {
			if f.Path == at && strings.HasPrefix(f.Reason, "kept but not drawn yet") {
				return f.Reason
			}
		}
		return ""
	}
	held := `{"type": "rectangle", "name": "a", "constraint": {"horizontal": "right", "vertical": "top"}}`
	low := `{"type": "rectangle", "name": "a", "constraint": {"horizontal": "left", "vertical": "scale"}}`
	linked := `{"type": "rectangle", "name": "a", "connections": [{"targetName": "b"}]}`
	plain := `{"type": "rectangle", "name": "b", "constraint": {"horizontal": "left", "vertical": "top"}}`
	for _, c := range []struct{ elements, want string }{
		{plain, ""},
		{held, "kept but not drawn yet: canvas element constraints"},
		{low, "kept but not drawn yet: canvas element constraints"},
		{linked, "kept but not drawn yet: canvas connection direction"},
		{`{"type": "frame", "elements": [` + held + `, ` + linked + `]}`, "kept but not drawn yet: canvas element constraints, canvas connection direction"},
	} {
		if got := said(`{"root": {"elements": [` + c.elements + `]}}`); got != c.want {
			t.Errorf("%s: %q, want %q", c.elements, got, c.want)
		}
	}
}

// Frames nested deep are walked over one decoding, not read again at each depth.
func TestFill_DeeplyNestedCanvasFramesAreWalkedOnce(t *testing.T) {
	const depth = 4000
	root := strings.Repeat(`{"type":"frame","elements":[`, depth) + `{"type":"text","name":"` + strings.Repeat("a", 800_000) + `","constraint":{"horizontal":"right"}}` + strings.Repeat(`]}`, depth)
	start := time.Now()
	got := canvasNotDrawn(obj{"root": json.RawMessage(root)})
	if took := time.Since(start); took > 5*time.Second {
		t.Errorf("took %s", took)
	}
	if !slices.Contains(got, "canvas element constraints") {
		t.Errorf("the innermost element is not reached: %v", got)
	}
}

func TestFill_WhatIsNotDrawnIsNamedOnce(t *testing.T) {
	_, rep := filledDoc(t, []byte(`{"title": "d", "schemaVersion": 42, "panels": [
  {"id": 1, "type": "text", "title": "rows", "gridPos": {"x": 0, "y": 0, "w": 12, "h": 8}, "options": {"mode": "code", "content": "a", "renderMode": "perRow", "code": {"language": "go"}}},
  {"id": 2, "type": "table", "title": "cells", "gridPos": {"x": 12, "y": 0, "w": 12, "h": 8}, "fieldConfig": {"defaults": {"actions": [], "custom": {"cellOptions": {"type": "geo"}}}, "overrides": [
    {"matcher": {"id": "byName", "options": "a", "scope": "nested"}, "properties": [{"id": "actions", "value": []}]}]}}]}`))
	said := ""
	for _, f := range rep.Unsupported {
		said += f.Reason + "\n"
	}
	for _, want := range []string{"a text panel drawn once per row", "syntax colouring of code in a text panel", "geo cells", "override for a nested table"} {
		if strings.Count(said, want) != 1 {
			t.Errorf("%q in %q", want, said)
		}
	}
	if strings.Contains(said, "actions") {
		t.Errorf("an empty list of actions is named: %q", said)
	}
}

const fillLists = `{"title": "d", "schemaVersion": 42, "panels": [
  {"id": 1, "type": "table", "title": "t", "gridPos": {"x": 0, "y": 0, "w": 12, "h": 8}},
  {"id": 2, "type": "dashlist", "title": "all", "gridPos": {"x": 12, "y": 0, "w": 12, "h": 8}},
  {"id": 3, "type": "dashlist", "title": "search", "gridPos": {"x": 0, "y": 8, "w": 12, "h": 8}, "options": {"showSearch": true}},
  {"id": 4, "type": "annolist", "title": "notes", "gridPos": {"x": 12, "y": 8, "w": 12, "h": 8}},
  {"id": 5, "type": "text", "title": "html", "gridPos": {"x": 0, "y": 16, "w": 12, "h": 8}, "options": {"mode": "html", "content": "<img src=x>"}}]}`

func TestFill_TheListAndTableRowsAndWhatIsNotDrawnYet(t *testing.T) {
	d, rep := filledDoc(t, []byte(fillLists))
	wantJSON(t, "table", string(d.Spec.Panels["p1"].Ext["fieldConfig.defaults.custom"]), `{"minWidth": 150}`)
	wantJSON(t, "no switch", optionsOfPanel(t, d, "p2"), `{"showStarred": true}`)
	wantJSON(t, "a switch", optionsOfPanel(t, d, "p3"), `{"showSearch": true}`)
	wantJSON(t, "notes", optionsOfPanel(t, d, "p4"), `{"showNotes": true}`)
	want := "kept but not drawn yet: the HTML mode of a text panel, images"
	if !slices.ContainsFunc(rep.Unsupported, func(f Finding) bool { return f.Path == "panels.p5.options" && f.Reason == want }) {
		t.Errorf("the report does not name what is not drawn yet: %+v", rep.Unsupported)
	}
	sameDrawing(t, "lists", d)
}

// Whether the v2 conversion carries a matcher's scope to the importer: the report says the same of a v2 file.
func TestFill_ANestedTableOverrideOfAV2FileIsNamed(t *testing.T) {
	raw := []byte(`{"apiVersion": "dashboard.grafana.app/v2", "kind": "Dashboard", "metadata": {"name": "n"}, "spec": {
  "title": "n", "cursorSync": "Off", "preload": false, "tags": [], "links": [], "annotations": [], "variables": [],
  "timeSettings": {"from": "now-6h", "to": "now", "autoRefresh": "", "autoRefreshIntervals": [], "hideTimepicker": false, "fiscalYearStartMonth": 0},
  "elements": {"panel-1": {"kind": "Panel", "spec": {"id": 1, "title": "t", "links": [],
    "data": {"kind": "QueryGroup", "spec": {"queries": [], "transformations": [], "queryOptions": {}}},
    "vizConfig": {"kind": "VizConfig", "group": "table", "version": "13.3.0", "spec": {"options": {}, "fieldConfig": {"defaults": {}, "overrides": [
      {"matcher": {"id": "byName", "options": "a", "scope": "nested"}, "properties": [{"id": "unit", "value": "s"}]}]}}}}}},
  "layout": {"kind": "GridLayout", "spec": {"items": [{"kind": "GridLayoutItem", "spec": {"x": 0, "y": 0, "width": 12, "height": 8, "element": {"kind": "ElementReference", "name": "panel-1"}}}]}}}}`)
	_, rep, err := Import(raw)
	if err != nil {
		t.Fatal(err)
	}
	if !slices.ContainsFunc(rep.Unsupported, func(f Finding) bool { return strings.Contains(f.Reason, "override for a nested table") }) {
		t.Errorf("not named: %+v", rep.Unsupported)
	}
}

// Frames nested deep are walked over one decoding, not read again at each depth.
func TestFill_TheReportWalksDeeplyNestedCanvasFramesOnce(t *testing.T) {
	const depth = 4000
	root := strings.Repeat(`{"type":"frame","elements":[`, depth) + `{"type":"server","name":"` + strings.Repeat("a", 800_000) + `","constraint":{"horizontal":"right"}}` + strings.Repeat(`]}`, depth)
	start := time.Now()
	got := deferred(model.Panel{Kind: "canvas"}, obj{"root": json.RawMessage(root)})
	if took := time.Since(start); took > 5*time.Second {
		t.Errorf("took %s", took)
	}
	if !slices.Contains(got, "canvas element server") {
		t.Errorf("the innermost element is not reached: %v", got)
	}
}
