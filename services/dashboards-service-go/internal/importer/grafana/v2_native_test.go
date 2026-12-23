package grafana

import (
	"encoding/json"
	"fmt"
	"reflect"
	"strings"
	"testing"

	"github.com/junginho0901/kubeast/services/dashboards-service-go/internal/model"
)

const nativeDir = "testdata/grafana-13.3.0-v2/native/"

func importNative(t *testing.T, name string) *model.Dashboard {
	t.Helper()
	d, _, err := Import(mustRead(t, nativeDir+name+".v2.json"))
	if err != nil {
		t.Fatalf("%s: %v", name, err)
	}
	return d
}

// TestV2_NativeLayout: tabs, auto grids and conditional rendering of a Grafana 13 file are on the model, beside the
// cells Grafana's own conversion gives.
func TestV2_NativeLayout(t *testing.T) {
	tabs := importNative(t, "v2-tabs")
	var tabRows []string
	for _, r := range tabs.Spec.Layout.Rows {
		if r.Tab {
			tabRows = append(tabRows, r.Title)
		}
	}
	if !reflect.DeepEqual(tabRows, []string{"Overview", "Detail"}) {
		t.Errorf("tab rows %v, want Overview and Detail", tabRows)
	}

	short := importNative(t, "v2-autogrid-4-short")
	if a := short.Spec.Layout.Auto; a == nil || a.MaxColumns != 4 || a.RowHeightMode != "short" {
		t.Errorf("top-level auto grid %+v, want 4 columns and short rows", a)
	}
	custom := importNative(t, "v2-autogrid-5-custom")
	if a := custom.Spec.Layout.Auto; a == nil || a.MaxColumns != 5 || a.RowHeightMode != "custom" || a.RowHeight != 200 {
		t.Errorf("custom auto grid %+v, want 5 columns, rows of 200 px", a)
	}

	f := importNative(t, "v2-features")
	rule := f.Spec.Layout.Rows[0].Show
	if rule == nil || rule.Visibility != "show" || rule.Match != "and" || len(rule.Conditions) != 1 ||
		rule.Conditions[0] != (model.ShowCondition{Kind: "variable", Variable: "env", Operator: "equals", Value: "prod"}) {
		t.Errorf("row show rule %+v", rule)
	}
	if a := f.Spec.Layout.Rows[1].Auto; a == nil || a.MaxColumns != 2 || !a.FillScreen || a.ColumnWidthMode != "standard" {
		t.Errorf("row auto grid %+v", a)
	}
	shown := 0
	for _, p := range f.Spec.Panels {
		if p.Show != nil {
			shown++
		}
	}
	if shown != 1 {
		t.Errorf("%d panels carry a show rule, want the one item's", shown)
	}
	if probs := model.Validate(f); len(probs) != 0 {
		t.Errorf("the imported features dashboard is invalid: %v", probs)
	}
}

func TestV2_ShowRuleKinds(t *testing.T) {
	raw := json.RawMessage(`{"kind":"ConditionalRenderingGroup","spec":{"visibility":"hide","condition":"or","items":[
		{"kind":"ConditionalRenderingVariable","spec":{"variable":"env","operator":"matches","value":"prod-.*"}},
		{"kind":"ConditionalRenderingTimeRangeSize","spec":{"value":"6h"}},
		{"kind":"ConditionalRenderingData","spec":{"value":true}}]}}`)
	r, why := showRule(raw)
	if r == nil {
		t.Fatalf("not read: %s", why)
	}
	if r.Visibility != "hide" || r.Match != "or" || len(r.Conditions) != 3 || r.Conditions[1].Value != "6h" || r.Conditions[2].HasData == nil || !*r.Conditions[2].HasData {
		t.Errorf("rule %+v", r)
	}
	for name, bad := range map[string]string{
		"unknown kind": `{"kind":"ConditionalRenderingGroup","spec":{"items":[{"kind":"ConditionalRenderingMagic","spec":{}}]}}`,
		"no items":     `{"kind":"ConditionalRenderingGroup","spec":{"items":[]}}`,
		"bad regexp":   `{"kind":"ConditionalRenderingGroup","spec":{"items":[{"kind":"ConditionalRenderingVariable","spec":{"variable":"a","operator":"matches","value":"("}}]}}`,
		"bad size":     `{"kind":"ConditionalRenderingGroup","spec":{"items":[{"kind":"ConditionalRenderingTimeRangeSize","spec":{"value":"soon"}}]}}`,
		"not a group":  `{"kind":"Other"}`,
	} {
		if r, _ := showRule(json.RawMessage(bad)); r != nil {
			t.Errorf("%s: read as %+v", name, r)
		}
	}
}

