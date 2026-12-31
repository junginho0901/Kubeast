package grafana

import (
	"encoding/json"
	"fmt"
	"regexp"
	"slices"
	"strings"
	"testing"

	"github.com/junginho0901/kubeast/services/dashboards-service-go/internal/model"
)

// oldFile is a classic file of one panel of an old kind with the settings given.
func oldFile(typ, settings string) []byte {
	if settings != "" {
		settings = ", " + settings
	}
	return []byte(fmt.Sprintf(`{"title": "old", "schemaVersion": 36, "panels": [{"id": 1, "type": %q, "title": "p", "gridPos": {"x": 0, "y": 0, "w": 12, "h": 8}%s}]}`, typ, settings))
}

// moved is what a new import writes into that panel, by JSON Pointer, and the report's line for it. A group it made and
// the switches Fill writes besides are left out.
func moved(t *testing.T, typ, settings string) (map[string]string, string) {
	t.Helper()
	d, rep := filledDoc(t, oldFile(typ, settings))
	p := d.Spec.Panels["p1"]
	var lines []filledLine
	_ = json.Unmarshal(p.Ext[filledKey], &lines)
	out := map[string]string{}
	entries := map[string]int{}
	for _, l := range lines {
		if l.Why != whyMoved || string(l.Value) == "{}" {
			continue
		}
		key := l.Path
		if key == "/overrides" || key == "/transforms" {
			key = fmt.Sprintf("%s/%d", key, entries[l.Path])
			entries[l.Path]++
		}
		out[key] = string(l.Value)
	}
	said := ""
	for _, f := range rep.Adjusted {
		if strings.HasSuffix(f.Reason, oldKindNote) {
			t.Errorf("Import's line stayed: %s", f.Reason)
		}
		if f.Path == "panels.p1.type" {
			said += f.Reason
		}
	}
	return out, said
}

// reasonRe is the bracketed why after a name in the report.
var reasonRe = regexp.MustCompile(` \([^)]*\)`)

const (
	custom = "/ext/fieldConfig.defaults.custom/"
	named  = `{"matcher":{"kind":"byName","value":"a"},"set":`
)

