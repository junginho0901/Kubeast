package grafana

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/junginho0901/kubeast/services/dashboards-service-go/internal/model"
)

// The pairs seen on Grafana 13.2.4's screens (synthetic dashboard, old panels saved again): every value it wrote that
// the move writes too is the one Grafana wrote.
func TestMoveOld_TheValuesGrafanaWrote(t *testing.T) {
	raw, err := os.ReadFile("testdata/old-panels/grafana-13.2.4-pairs.json")
	if err != nil {
		t.Fatal(err)
	}
	var want map[string]map[string]json.RawMessage
	read, _ := os.ReadFile("testdata/old-panels/grafana-13.2.4-pairs.want.json")
	if err := json.Unmarshal(read, &want); err != nil || len(want) == 0 {
		t.Fatal("no pairs", err)
	}
	d, rep := filledDoc(t, raw)
	said := map[string]string{}
	for _, f := range rep.Adjusted {
		if name, ok := strings.CutSuffix(strings.TrimPrefix(f.Path, "panels."), ".type"); ok {
			said[name] = f.Reason
		}
	}
	// moved another way or named on purpose
	not := map[string]bool{"graph | fillGradient": true, "graph | legend sort": true, "graph | legend hide": true,
		"graph | xaxis series": true, "graph | xaxis histogram": true, "singlestat | sparkline look": true}
	seen := 0
	for name, p := range d.Spec.Panels {
		if (p.Title == "graph | base" || p.Title == "singlestat | base") && strings.Contains(said[name], "Not moved") {
			t.Errorf("%s names a setting of a panel left as made: %s", p.Title, said[name])
		}
		if not[p.Title] || want[p.Title] == nil {
			continue
		}
		seen++
		doc := mustJSON(p)
		for path, value := range want[p.Title] {
			if have, ok := valueAt(doc, pointer(path)); !ok || !sameJSON(have, value) {
				t.Errorf("%s: %s = %s, Grafana wrote %s", p.Title, path, have, value)
			}
		}
	}
	if seen < 30 {
		t.Errorf("only %d panels compared", seen)
	}
}

// newProblems are what a save would refuse of the dashboard a new import makes and would not of the one Import reads.
func newProblems(t *testing.T, raw []byte) []model.Problem {
	t.Helper()
	read, _, err := Import(raw)
	if err != nil {
		t.Fatal(err)
	}
	before := model.Validate(read)
	d, _ := filledDoc(t, raw)
	return slices.DeleteFunc(model.Validate(d), func(p model.Problem) bool { return slices.Contains(before, p) })
}

func TestMoveOld_NoValueTurnsTheFileAway(t *testing.T) {
	for _, c := range []struct{ name, typ, settings, not string }{
		{"stat steps go down", "singlestat", `"thresholds": "20,10", "colors": ["#299c46", "#e58a27", "#d44a3a"]`, "thresholds"},
		{"column steps go down", "table-old", `"styles": [{"pattern": "a", "type": "number", "thresholds": ["20", "10"], "colors": ["#299c46", "#e58a27", "#d44a3a"], "colorMode": "cell"}]`, "styles thresholds"},
		{"mailto link", "table-old", `"styles": [{"pattern": "a", "link": true, "linkUrl": "mailto:${__cell}"}]`, "styles link"},
		{"ssh link", "table-old", `"styles": [{"pattern": "a", "link": true, "linkUrl": "ssh://${__cell}"}]`, "styles link"},
		{"script link", "table-old", `"styles": [{"pattern": "a", "link": true, "linkUrl": " java\tscript:alert(1)"}]`, "styles link"},
		{"graph steps unsorted", "graph", `"thresholds": [{"value": 20, "op": "gt", "colorMode": "critical", "line": true}, {"value": 10, "op": "gt", "colorMode": "critical", "line": true}]`, ""},
	} {
		if problems := newProblems(t, oldFile(c.typ, c.settings)); len(problems) != 0 {
			t.Errorf("%s: %v", c.name, problems)
		}
		if _, said := moved(t, c.typ, c.settings); c.not != "" && !strings.Contains(said, c.not+" (") {
			t.Errorf("%s: %q", c.name, said)
		}
	}
}