// TestV2_NativeLayoutExportsAsV2: a dashboard made in Kubeast with tabs, auto grids and show rules (no v2 file behind
// it) writes them as TabsLayout, AutoGridLayout and conditionalRendering, and a Grafana 13 import reads the same back.
func TestV2_NativeLayoutExportsAsV2(t *testing.T) {
	// v2-rows-mixed is left out: its header-less rows are placed by Grafana's own conversion rules, which a Kubeast-made
	// dashboard's export does not repeat (the classic round trip of it is TestExport_RoundTrip's)
	for _, name := range []string{"v2-tabs", "v2-tabs-nested", "v2-autogrid-4-short", "v2-autogrid-5-custom", "v2-autogrid-repeat", "v2-features"} {
		d := importNative(t, name)
		d.Source = nil // made in Kubeast: the export converts the model, not the file
		out, _, err := ExportV2(d)
		if err != nil {
			t.Fatalf("%s: %v", name, err)
		}
		again, _, err := Import(out)
		if err != nil {
			t.Fatalf("%s: the export does not import: %v", name, err)
		}
		if a, b := string(nativeLayout(d)), string(nativeLayout(again)); a != b {
			t.Errorf("%s: native layout changed through the v2 export\n was %s\n now %s", name, a, b)
		}
		la, lb := strip(roundTrip(flat(d).Spec.Layout)), strip(roundTrip(flat(again).Spec.Layout))
		if !reflect.DeepEqual(la, lb) {
			t.Errorf("%s: cells changed through the v2 export at %v", name, diffPaths("", la, lb, 6))
		}
		text := string(out)
		for _, want := range map[string][]string{
			"v2-tabs":             {`"TabsLayout"`},
			"v2-tabs-nested":      {`"TabsLayout"`, `"RowsLayout"`},
			"v2-autogrid-4-short": {`"AutoGridLayout"`, `"maxColumnCount": 4`},
			"v2-features":         {`"ConditionalRenderingGroup"`, `"AutoGridLayout"`},
		}[name] {
			if !strings.Contains(text, want) {
				t.Errorf("%s: the v2 export lacks %s", name, want)
			}
		}
	}
}

// The classic export carries the same keys, so an export imports as the dashboard it was.
func TestNativeLayoutSurvivesTheClassicExport(t *testing.T) {
	d := importNative(t, "v2-features")
	out, _, err := Export(d)
	if err != nil {
		t.Fatal(err)
	}
	for _, key := range []string{carryAuto, carryShow} {
		if !strings.Contains(string(out), key) {
			t.Errorf("the classic export lacks %s", key)
		}
	}
	again, _, err := Import(out)
	if err != nil {
		t.Fatal(err)
	}
	if a, b := string(nativeLayout(d)), string(nativeLayout(again)); a != b {
		t.Errorf("native layout changed through the classic export\n was %s\n now %s", a, b)
	}
}

// A dashboard without any of it exports and imports with none of the new keys (old documents open as before).
func TestOldDashboardsGainNoNativeKeys(t *testing.T) {
	d, _, err := Import(mustRead(t, "testdata/grafana-13.3.0-v2/native/v2-rows-mixed.v1.json"))
	if err != nil {
		t.Fatal(err)
	}
	out, _, _ := Export(d)
	if strings.Contains(string(out), "kubeast:") {
		t.Errorf("a classic dashboard gained kubeast keys:\n%s", out)
	}
	if string(nativeLayout(d)) != string(nativeLayout(flat(d))) {
		t.Error("a classic import carries tabs, auto grids or show rules")
	}
}