func TestMoveOld_WhatEachSettingBecomes(t *testing.T) {
	points := map[string]string{custom + "drawStyle": `"points"`}
	with := func(more ...string) map[string]string {
		out := map[string]string{custom + "drawStyle": `"points"`}
		for i := 0; i < len(more); i += 2 {
			out[more[i]] = more[i+1]
		}
		return out
	}
	stat := func(more ...string) map[string]string {
		out := map[string]string{"/options/reduceOptions/calcs": `["mean"]`, "/options/colorMode": `"none"`, "/options/graphMode": `"none"`}
		for i := 0; i < len(more); i += 2 {
			out[more[i]] = more[i+1]
		}
		return out
	}
	column := func(set string) map[string]string { return map[string]string{"/overrides/0": named + set + `}`} }
	for _, c := range []struct {
		name, typ, settings string
		want                map[string]string
		not                 string // what the report names as not moved, "" for none
	}{
		{"nothing", "graph", "", points, ""},
		{"axis", "graph", `"yaxes": [{"format": "bytes", "decimals": 3, "min": "5", "max": 500, "label": "made up", "logBase": 10}, {}]`,
			with("/fieldDefaults/unit", `"bytes"`, "/fieldDefaults/decimals", `3`, "/fieldDefaults/min", `5`, "/fieldDefaults/max", `500`,
				custom+"axisLabel", `"made up"`, custom+"scaleDistribution", `{"log":10,"type":"log"}`, custom+"axisPlacement", `"hidden"`), ""},
		{"axis shown", "graph", `"yaxes": [{"show": true}, {"show": true}], "lines": true, "fill": 1, "linewidth": 1, "nullPointMode": "null"`,
			map[string]string{custom + "drawStyle": `"line"`, custom + "showPoints": `"never"`, custom + "fillOpacity": `10`, custom + "lineWidth": `1`}, ""},
		{"right axis", "graph", `"yaxes": [{}, {"format": "percent"}], "seriesOverrides": [{"alias": "a", "yaxis": 2}]`,
			with(custom+"axisPlacement", `"hidden"`, "/overrides/0", named+`{"custom.axisPlacement":"right","unit":"percent"}}`), ""},
		{"bars", "graph", `"bars": true`, map[string]string{custom + "drawStyle": `"bars"`, custom + "fillOpacity": `100`, custom + "showPoints": `"never"`}, ""},
		{"points", "graph", `"points": true, "pointradius": 5`, with(custom+"showPoints", `"always"`, custom+"pointSize", `12`), ""},
		{"another radius", "graph", `"points": true, "pointradius": 2`, with(custom+"showPoints", `"always"`), "pointradius"},
		{"dashes, step, stack", "graph", `"dashes": true, "dashLength": 4, "spaceLength": 6, "steppedLine": true, "stack": true, "percentage": true, "nullPointMode": "connected"`,
			with(custom+"lineStyle", `{"dash":[4,6],"fill":"dash"}`, custom+"lineInterpolation", `"stepAfter"`, custom+"stacking", `{"group":"A","mode":"percent"}`, custom+"spanNulls", `true`), ""},
		{"series", "graph", `"aliasColors": {"a": "#ff0000"}, "seriesOverrides": [{"alias": "/b.*/", "linewidth": 5, "fill": 2, "transform": "negative-Y", "zindex": 1}]`,
			with("/overrides/0", named+`{"color":{"fixedColor":"#ff0000","mode":"fixed"}}}`,
				"/overrides/1", `{"matcher":{"kind":"byRegexp","value":"/b.*/"},"set":{"custom.fillOpacity":20,"custom.lineWidth":5,"custom.transform":"negative-Y"}}`), "seriesOverrides.zindex"},
		{"thresholds", "graph", `"thresholds": [{"value": 12, "op": "gt", "colorMode": "critical", "line": true, "fill": true}]`,
			with("/fieldDefaults/thresholds", `{"mode":"absolute","steps":[{"color":"neutral"},{"value":12,"color":"state-crit"}]}`,
				"/ext/fieldConfig.defaults.thresholds", `{"mode":"absolute","steps":[{"color":"transparent"},{"color":"red","value":12}]}`,
				custom+"thresholdsStyle", `{"mode":"line+area"}`), ""},
		{"warning threshold", "graph", `"thresholds": [{"value": 12, "op": "gt", "colorMode": "warning", "line": true}]`, points,
			"thresholds"},
		{"legend", "graph", `"legend": {"show": false, "alignAsTable": true, "rightSide": true, "sideWidth": 250, "values": true, "min": true, "max": true, "avg": true, "current": true, "total": true, "sort": "max", "hideZero": true}`,
			with("/options/legend/showLegend", `false`, "/options/legend/displayMode", `"table"`, "/options/legend/placement", `"right"`, "/options/legend/width", `250`,
				"/options/legend/calcs", `["mean","lastNotNull","max","min","sum"]`), "legend.sort, legend.hideZero"},
		{"shared tooltip", "graph", `"tooltip": {"shared": true, "sort": 0, "value_type": "individual"}`, points, ""},
		{"one series tooltip", "graph", `"tooltip": {"shared": false, "sort": 2}`, with("/options/tooltip/mode", `"single"`), "tooltip.sort"},
		{"not moved", "graph", `"nullPointMode": "null as zero", "fillGradient": 5, "xaxis": {"mode": "series", "show": false}, "alert": {"name": "x"}`,
			points, "fillGradient, null as zero, xaxis.mode series, xaxis.show, alert"},
		{"the new key wins", "graph", `"lines": true, "linewidth": 4, "yaxes": [{"format": "bytes", "show": true}], "fieldConfig": {"defaults": {"unit": "s", "custom": {"lineWidth": 2}}}`,
			map[string]string{custom + "drawStyle": `"line"`, custom + "showPoints": `"never"`}, ""},

		{"stat", "singlestat", "", stat(), ""},
		{"stat numbers", "singlestat", `"format": "bytes", "decimals": 3, "valueName": "current", "tableColumn": "b", "nullText": "none here"`,
			stat("/options/reduceOptions/calcs", `["lastNotNull"]`, "/fieldDefaults/unit", `"bytes"`, "/fieldDefaults/decimals", `3`,
				"/fieldDefaults/noValue", `"none here"`), "tableColumn"},
		{"stat colours", "singlestat", `"thresholds": "10,20", "colors": ["#299c46", "#e58a27", "#d44a3a"], "colorValue": true, "sparkline": {"show": true, "lineColor": "#ff0000"}`,
			stat("/options/colorMode", `"value"`, "/options/graphMode", `"area"`,
				"/fieldDefaults/thresholds", `{"mode":"absolute","steps":[{"color":"state-ok"},{"value":10,"color":"state-warn"},{"value":20,"color":"state-crit"}]}`,
				"/ext/fieldConfig.defaults.thresholds", `{"mode":"absolute","steps":[{"color":"#299c46"},{"color":"#e58a27","value":10},{"color":"#d44a3a","value":20}]}`), "sparkline.lineColor"},
		{"stat gauge and words", "singlestat", `"gauge": {"show": true, "minValue": 5, "maxValue": 500, "thresholdLabels": true}, "prefix": "pre", "postfix": "post", "valueFontSize": "120%", "nullPointMode": "connected", "valueName": "diff"`,
			map[string]string{"/options/colorMode": `"none"`, "/options/graphMode": `"none"`, "/fieldDefaults/min": `5`, "/fieldDefaults/max": `500`},
			"valueName diff, gauge.show, gauge.thresholdLabels, prefix, postfix, valueFontSize"},
		{"stat value maps", "singlestat", `"mappingType": 1, "valueMaps": [{"op": "=", "text": "N/A", "value": "null"}, {"op": "=", "text": "ONE", "value": "1"}]`,
			stat("/fieldDefaults/mappings", `[{"type":"special","options":{"match":"null","result":{"text":"N/A"}}},{"type":"value","options":{"1":{"text":"ONE"}}}]`), ""},
		{"stat range maps", "singlestat", `"mappingType": 2, "rangeMaps": [{"from": "0", "to": "100", "text": "LOW"}]`,
			stat("/fieldDefaults/mappings", `[{"type":"range","options":{"from":0,"to":100,"result":{"text":"LOW"}}}]`), ""},

		{"hidden", "table-old", `"styles": [{"pattern": "a", "type": "hidden"}]`, column(`{"custom.hidden":true}`), ""},
		{"number", "table-old", `"styles": [{"pattern": "a", "alias": "Renamed", "type": "number", "unit": "bytes", "decimals": 3}]`,
			column(`{"decimals":3,"displayName":"Renamed","unit":"bytes"}`), ""},
		{"date", "table-old", `"styles": [{"pattern": "a", "type": "date", "dateFormat": "YYYY-MM-DD"}]`, column(`{"unit":"time: YYYY-MM-DD"}`), ""},
		{"cell colours", "table-old", `"styles": [{"pattern": "a", "type": "number", "thresholds": ["10", "20"], "colors": ["#299c46", "#e58a27", "#d44a3a"], "colorMode": "value"}]`,
			column(`{"custom.cellOptions":{"type":"color-text"},"thresholds":{"mode":"absolute","steps":[{"color":"#299c46"},{"color":"#e58a27","value":10},{"color":"#d44a3a","value":20}]}}`), ""},
		{"link", "table-old", `"styles": [{"pattern": "a", "link": true, "linkUrl": "https://example.invalid/x", "linkTooltip": "tip"}]`,
			column(`{"links":[{"targetBlank":false,"title":"tip","url":"https://example.invalid/x"}]}`), ""},
		{"every column first", "table-old", `"styles": [{"pattern": "a", "type": "date", "dateFormat": "YYYY-MM-DD"}, {"pattern": "/.*/", "type": "number", "unit": "short"}], "transform": "timeseries_to_columns"`,
			map[string]string{"/overrides/0": `{"matcher":{"kind":"byRegexp","value":"/.*/"},"set":{"unit":"short"}}`, "/overrides/1": named + `{"unit":"time: YYYY-MM-DD"}}`,
				"/transforms/0": `{"id":"seriesToColumns","options":{"reducers":[]}}`}, ""},
		{"table rest", "table-old", `"transform": "timeseries_to_columns", "sort": {"col": 2, "desc": true}, "columns": [{"text": "a"}], "pageSize": 2, "fontSize": "150%", "scroll": false`,
			map[string]string{}, "transform timeseries_to_columns, sort, columns, pageSize, fontSize, scroll"},
		{"table words", "table-old", `"styles": [{"pattern": "a", "type": "string", "preserveFormat": true, "sanitize": true, "valueMaps": [{"text": "ONE", "value": "1"}]}], "fontSize": "100%", "scroll": true`,
			map[string]string{}, "styles value mappings, preserveFormat, sanitize"},

		{"another old kind", "grafana-piechart-panel", `"pieType": "donut", "legendType": "Right side"`, map[string]string{}, "legendType, pieType"},
	} {
		got, said := moved(t, c.typ, c.settings)
		for path, want := range c.want {
			if !sameJSON(json.RawMessage(got[path]), json.RawMessage(want)) {
				t.Errorf("%s: %s = %s, want %s", c.name, path, got[path], want)
			}
		}
		for path, v := range got {
			if _, ok := c.want[path]; !ok {
				t.Errorf("%s: also wrote %s = %s", c.name, path, v)
			}
		}
		_, names, _ := strings.Cut(said, "Not moved: ")
		if said == "" || reasonRe.ReplaceAllString(names, "") != c.not {
			t.Errorf("%s: the report says %q, want not moved %q", c.name, said, c.not)
		}
	}
}