func TestMoveOld_AStatColumnIsNotASeriesFilter(t *testing.T) {
	got, said := moved(t, "singlestat", `"tableColumn": "Value", "format": "percent"`)
	if got["/options/reduceOptions/fields"] != "" || !strings.Contains(said, "tableColumn") {
		t.Errorf("fields %s, %q", got["/options/reduceOptions/fields"], said)
	}
}

func TestMoveOld_TheRightAxisKeepsItsLineAndRange(t *testing.T) {
	right := `"yaxes": [{"show": true, "min": 0, "max": 100}, {"show": false}], "seriesOverrides": [{"alias": "a", "yaxis": 2}]`
	got, _ := moved(t, "graph", right+`, "lines": true, "thresholds": [{"value": 80, "op": "gt", "colorMode": "critical", "line": true}]`)
	set, _ := asObj(valueOf(got["/overrides/0"], "set"))
	for key, want := range map[string]string{"custom.axisPlacement": `"hidden"`, "custom.thresholdsStyle": `{"mode":"off"}`, "custom.axisSoftMin": `null`, "custom.axisSoftMax": `null`} {
		if !sameJSON(set[key], json.RawMessage(want)) {
			t.Errorf("%s = %s, want %s", key, set[key], want)
		}
	}
	if got[custom+"axisSoftMin"] != "0" || got[custom+"axisSoftMax"] != "100" || got["/fieldDefaults/min"] != "" {
		t.Errorf("left ends: %v", got)
	}
}

func valueOf(raw, key string) json.RawMessage {
	v, _ := valueAt(json.RawMessage(raw), []string{key})
	return v
}

func TestMoveOld_ALineOverBarsIsNotFilled(t *testing.T) {
	for settings, want := range map[string]string{
		`"bars": true, "seriesOverrides": [{"alias": "a", "bars": false, "lines": true}]`:                       `{"custom.drawStyle":"line","custom.fillOpacity":10}`,
		`"bars": true, "fill": 3, "seriesOverrides": [{"alias": "a", "bars": false, "lines": true}]`:            `{"custom.drawStyle":"line","custom.fillOpacity":30}`,
		`"bars": true, "fill": 3, "seriesOverrides": [{"alias": "a", "bars": false, "lines": true, "fill": 0}]`: `{"custom.drawStyle":"line","custom.fillOpacity":0}`,
		`"lines": true, "seriesOverrides": [{"alias": "a", "bars": true, "lines": false}]`:                      `{"custom.drawStyle":"bars","custom.fillOpacity":100}`,
	} {
		got, said := moved(t, "graph", settings)
		if !sameJSON(valueOf(got["/overrides/0"], "set"), json.RawMessage(want)) || strings.Contains(said, "Not moved") {
			t.Errorf("%s: %s %q", settings, got["/overrides/0"], said)
		}
	}
}

func TestMoveOld_ANameWithSlashesIsAName(t *testing.T) {
	got, _ := moved(t, "graph", `"aliasColors": {"/api/users": "#ff0000", "/x/": "#ff0000"}, "seriesOverrides": [{"alias": "/api/mem", "linewidth": 2}, {"alias": "/b.*/i", "linewidth": 3}]`)
	for i, want := range []string{`{"kind":"byName","value":"/api/users"}`, `{"kind":"byName","value":"/x/"}`, `{"kind":"byName","value":"/api/mem"}`, `{"kind":"byRegexp","value":"/b.*/i"}`} {
		if have := valueOf(got[fmt.Sprintf("/overrides/%d", i)], "matcher"); !sameJSON(have, json.RawMessage(want)) {
			t.Errorf("override %d: %s, want %s", i, have, want)
		}
	}
}

func TestMoveOld_NewThresholdsLeaveTheOldOnes(t *testing.T) {
	got, said := moved(t, "graph", `"lines": true, "thresholds": [{"value": 12, "op": "gt", "colorMode": "critical", "line": true, "fill": true}], "fieldConfig": {"defaults": {"thresholds": {"mode": "absolute", "steps": [{"color": "green"}, {"color": "red", "value": 80}]}}}`)
	if got[custom+"thresholdsStyle"] != "" || !strings.Contains(said, "thresholds (the panel has new thresholds already)") {
		t.Errorf("%v %q", got, said)
	}
}