// found collects the values at every key of that name in decoded JSON.
func found(v any, key string) []any {
	var out []any
	switch x := v.(type) {
	case map[string]any:
		for k, e := range x {
			if k == key {
				out = append(out, e)
			}
			out = append(out, found(e, key)...)
		}
	case []any:
		for _, e := range x {
			out = append(out, found(e, key)...)
		}
	}
	return out
}

func exportedSpec(t *testing.T, d *model.Dashboard) (map[string]any, *ExportReport) {
	t.Helper()
	out, rep, err := ExportV2(d)
	if err != nil {
		t.Fatal(err)
	}
	var root map[string]any
	if err := json.Unmarshal(out, &root); err != nil {
		t.Fatal(err)
	}
	return root, rep
}

func unwrittenFinding(rep *ExportReport) bool {
	for _, f := range rep.Adjusted {
		if f.Path == "spec.layout" {
			return true
		}
	}
	return false
}

// An auto grid, a show rule and a tab's title edited after a v2 import are written into the v2 file it came from.
func TestPatchedV2WritesNativeEdits(t *testing.T) {
	d := importNative(t, "v2-features")
	d.Spec.Layout.Rows[1].Auto.MaxColumns = 3
	d.Spec.Layout.Rows[0].Show.Conditions[0].Value = "staging"
	root, rep := exportedSpec(t, d)
	if unwrittenFinding(rep) {
		t.Errorf("a finding says the edits were not written: %+v", rep.Adjusted)
	}
	if !strings.Contains(fmt.Sprint(found(root, "maxColumnCount")), "3") {
		t.Errorf("the file's auto grid is not 3 columns: %v", found(root, "maxColumnCount"))
	}
	var values []string
	for _, v := range found(root, "conditionalRendering") {
		for _, c := range found(v, "value") {
			values = append(values, fmt.Sprint(c))
		}
	}
	if !strings.Contains(strings.Join(values, ","), "staging") {
		t.Errorf("the row's show rule value is not written: %v", values)
	}

	tabs := importNative(t, "v2-tabs")
	for i := range tabs.Spec.Layout.Rows {
		if tabs.Spec.Layout.Rows[i].Tab && tabs.Spec.Layout.Rows[i].Title == "Overview" {
			tabs.Spec.Layout.Rows[i].Title = "Home"
		}
	}
	troot, trep := exportedSpec(t, tabs)
	if !strings.Contains(fmt.Sprint(found(troot, "title")), "Home") {
		t.Errorf("the tab's title is not written: %v", found(troot, "title"))
	}
	if unwrittenFinding(trep) {
		t.Errorf("a finding says the tab title was not written: %+v", trep.Adjusted)
	}
}

// A tab turned into a row cannot be written into a file of tabs: said, not guessed. Section variables have no place in a v2 file.
func TestPatchedV2ReportsWhatItCannotWrite(t *testing.T) {
	d := importNative(t, "v2-tabs")
	for i := range d.Spec.Layout.Rows {
		d.Spec.Layout.Rows[i].Tab = false
	}
	_, rep := exportedSpec(t, d)
	if !unwrittenFinding(rep) {
		t.Errorf("no finding about the tabs turned into rows: %+v", rep.Adjusted)
	}
	v := importNative(t, "v2-tabs")
	v.Spec.Layout.Rows[0].Variables = []model.Variable{{Name: "zone", Kind: "custom", Options: []model.VariableOption{{Text: "a", Value: "a"}}}}
	_, vrep := exportedSpec(t, v)
	said := false
	for _, f := range vrep.Adjusted {
		said = said || strings.Contains(f.Reason, "section variables")
	}
	if !said {
		t.Errorf("no finding about the section variables: %+v", vrep.Adjusted)
	}
}