// everyOld is one panel of each old kind with settings the move reads.
const everyOld = `{"title": "old", "schemaVersion": 36, "panels": [
  {"id": 1, "type": "graph", "title": "g", "gridPos": {"x": 0, "y": 0, "w": 12, "h": 8}, "lines": true, "fill": 2, "yaxes": [{"format": "bytes", "show": true}, {"format": "percent"}],
   "aliasColors": {"b": "red", "a": "#ff0000"}, "seriesOverrides": [{"alias": "b", "yaxis": 2}], "legend": {"show": false}, "tooltip": {"shared": false},
   "thresholds": [{"value": 12, "op": "gt", "colorMode": "critical", "line": true}], "targets": [{"refId": "A", "expr": "up"}]},
  {"id": 2, "type": "singlestat", "title": "s", "gridPos": {"x": 12, "y": 0, "w": 12, "h": 8}, "format": "s", "thresholds": "10,20", "colors": ["#299c46", "#e58a27", "#d44a3a"], "colorValue": true,
   "mappingType": 1, "valueMaps": [{"op": "=", "text": "N/A", "value": "null"}], "targets": [{"refId": "A", "expr": "up"}]},
  {"id": 3, "type": "table-old", "title": "t", "gridPos": {"x": 0, "y": 8, "w": 12, "h": 8}, "styles": [{"pattern": "a", "type": "hidden"}], "transform": "timeseries_to_columns"}]}`