func TestMoveOld_ExpressionsGoBeforeNames(t *testing.T) {
	got, said := moved(t, "table-old", `"styles": [{"pattern": "Value #A", "type": "number", "unit": "bytes"}, {"pattern": "/Value.*/", "type": "number", "unit": "percent"}, {"pattern": "/.*/", "type": "number", "unit": "short"}]`)
	for i, want := range []string{"/.*/", "/Value.*/", "Value #A"} {
		if have := valueOf(string(valueOf(got[fmt.Sprintf("/overrides/%d", i)], "matcher")), "value"); strOf(have) != want {
			t.Errorf("override %d is of %s, want %s", i, have, want)
		}
	}
	if strings.Contains(said, "overlap") {
		t.Errorf("one expression beside every column: %q", said)
	}
	if _, said := moved(t, "table-old", `"styles": [{"pattern": "/a.*/", "type": "number", "unit": "bytes"}, {"pattern": "/.*b/", "type": "number", "unit": "percent"}]`); !strings.Contains(said, "styles that may overlap") {
		t.Errorf("two expressions: %q", said)
	}
}

// A setting the move does not write is named, whatever its shape; the old panels' own defaults are not.
func TestMoveOld_EverySettingLeftBehindIsNamed(t *testing.T) {
	for _, c := range []struct{ typ, settings, name string }{
		{"graph", `"decimals": 2`, "decimals"},
		{"graph", `"hiddenSeries": true`, "hiddenSeries"},
		{"graph", `"tooltip": {"value_type": "cumulative"}`, "tooltip.value_type"},
		{"graph", `"yaxes": [{"show": true, "min": "auto"}]`, "yaxes[0].min"},
		{"graph", `"yaxes": [{"show": true, "max": "$max"}]`, "yaxes[0].max"},
		{"graph", `"yaxes": [{"show": true, "decimals": 1.5}]`, "yaxes[0].decimals"},
		{"graph", `"yaxes": [{"show": true, "logBase": "x"}]`, "yaxes[0].logBase"},
		{"graph", `"yaxis": {"align": true}`, "yaxis.align"},
		{"graph", `"grid": {"leftMax": 5}`, "grid.leftMax"},
		{"graph", `"thresholds": [{"value": 1, "op": "gt", "colorMode": "critical"}]`, "thresholds"},
		{"graph", `"yaxes": {"format": "s"}`, "yaxes"},
		{"graph", `"seriesOverrides": {"alias": "a"}`, "seriesOverrides"},
		{"graph", `"linewidth": "thick"`, "linewidth"},
		{"graph", `"nullPointMode": "other"`, "nullPointMode other"},
		{"graph", `"seriesOverrides": [{"alias": "a", "fill": "full"}]`, "seriesOverrides.fill"},
		{"singlestat", `"sparkline": {"show": true, "fillColor": "#000000"}`, "sparkline.fillColor"},
		{"singlestat", `"sparkline": {"show": true, "ymin": 1}`, "sparkline.ymin"},
		{"singlestat", `"colorPrefix": true`, "colorPrefix"},
		{"singlestat", `"decimals": 1.5`, "decimals"},
		{"singlestat", `"thresholds": [1, 2]`, "thresholds"},
		{"singlestat", `"valueMaps": [{"op": "=", "text": "x", "value": ""}]`, "valueMaps without a value"},
		{"table-old", `"styles": [{"pattern": "a", "align": "right"}]`, "styles align"},
		{"table-old", `"styles": [{"pattern": "a", "type": "number", "decimals": 1.5}]`, "styles decimals"},
		{"table-old", `"styles": [{"pattern": "a", "type": "other"}]`, "styles type other"},
		{"table-old", `"styles": [{"pattern": "a", "link": true}]`, "styles link without an address"},
		{"table-old", `"showHeader": false`, "showHeader"},
		{"table-old", `"styles": {"pattern": "a"}`, "styles"},
	} {
		_, said := moved(t, c.typ, c.settings)
		_, names, _ := strings.Cut(said, "Not moved: ")
		if !slices.Contains(strings.Split(reasonRe.ReplaceAllString(names, ""), ", "), c.name) {
			t.Errorf("%s %s: %q does not name %s", c.typ, c.settings, said, c.name)
		}
	}
}