// A section's own variables survive the classic export, are checked against the dashboard's names, and are limited.
func TestSectionVariables(t *testing.T) {
	d := importNative(t, "v2-features")
	d.Source = nil
	d.Spec.Layout.Rows[0].Variables = []model.Variable{{Name: "zone", Kind: "custom", Options: []model.VariableOption{{Text: "a", Value: "a"}}}}
	if probs := model.Validate(d); len(probs) != 0 {
		t.Fatalf("a section variable is refused: %v", probs)
	}
	classic, _, err := Export(d)
	if err != nil {
		t.Fatal(err)
	}
	again, _, err := Import(classic)
	if err != nil {
		t.Fatal(err)
	}
	if got := again.Spec.Layout.Rows[0].Variables; len(got) != 1 || got[0].Name != "zone" {
		t.Errorf("section variables after the classic round trip: %+v", got)
	}
	d.Spec.Layout.Rows[1].Variables = []model.Variable{{Name: "zone", Kind: "custom", Options: []model.VariableOption{{Text: "b", Value: "b"}}}}
	if probs := model.Validate(d); len(probs) == 0 {
		t.Error("two sections named one variable were accepted")
	}
	d.Spec.Layout.Rows[1].Variables = nil
	for i := 0; i <= model.MaxSectionVariables; i++ {
		d.Spec.Layout.Rows[0].Variables = append(d.Spec.Layout.Rows[0].Variables, model.Variable{Name: fmt.Sprintf("v%d", i), Kind: "textbox"})
	}
	if probs := model.Validate(d); len(probs) == 0 {
		t.Error("a section with too many variables was accepted")
	}
}

// Tabs inside a row (rows A, B{t1, t2}, C) join the one bar of tabs and the row after them falls into the last tab: the import says so.
func TestTabsInsideARowAreReported(t *testing.T) {
	grid := `{"kind": "GridLayout", "spec": {"items": []}}`
	raw := []byte(`{"apiVersion": "dashboard.grafana.app/v2", "kind": "Dashboard", "metadata": {"name": "rowtabs"}, "spec": {
		"title": "T", "cursorSync": "Off", "preload": false, "tags": [], "links": [], "annotations": [], "variables": [],
		"timeSettings": {"from": "now-6h", "to": "now", "autoRefresh": "", "autoRefreshIntervals": [], "hideTimepicker": false, "fiscalYearStartMonth": 0},
		"elements": {"panel-1": {"kind": "Panel", "spec": {"id": 1, "title": "P", "links": [],
			"data": {"kind": "QueryGroup", "spec": {"queries": [], "transformations": [], "queryOptions": {}}},
			"vizConfig": {"kind": "VizConfig", "group": "stat", "version": "13.3.0", "spec": {"options": {}, "fieldConfig": {"defaults": {}, "overrides": []}}}}}},
		"layout": {"kind": "RowsLayout", "spec": {"rows": [
			{"kind": "RowsLayoutRow", "spec": {"title": "A", "layout": ` + grid + `}},
			{"kind": "RowsLayoutRow", "spec": {"title": "B", "layout": {"kind": "TabsLayout", "spec": {"tabs": [
				{"kind": "TabsLayoutTab", "spec": {"title": "t1", "layout": ` + grid + `}},
				{"kind": "TabsLayoutTab", "spec": {"title": "t2", "layout": ` + grid + `}}]}}}},
			{"kind": "RowsLayoutRow", "spec": {"title": "C", "layout": {"kind": "GridLayout", "spec": {"items": [
				{"kind": "GridLayoutItem", "spec": {"x": 0, "y": 0, "width": 12, "height": 4, "element": {"kind": "ElementReference", "name": "panel-1"}}}]}}}}
		]}}
	}}`)
	_, rep, err := Import(raw)
	if err != nil {
		t.Fatal(err)
	}
	for _, f := range rep.Unsupported {
		if strings.Contains(f.Reason, "tabs inside a row") && strings.Contains(f.Reason, "last tab") {
			return
		}
	}
	t.Errorf("no finding for tabs inside a row: %v", rep.Unsupported)
}

// A tab inside a tab is not kept nested (the model holds one bar of tabs): the import says so.
func TestNestedTabsAreReportedNotSilentlyFlattened(t *testing.T) {
	_, rep, err := Import(mustRead(t, nativeDir+"v2-tabs-nested.v2.json"))
	if err != nil {
		t.Fatal(err)
	}
	for _, f := range rep.Unsupported {
		if strings.Contains(f.Reason, "tab inside a tab") {
			return
		}
	}
	t.Errorf("no finding for a tab inside a tab: %v", rep.Unsupported)
}