func TestMoveOld_TwoImportsWriteTheSame(t *testing.T) {
	first, a := filledDoc(t, []byte(everyOld))
	for range 5 {
		again, b := filledDoc(t, []byte(everyOld))
		wantJSON(t, "document", string(mustJSON(again.Spec.Panels)), string(mustJSON(first.Spec.Panels)))
		wantJSON(t, "report", string(mustJSON(b)), string(mustJSON(a)))
	}
}

func TestMoveOld_APanelInTheNewFormIsAsImportLeftIt(t *testing.T) {
	raw := oldFile("timeseries", `"autoMigrateFrom": "graph", "yaxes": [{"format": "bytes"}], "lines": true`)
	d, _, err := Import(raw)
	if err != nil {
		t.Fatal(err)
	}
	want := string(mustJSON(d.Spec.Panels["p1"].FieldDefaults))
	filled, rep := filledDoc(t, raw)
	p := filled.Spec.Panels["p1"]
	wantJSON(t, "field defaults", string(mustJSON(p.FieldDefaults)), want)
	if strings.Contains(string(p.Ext[filledKey]), whyMoved) || slices.ContainsFunc(rep.Adjusted, func(f Finding) bool { return f.Path == "panels.p1.type" }) {
		t.Errorf("moved: %s %+v", p.Ext[filledKey], rep.Adjusted)
	}
}