func TestMoveOld_AHiddenRightAxisIsHidden(t *testing.T) {
	got, _ := moved(t, "graph", `"yaxes": [{"show": true}, {"show": false}], "seriesOverrides": [{"alias": "a", "yaxis": 2}]`)
	if set, _ := asObj(valueOf(got["/overrides/0"], "set")); strOf(set["custom.axisPlacement"]) != "hidden" {
		t.Errorf("%s", got["/overrides/0"])
	}
}

func manyStyles(n int) string {
	var b strings.Builder
	for i := range n {
		if i > 0 {
			b.WriteByte(',')
		}
		fmt.Fprintf(&b, `{"pattern": "c%d", "type": "number", "unit": "bytes"}`, i)
	}
	return `"styles": [` + b.String() + `]`
}

func manyColours(n int) string {
	var b strings.Builder
	for i := range n {
		if i > 0 {
			b.WriteByte(',')
		}
		fmt.Fprintf(&b, `"s%d": "#ff0000"`, i)
	}
	return `"aliasColors": {` + b.String() + `}`
}

// Four times the entries take about four times as long, not sixteen: the ratio holds on a slow machine too.
func TestMoveOld_TimeGrowsWithTheEntries(t *testing.T) {
	for name, c := range map[string]struct {
		typ  string
		list func(int) string
	}{"column styles": {"table-old", manyStyles}, "alias colours": {"graph", manyColours}} {
		took := func(n int) (in, out time.Duration) {
			raw := oldFile(c.typ, c.list(n))
			in, out = time.Hour, time.Hour
			for range 3 {
				start := time.Now()
				d, _ := filledDoc(t, raw)
				in = min(in, time.Since(start))
				start = time.Now()
				if _, _, err := Export(d); err != nil {
					t.Fatal(err)
				}
				out = min(out, time.Since(start))
			}
			return in, out
		}
		smallIn, smallOut := took(1000)
		in, out := took(4000)
		t.Logf("%s: 1000 entries %v in %v out, 4000 entries %v in %v out", name, smallIn, smallOut, in, out)
		if in > 9*smallIn || out > 9*smallOut {
			t.Errorf("%s: import %v to %v, export %v to %v for four times the entries", name, smallIn, in, smallOut, out)
		}
	}
}

func TestMoveOld_PastTheMostEntriesTheListStays(t *testing.T) {
	got, said := moved(t, "table-old", manyStyles(oldEntriesMax+1))
	if len(got) != 0 || !strings.Contains(said, "styles (more than 5000 entries in one import)") {
		t.Errorf("%d written, %.200q", len(got), said)
	}
}

func TestMoveOld_StopsWithItsRequest(t *testing.T) {
	d, rep, err := Import(oldFile("table-old", manyStyles(3)))
	if err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	if err := FillContext(ctx, d, rep, true); !errors.Is(err, context.Canceled) {
		t.Errorf("err = %v", err)
	}
}

// The entries are counted over the whole import: the second table of 3000 is past the most.
func TestMoveOld_TheEntriesAreCountedOverTheImport(t *testing.T) {
	table := func(id int) string {
		return fmt.Sprintf(`{"id": %d, "type": "table-old", "title": "p", "gridPos": {"x": 0, "y": %d, "w": 12, "h": 8}, %s}`, id, id*8, manyStyles(3000))
	}
	d, rep := filledDoc(t, []byte(`{"title": "old", "schemaVersion": 36, "panels": [`+table(1)+`,`+table(2)+`]}`))
	said, _ := json.Marshal(rep.Adjusted)
	if n := len(d.Spec.Panels["p1"].Overrides); n != 3000 {
		t.Errorf("first table: %d overrides", n)
	}
	if n := len(d.Spec.Panels["p2"].Overrides); n != 0 || !strings.Contains(string(said), "styles (more than 5000 entries in one import)") {
		t.Errorf("second table: %d overrides, %.300s", n, said)
	}
}

// graphOfRightSeries is a graph whose right axis every one of n series takes over.
func graphOfRightSeries(id, n int, axis string) string {
	series := make([]string, n)
	for i := range series {
		series[i] = fmt.Sprintf(`{"alias": "s%d", "yaxis": 2}`, i)
	}
	return fmt.Sprintf(`{"id": %d, "type": "graph", "title": "p", "gridPos": {"x": 0, "y": %d, "w": 12, "h": 8}, "yaxes": [{"show": true}, {"show": true, %s}], "seriesOverrides": [%s]}`,
		id, id*8, axis, strings.Join(series, ","))
}

func TestMoveOld_TheBytesAreCountedOverTheImport(t *testing.T) {
	axis := `"label": "` + strings.Repeat("a", 30000) + `"`
	panels := []string{graphOfRightSeries(1, 20, axis), graphOfRightSeries(2, 20, axis), graphOfRightSeries(3, 20, axis)}
	d, rep := filledDoc(t, []byte(`{"title": "old", "schemaVersion": 36, "panels": [`+strings.Join(panels, ",")+`]}`))
	if n := len(d.Spec.Panels["p1"].Overrides); n != 20 {
		t.Errorf("first graph: %d overrides", n)
	}
	for _, name := range []string{"p2", "p3"} {
		if n := len(d.Spec.Panels[name].Overrides); n != 0 {
			t.Errorf("%s: %d overrides", name, n)
		}
	}
	said, _ := json.Marshal(rep)
	if n := strings.Count(string(said), "too large to store"); n != 2 {
		t.Errorf("%d panels said to be too large: %.300s", n, said)
	}
}

func TestMoveOld_AnUnknownUnitIsNotReportedPastTheBytes(t *testing.T) {
	unit := `"format": "` + strings.Repeat("u", 100000) + `"`
	_, rep := filledDoc(t, []byte(`{"title": "old", "schemaVersion": 36, "panels": [`+graphOfRightSeries(1, 200, unit)+`]}`))
	said, _ := json.Marshal(rep)
	if n := strings.Count(string(said), "is not one the console knows"); n != 0 || len(said) > 1<<20 {
		t.Errorf("report of %d bytes, the unit said %d times", len(said), n)
	}
}

// A library panel writes its definition again in every place it is put, so the defaults are counted as the overrides are.
func TestMoveOld_TheDefaultsAreCountedOverTheImport(t *testing.T) {
	text := `"nullText": "` + strings.Repeat("a", 30000) + `"`
	panels := make([]string, 60)
	for i := range panels {
		panels[i] = fmt.Sprintf(`{"id": %d, "type": "singlestat", "title": "p", "gridPos": {"x": 0, "y": %d, "w": 12, "h": 8}, %s}`, i+1, i*8, text)
	}
	d, rep := filledDoc(t, []byte(`{"title": "old", "schemaVersion": 36, "panels": [`+strings.Join(panels, ",")+`]}`))
	moved := 0
	for _, p := range d.Spec.Panels {
		if p.FieldDefaults.NoValue != "" {
			moved++
		}
	}
	said, _ := json.Marshal(rep)
	if moved == 0 || moved > 35 || strings.Count(string(said), "too large to store") != 60-moved {
		t.Errorf("%d moved, %.300s", moved, said)
	}
}

func TestMoveOld_NamesWithoutADrawingAreNotReported(t *testing.T) {
	_, said := moved(t, "graph", `"editable": true, "error": false, "isNew": true, "height": "250px", "span": 6, "minSpan": 4, "scopedVars": {"a": 1}, "repeatIteration": 1, "repeatPanelId": 2, "repeatedByRow": true, "seriesOverrides": [{"alias": "a", "$$hashKey": "object:1", "color": "#ff0000"}]`)
	if strings.Contains(said, "Not moved") {
		t.Errorf("%q", said)
	}
}