// exported are the panels of a classic export of d, by title.
func exported(t *testing.T, d *model.Dashboard) map[string]obj {
	t.Helper()
	out, _, err := Export(d)
	if err != nil {
		t.Fatal(err)
	}
	var root struct {
		Panels []obj `json:"panels"`
	}
	if err := json.Unmarshal(out, &root); err != nil {
		t.Fatal(err)
	}
	panels := map[string]obj{}
	for _, p := range root.Panels {
		panels[strOf(p["title"])] = p
	}
	return panels
}

func TestMoveOld_AnUnchangedPanelGoesOutAsItCame(t *testing.T) {
	d, _ := filledDoc(t, []byte(everyOld))
	var source struct {
		Panels []obj `json:"panels"`
	}
	_ = json.Unmarshal([]byte(everyOld), &source)
	check := func(d *model.Dashboard, titles ...string) {
		t.Helper()
		out := exported(t, d)
		for i, title := range titles {
			p := out[title]
			if p == nil {
				t.Fatalf("no panel %q in %v", title, sortedKeys(out))
			}
			for k, v := range source.Panels[i] {
				if k != "title" && k != "targets" && !sameJSON(p[k], v) {
					t.Errorf("%s: %s = %s, want %s", title, k, p[k], v)
				}
			}
			for _, key := range []string{"options", "transformations"} {
				if p[key] != nil {
					t.Errorf("%s: %s written: %s", title, key, p[key])
				}
			}
			wantJSON(t, title+" fieldConfig", string(p["fieldConfig"]), `{"defaults": {}, "overrides": []}`)
		}
	}
	check(d, "g", "s", "t")
	for _, name := range sortedKeys(d.Spec.Panels) {
		p := d.Spec.Panels[name]
		p.Title += " renamed"
		d.Spec.Panels[name] = p
	}
	check(d, "g renamed", "s renamed", "t renamed")
}

func TestMoveOld_AChangedPanelGoesOutAsTheNewKind(t *testing.T) {
	for title, c := range map[string]struct {
		kind   string
		change func(p *model.Panel)
	}{
		"g": {"timeseries", func(p *model.Panel) {
			p.Overrides = append([]model.Override{{Matcher: model.Matcher{Kind: model.MatchByName, Value: json.RawMessage(`"z"`)}, Set: obj{"unit": json.RawMessage(`"ms"`)}}}, p.Overrides...)
		}},
		"s": {"stat", func(p *model.Panel) { p.FieldDefaults.Unit = "ms" }},
		"t": {"table", func(p *model.Panel) { p.Overrides = nil }}, // the moved column style taken out
		"s ": {"stat", func(p *model.Panel) {
			p.Options = json.RawMessage(`{"colorMode": "background", "graphMode": "none", "reduceOptions": {"calcs": ["mean"]}}`)
		}},
	} {
		d, _ := filledDoc(t, []byte(everyOld))
		title = strings.TrimSpace(title)
		name := "p" + map[string]string{"g": "1", "s": "2", "t": "3"}[title]
		p := d.Spec.Panels[name]
		c.change(&p)
		d.Spec.Panels[name] = p
		out := exported(t, d)[title]
		if strOf(out["type"]) != c.kind {
			t.Errorf("%s went out as %s", title, out["type"])
		}
		for _, key := range oldKeys[map[string]string{"g": "graph", "s": "singlestat", "t": "table-old"}[title]] {
			// thresholds, decimals and the like are not panel keys of the new kind
			if out[key] != nil {
				t.Errorf("%s: the old %s went out: %s", title, key, out[key])
			}
		}
		if strings.Contains(string(mustJSON(out)), filledKey) {
			t.Errorf("%s: the mark went out", title)
		}
		// the export draws what the dashboard draws
		again, _ := filledDoc(t, mustJSON(obj{"title": mustJSON("again"), "schemaVersion": mustJSON(42), "panels": mustJSON([]obj{out})}))
		got := again.Spec.Panels["p"+string(out["id"])]
		wantJSON(t, title+" defaults", string(mustJSON(got.FieldDefaults)), string(mustJSON(p.FieldDefaults)))
		wantJSON(t, title+" overrides", string(mustJSON(got.Overrides)), string(mustJSON(p.Overrides)))
	}
}

// A panel copied where there is no source file is taken for changed.
func TestMoveOld_WithoutTheSourceFileTheNewKindGoesOut(t *testing.T) {
	d, _ := filledDoc(t, []byte(everyOld))
	d.Source = nil
	out := exported(t, d)
	if typ := strOf(out["g"]["type"]); typ != "timeseries" || out["g"]["yaxes"] != nil {
		t.Errorf("g went out as %s with %s", typ, out["g"]["yaxes"])
	}
}

// The defaults reach every series, and an override cannot set a number back to automatic: with a series on the right
// axis left decimals stay behind and a left end is written soft unless the right axis has its own, which the right
// series takes back; it answers a left unit, title and log scale too.
func TestMoveOld_TheLeftAxisDoesNotReachTheRightOne(t *testing.T) {
	const onRight = `, "lines": true, "seriesOverrides": [{"alias": "/m.*/", "yaxis": 2}]`
	for _, c := range []struct {
		name, left, right string
		defaults          string // min, max and decimals in the defaults
		override          string // the right series' settings besides its side
		not               []string
	}{
		{"neither", ``, ``, `,,`, ``, nil},
		{"right only", ``, `, "min": 1, "max": 9`, `,,`, `"max":9,"min":1`, nil},
		{"left only", `, "min": 0, "max": 120, "decimals": 2`, ``, `,,`, `"custom.axisSoftMax":null,"custom.axisSoftMin":null`, []string{"decimals"}},
		{"both", `, "min": 0, "max": 120, "decimals": 2`, `, "min": 1, "max": 9, "decimals": 1`, `0,120,2`, `"decimals":1,"max":9,"min":1`, nil},
		{"min on both", `, "min": 0, "max": 120`, `, "min": 1`, `0,,`, `"custom.axisSoftMax":null,"min":1`, nil},
		{"max on both", `, "min": 0, "max": 120`, `, "max": 9`, `,120,`, `"custom.axisSoftMin":null,"max":9`, nil},
		{"left unit and title", `, "format": "percent", "label": "made up"`, ``, `,,`, `"custom.axisLabel":"","unit":"short"`, nil},
		{"both units and titles", `, "format": "percent", "label": "made up"`, `, "format": "bytes", "label": "other"`, `,,`, `"custom.axisLabel":"other","unit":"bytes"`, nil},
		{"left log", `, "logBase": 10`, ``, `,,`, `"custom.scaleDistribution":{"type":"linear"}`, nil},
		{"both log", `, "logBase": 10`, `, "logBase": 2`, `,,`, `"custom.scaleDistribution":{"log":2,"type":"log"}`, nil},
	} {
		got, said := moved(t, "graph", `"yaxes": [{"show": true`+c.left+`}, {"show": true`+c.right+`}]`+onRight)
		if have := got["/fieldDefaults/min"] + "," + got["/fieldDefaults/max"] + "," + got["/fieldDefaults/decimals"]; have != c.defaults {
			t.Errorf("%s: defaults %q, want %q", c.name, have, c.defaults)
		}
		var o struct {
			Set map[string]json.RawMessage `json:"set"`
		}
		_ = json.Unmarshal([]byte(got["/overrides/0"]), &o)
		delete(o.Set, "custom.axisPlacement")
		if want := "{" + c.override + "}"; !sameJSON(mustJSON(o.Set), json.RawMessage(want)) {
			t.Errorf("%s: right series %s, want %s", c.name, mustJSON(o.Set), want)
		}
		for _, k := range []string{"min", "max", "decimals"} {
			if strings.Contains(said, "yaxes[0]."+k) != slices.Contains(c.not, k) {
				t.Errorf("%s: report %q", c.name, said)
			}
		}
	}
}
