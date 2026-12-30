package grafana

// The old graph, singlestat and table-old panels: what a new import writes of their settings in the form the new panel
// reads, and how an export takes it out again. Only pairs seen on Grafana's own screens are moved (13.2.4, the old
// panels saved again); a setting without such a pair is named in the import report.

import (
	"context"
	"encoding/json"
	"fmt"
	"maps"
	"math"
	"regexp"
	"slices"
	"strconv"
	"strings"

	"github.com/junginho0901/kubeast/services/dashboards-service-go/internal/model"
)

const whyMoved = "moved" // a setting of an old panel kind written the new way

// oldKindNote ends the reason Import gives for a panel of an old kind; Fill writes its own line in its place.
const oldKindNote = "as Grafana migrates it; its old settings are kept"

// oldKeys are the settings of an old kind the move reads: an export of a changed panel leaves them out.
var oldKeys = map[string][]string{
	"graph": {"yaxes", "lines", "bars", "points", "linewidth", "fill", "pointradius", "dashes", "dashLength", "spaceLength",
		"steppedLine", "stack", "percentage", "nullPointMode", "seriesOverrides", "aliasColors", "thresholds", "legend", "tooltip"},
	"singlestat": {"format", "decimals", "valueName", "thresholds", "colors", "colorBackground", "colorValue", "sparkline",
		"gauge", "valueMaps", "rangeMaps", "mappingType", "tableColumn", "nullText"},
	"table-old": {"styles", "transform"},
}

// oldEntriesMax is the most list entries (column styles, series overrides, colours, mappings, thresholds) one import
// writes the new way; the lists of a panel past it stay as they were.
const oldEntriesMax = 5000

// entryKeys are the old settings that hold a list of entries.
var entryKeys = []string{"styles", "seriesOverrides", "aliasColors", "valueMaps", "rangeMaps", "thresholds"}

// moveBudget is what is left of one import for all its old panels: list entries, and bytes of the overrides written. An
// override repeats settings of its panel, so a small file can ask for many times its own size.
type moveBudget struct{ entries, bytes int }

// mover writes one old panel's settings into the panel's JSON, each as a line of the mark.
type mover struct {
	raw   json.RawMessage
	old   map[string]json.RawMessage // the panel's ext, where Import kept the old settings
	lines []filledLine
	not   []string // the settings not moved, as the report names them
	rep   *Report
	at    string
	ctx   context.Context

	named map[string]bool              // the names in not
	added map[string][]json.RawMessage // entries to append to "overrides" and "transforms"
	file  map[string]map[string]bool   // the properties the file's own overrides set, by matcher

	budget   *moveBudget
	tooLarge bool // the overrides are past the budget: the panel stays as it was
}

func (m *mover) skip(names ...string) {
	for _, n := range names {
		m.skipWhy(n, "")
	}
}

// skipWhy names a setting not moved, with why in brackets.
func (m *mover) skipWhy(name, why string) {
	if m.named[name] {
		return
	}
	m.named[name] = true
	if why != "" {
		name += " (" + why + ")"
	}
	m.not = append(m.not, name)
}

// sweep names the keys of o that hold something and are not in handled (moved, or judged where they are read).
func (m *mover) sweep(prefix string, o obj, handled map[string]bool) {
	for _, k := range sortedKeys(o) {
		if k == "$$hashKey" || handled[k] || commonKeys[k] || strings.HasPrefix(k, "fieldConfig.") || !present(o[k]) {
			continue
		}
		m.skipWhy(prefix+k, "no setting for it here")
	}
}

// unreadable names a setting that holds something the move cannot read as a number.
func (m *mover) unreadable(name string, raw json.RawMessage) {
	if _, ok := numberOf(raw); !ok && present(raw) {
		m.skipWhy(name, "not a number")
	}
}

// decimalsOf are old decimals as the new ones take them: a whole number from 0 to 20.
func (m *mover) decimalsOf(name string, raw json.RawMessage) (int, bool) {
	v, ok := numberOf(raw)
	if ok && v >= 0 && v == math.Trunc(v) && v <= 20 {
		return int(v), true
	}
	if present(raw) {
		m.skipWhy(name, "not a whole number from 0 to 20")
	}
	return 0, false
}

// listOf is an old list of objects; a setting of another shape is named.
func (m *mover) listOf(key string) []obj {
	out := objsOf(m.old[key])
	if out == nil && present(m.old[key]) {
		m.skipWhy(key, "not a list")
	}
	return out
}

// put writes v at the JSON Pointer unless the panel already has the key: a setting written the new way wins.
func (m *mover) put(path string, v any) bool {
	at := pointer(path)
	if _, ok := valueAt(m.raw, at); ok {
		return false
	}
	var groups []filledLine
	raw := m.raw
	for i := 1; i < len(at); i++ {
		group, ok := valueAt(raw, at[:i])
		if !ok {
			raw = withValue(raw, at[:i], json.RawMessage(`{}`))
			groups = append(groups, filledLine{Path: "/" + strings.Join(at[:i], "/"), Value: json.RawMessage(`{}`), Why: whyMoved})
		} else if _, isObj := asObj(group); !isObj {
			return false
		}
	}
	value := mustJSON(v)
	if !m.spend(len(path) + len(value)) {
		return false
	}
	m.raw = withValue(raw, at, value)
	m.lines = append(append(m.lines, groups...), filledLine{Path: path, Value: value, Why: whyMoved})
	return true
}

// spend takes n bytes of what the import may write; false once it is used up, and the panel then stays as it was. Every
// write into a panel goes through put or add, which call it.
func (m *mover) spend(n int) bool {
	if m.budget.bytes -= n; m.budget.bytes < 0 {
		m.tooLarge = true
	}
	return !m.tooLarge
}

// add appends an entry to the list at key ("overrides", "transforms"), written by flush; false past the budget.
func (m *mover) add(key string, entry any) bool {
	value := mustJSON(entry)
	if !m.spend(len(value)) {
		return false
	}
	m.added[key] = append(m.added[key], value)
	m.lines = append(m.lines, filledLine{Path: "/" + key, Value: value, Why: whyMoved})
	return true
}

// flush writes the added entries after the file's own, each list once.
func (m *mover) flush() {
	for _, key := range []string{"overrides", "transforms"} {
		if len(m.added[key]) == 0 {
			continue
		}
		var list []json.RawMessage
		if have, ok := valueAt(m.raw, []string{key}); ok {
			_ = json.Unmarshal(have, &list)
		}
		m.raw = withValue(m.raw, []string{key}, mustJSON(append(list, m.added[key]...)))
	}
}

func matcherKey(o model.Matcher) string { return o.Kind + " " + string(mustJSON(strOf(o.Value))) }

// override adds an override of the properties no override of the file with the same matcher sets already.
func (m *mover) override(kind, name string, set map[string]any) {
	matcher := model.Matcher{Kind: kind, Value: mustJSON(name)}
	for k := range m.file[matcherKey(matcher)] {
		delete(set, k)
	}
	if len(set) == 0 {
		return
	}
	out := model.Override{Matcher: matcher, Set: obj{}}
	for k, v := range set {
		out.Set[k] = mustJSON(v)
	}
	// added before the unit is reported: past the budget the report is not to repeat it
	if u, ok := set["unit"]; m.add("overrides", out) && ok {
		m.unit(fmt.Sprint(u))
	}
}

func (m *mover) unit(u string) { (&importer{rep: m.rep}).unit(u, m.at+".unit") }

// thresholds writes the panel's default thresholds, keeping them as written when a colour is drawn as another.
func (m *mover) thresholds(steps []map[string]any) {
	written := obj{"mode": mustJSON("absolute"), "steps": mustJSON(steps)}
	if !m.put("/fieldDefaults/thresholds", thresholdsFrom(written)) {
		return
	}
	for _, s := range steps {
		if _, exact := Token(fmt.Sprint(s["color"])); !exact {
			m.put("/ext/fieldConfig.defaults.thresholds", written)
			m.rep.Adjusted = append(m.rep.Adjusted, Finding{Path: m.at + ".thresholds", Reason: "threshold colours drawn as the nearest theme colours (original kept)"})
			return
		}
	}
}

// steps are old thresholds and their colours as Grafana's steps: the first colour below the first threshold.
func steps(values []float64, colors []string) []map[string]any {
	out := []map[string]any{{"color": colors[0]}}
	for i, v := range values {
		out = append(out, map[string]any{"value": v, "color": colors[i+1]})
	}
	return out
}

// numberOf is a number an old panel wrote as a number or as its text.
func numberOf(raw json.RawMessage) (float64, bool) {
	if v := floatPtr(raw); v != nil {
		return *v, true
	}
	v, err := strconv.ParseFloat(strings.TrimSpace(strOf(raw)), 64)
	return v, err == nil && !math.IsInf(v, 0) && !math.IsNaN(v)
}

func numbersOf(list []json.RawMessage) ([]float64, bool) {
	out := []float64{}
	for _, raw := range list {
		v, ok := numberOf(raw)
		if !ok {
			return nil, false
		}
		out = append(out, v)
	}
	return out, true
}

func stringsOf(raw json.RawMessage) (out []string) {
	_ = json.Unmarshal(raw, &out)
	return out
}

func objsOf(raw json.RawMessage) (out []obj) {
	_ = json.Unmarshal(raw, &out)
	return out
}

// present says whether an old setting holds something: not missing, null, false, empty text, list or object.
func present(raw json.RawMessage) bool {
	switch strings.Join(strings.Fields(string(raw)), "") {
	case "", "null", "false", `""`, "[]", "{}":
		return false
	}
	return true
}

var oldRegexpRe = regexp.MustCompile(`^/.*/[gimsuy]*$`)

// matcherOf is the matcher of an old alias or column pattern: /…/, with flags after it, is an expression.
func matcherOf(name string) string {
	if oldRegexpRe.MatchString(name) {
		return model.MatchByRegexp
	}
	return model.MatchByName
}

// moveOld writes the settings of a graph, singlestat or table-old panel the new way. For another old kind it only names
// the settings that stay behind. It returns the panel, the lines written and the report's line; budget is shared by the
// import's panels.
func moveOld(ctx context.Context, p model.Panel, at string, rep *Report, budget *moveBudget) (model.Panel, []filledLine, *Finding, error) {
	typ := strOf(p.Ext["legacyType"])
	if legacyKinds[typ] == "" || legacyKinds[typ] != p.Kind {
		return p, nil, nil, nil
	}
	raw, err := marshalPlain(p)
	if err != nil {
		return p, nil, nil, err
	}
	m := &mover{raw: raw, old: maps.Clone(p.Ext), rep: rep, at: at, ctx: ctx, named: map[string]bool{},
		added: map[string][]json.RawMessage{}, file: map[string]map[string]bool{}, budget: budget}
	for _, o := range p.Overrides {
		k := matcherKey(o.Matcher)
		if m.file[k] == nil {
			m.file[k] = map[string]bool{}
		}
		for prop := range o.Set {
			m.file[k][prop] = true
		}
	}
	tooLarge := &Finding{Path: at + ".type",
		Reason: fmt.Sprintf("%s is drawn as %s. Not moved: its old settings (the dashboard would be too large to store)", typ, p.Kind)}
	if budget.entries < 0 || budget.bytes < 0 {
		return p, nil, tooLarge, nil
	}
	entries := 0
	for _, k := range entryKeys {
		var list []json.RawMessage
		var group obj
		if json.Unmarshal(m.old[k], &list) == nil {
			entries += len(list)
		} else if json.Unmarshal(m.old[k], &group) == nil {
			entries += len(group)
		}
	}
	if entries > budget.entries {
		for _, k := range entryKeys {
			if present(m.old[k]) {
				m.skipWhy(k, fmt.Sprintf("more than %d entries in one import", oldEntriesMax))
				delete(m.old, k)
			}
		}
	} else if typ == "graph" || typ == "singlestat" || typ == "table-old" {
		budget.entries -= entries
	}
	adjusted, unsupported := len(rep.Adjusted), len(rep.Unsupported)
	switch typ {
	case "graph":
		m.graph()
	case "singlestat":
		m.singlestat()
	case "table-old":
		m.table()
	default:
		for _, k := range sortedKeys(p.Ext) {
			if !commonKeys[k] && !strings.HasPrefix(k, "fieldConfig.") && present(p.Ext[k]) {
				m.skip(k)
			}
		}
	}
	if err := ctx.Err(); err != nil {
		return p, nil, nil, err
	}
	if m.tooLarge {
		rep.Adjusted, rep.Unsupported = rep.Adjusted[:adjusted], rep.Unsupported[:unsupported]
		return p, nil, tooLarge, nil
	}
	m.flush()
	what := fmt.Sprintf("%s is drawn as %s.", typ, p.Kind)
	switch {
	case len(m.not) > 0:
		what += " Not moved: " + strings.Join(m.not, ", ")
	case len(m.lines) > 0:
		what += " Its old settings are moved"
	}
	line := &Finding{Path: at + ".type", Reason: what}
	if len(m.lines) == 0 {
		return p, nil, line, nil
	}
	var out model.Panel
	if err := json.Unmarshal(m.raw, &out); err != nil {
		return p, nil, nil, err
	}
	return out, m.lines, line, nil
}

// commonKeys are the keys a panel of any kind keeps in ext.
var commonKeys = keys("legacyType", "datasource", "pluginVersion", "libraryPanel", "libraryPanelStub", "links", "transparent",
	"interval", "maxDataPoints", "timeFrom", "timeShift", "hideTimeOverride", "cacheTimeout", "queryCachingTTL",
	// nothing drawn comes of these
	"editable", "error", "isNew", "height", "span", "minSpan", "scopedVars", "repeatIteration", "repeatPanelId", "repeatedByRow")

func (m *mover) graph() {
	o := m.old
	axes := m.listOf("yaxes")
	var soft []string // the left ends written as soft ones, which the right axis takes back
	if len(axes) > 0 {
		left := axisOf(axes[0])
		// an override cannot say "automatic", so a number in the defaults bounds or rounds the right axis' series too,
		// unless the right axis has its own
		right := slices.ContainsFunc(objsOf(o["seriesOverrides"]), onRightAxis)
		var own map[string]any
		if len(axes) > 1 {
			own = axisOf(axes[1])
		}
		for _, k := range sortedKeys(left) {
			switch {
			case right && k == "decimals" && own[k] == nil:
				m.skipWhy("yaxes[0]."+k, "the right axis would take them too")
			case right && (k == "min" || k == "max") && own[k] == nil:
				end := "axisSoft" + strings.ToUpper(k[:1]) + k[1:]
				if m.put(customAt+end, left[k]) {
					soft = append(soft, "custom."+end)
					m.rep.Adjusted = append(m.rep.Adjusted, Finding{Path: m.at + ".yaxes[0]." + k, Reason: "the left axis' " + k + " is kept as a soft end (values past it widen the axis), so that the right axis does not take it"})
				}
			case k == "unit":
				if m.put("/fieldDefaults/unit", left[k]) {
					m.unit(fmt.Sprint(left[k]))
				}
			case k == "decimals":
				m.put("/fieldDefaults/decimals", int(left[k].(float64)))
			case strings.HasPrefix(k, "custom."):
				m.put(customAt+strings.TrimPrefix(k, "custom."), left[k])
			default:
				m.put("/fieldDefaults/"+k, left[k])
			}
		}
		if !boolOf(axes[0]["show"]) {
			m.put(customAt+"axisPlacement", "hidden")
		}
	}
	for i, a := range axes {
		at := fmt.Sprintf("yaxes[%d].", i)
		m.unreadable(at+"min", a["min"])
		m.unreadable(at+"max", a["max"])
		m.unreadable(at+"logBase", a["logBase"])
		m.decimalsOf(at+"decimals", a["decimals"])
		m.sweep(at, a, keys("format", "decimals", "min", "max", "label", "logBase", "show"))
	}
	if y, ok := asObj(o["yaxis"]); ok {
		if boolOf(y["align"]) {
			m.skip("yaxis.align")
		}
		m.sweep("yaxis.", y, keys("align", "alignLevel"))
	}

	bars, lines, points := boolOf(o["bars"]), boolOf(o["lines"]), boolOf(o["points"])
	switch {
	case bars:
		m.put(customAt+"drawStyle", "bars")
		m.put(customAt+"fillOpacity", 100)
		if lines {
			m.skip("lines together with bars (drawn as bars)")
		}
	case lines:
		m.put(customAt+"drawStyle", "line")
	default:
		m.put(customAt+"drawStyle", "points")
	}
	if points {
		m.put(customAt+"showPoints", "always")
		// one radius was seen on Grafana's screen: 5 is drawn at the size 12
		if r, ok := numberOf(o["pointradius"]); ok && r == 5 {
			m.put(customAt+"pointSize", 12)
		} else if present(o["pointradius"]) {
			m.skip("pointradius")
		}
	} else if bars || lines {
		m.put(customAt+"showPoints", "never")
	}
	m.unreadable("linewidth", o["linewidth"])
	m.unreadable("fill", o["fill"])
	if v, ok := numberOf(o["linewidth"]); ok {
		m.put(customAt+"lineWidth", v)
	}
	if v, ok := numberOf(o["fill"]); ok && !bars {
		m.put(customAt+"fillOpacity", v*10)
	}
	if v, ok := numberOf(o["fillGradient"]); ok && v != 0 {
		m.skip("fillGradient")
	}
	if boolOf(o["dashes"]) {
		m.put(customAt+"lineStyle", dashStyle(o))
	}
	if boolOf(o["steppedLine"]) {
		m.put(customAt+"lineInterpolation", "stepAfter")
	}
	if boolOf(o["stack"]) {
		mode := "normal"
		if boolOf(o["percentage"]) {
			mode = "percent"
		}
		m.put(customAt+"stacking", map[string]any{"group": "A", "mode": mode})
	}
	switch strOf(o["nullPointMode"]) {
	case "connected":
		m.put(customAt+"spanNulls", true)
	case "null as zero":
		m.skip("null as zero")
	case "null", "":
	default:
		m.skip("nullPointMode " + strOf(o["nullPointMode"]))
	}

	var colours obj
	_ = json.Unmarshal(o["aliasColors"], &colours)
	for _, alias := range sortedKeys(colours) {
		if c := strOf(colours[alias]); c != "" {
			m.override(model.MatchByName, alias, map[string]any{"color": map[string]any{"mode": "fixed", "fixedColor": c}})
		}
	}
	m.seriesOverrides(axes, soft, m.graphThresholds())
	m.legend()

	if tip, ok := asObj(o["tooltip"]); ok {
		if raw, ok := tip["shared"]; ok && string(raw) == "false" {
			m.put("/options/tooltip/mode", "single")
		}
		if v, ok := numberOf(tip["sort"]); ok && v != 0 {
			m.skip("tooltip.sort")
		}
		if v := strOf(tip["value_type"]); v != "" && v != "individual" {
			m.skip("tooltip.value_type")
		}
		m.sweep("tooltip.", tip, keys("shared", "sort", "value_type"))
	}
	if x, ok := asObj(o["xaxis"]); ok {
		if mode := strOf(x["mode"]); mode == "series" || mode == "histogram" {
			m.skip("xaxis.mode " + mode)
		}
		if string(x["show"]) == "false" {
			m.skip("xaxis.show")
		}
		if mode := strOf(x["mode"]); mode != "" && mode != "time" && mode != "series" && mode != "histogram" {
			m.skip("xaxis.mode " + mode)
		}
		m.sweep("xaxis.", x, keys("mode", "show"))
	}
	if r := strOf(o["renderer"]); r != "" && r != "flot" {
		m.skip("renderer")
	}
	if present(o["alert"]) {
		m.skip("alert")
	}
	if present(o["timeRegions"]) {
		m.skip("timeRegions")
	}
	if grid, ok := asObj(o["grid"]); ok {
		m.sweep("grid.", grid, keys("threshold1", "threshold2", "threshold1Color", "threshold2Color", "thresholdLine"))
	}
	handled := keys(oldKeys["graph"]...)
	for _, k := range []string{"fillGradient", "alert", "timeRegions", "renderer", "grid", "xaxis", "yaxis", "paceLength"} {
		handled[k] = true
	}
	m.sweep("", o, handled)
}

// onRightAxis says whether a series override puts its series on the right axis.
func onRightAxis(s obj) bool { return strOf(s["alias"]) != "" && intOf(s["yaxis"]) == 2 }

// axisOf are an old y axis' settings as field settings.
func axisOf(a obj) map[string]any {
	out := map[string]any{}
	if u := strOf(a["format"]); u != "" {
		out["unit"] = u
	}
	for _, k := range []string{"decimals", "min", "max"} {
		if v, ok := numberOf(a[k]); ok && (k != "decimals" || v >= 0 && v == math.Trunc(v) && v <= 20) {
			out[k] = v
		}
	}
	if label := strOf(a["label"]); label != "" {
		out["custom.axisLabel"] = label
	}
	if base, ok := numberOf(a["logBase"]); ok && base > 1 {
		out["custom.scaleDistribution"] = map[string]any{"type": "log", "log": base}
	}
	return out
}

func dashStyle(o obj) map[string]any {
	style := map[string]any{"fill": "dash"}
	on, a := numberOf(o["dashLength"])
	off, b := numberOf(o["spaceLength"])
	if a && b {
		style["dash"] = []float64{on, off}
	}
	return style
}

func (m *mover) seriesOverrides(axes []obj, soft []string, thresholds bool) {
	bars := boolOf(m.old["bars"])
	// read once: every series on the right copies them
	var left, right map[string]any
	if len(axes) > 0 {
		left = axisOf(axes[0])
	}
	if len(axes) > 1 {
		right = axisOf(axes[1])
	}
	for _, s := range m.listOf("seriesOverrides") {
		if m.ctx.Err() != nil || m.tooLarge {
			return
		}
		alias := strOf(s["alias"])
		if alias == "" {
			m.skip("seriesOverrides without an alias")
			continue
		}
		set := map[string]any{}
		if boolOf(s["bars"]) {
			set["custom.drawStyle"], set["custom.fillOpacity"] = "bars", 100
		}
		for _, k := range sortedKeys(s) {
			switch v := s[k]; k {
			case "alias":
			case "yaxis":
				if !onRightAxis(s) {
					continue
				}
				// what the left axis put in the defaults is answered here, where the right axis has nothing of its own:
				// a linear scale, the old graph's unit and no title
				for key, none := range map[string]any{"custom.scaleDistribution": map[string]any{"type": "linear"}, "unit": "short", "custom.axisLabel": ""} {
					if left[key] != nil {
						set[key] = none
					}
				}
				maps.Copy(set, right)
				set["custom.axisPlacement"] = "right"
				if len(axes) > 1 && string(axes[1]["show"]) == "false" {
					set["custom.axisPlacement"] = "hidden"
				}
				for _, key := range soft {
					set[key] = nil
				}
				// the thresholds are the left axis'
				if thresholds {
					set["custom.thresholdsStyle"] = map[string]any{"mode": "off"}
				}
			case "color":
				if c := strOf(v); c != "" {
					set["color"] = map[string]any{"mode": "fixed", "fixedColor": c}
				}
			case "lines":
				switch {
				case boolOf(v) && !boolOf(s["bars"]):
					set["custom.drawStyle"] = "line"
				case boolOf(v) || !boolOf(s["bars"]): // false beside bars true says only "bars"
					m.skip("seriesOverrides.lines " + string(v))
				}
			case "bars":
				if !boolOf(v) && !boolOf(s["lines"]) { // false beside lines true says only "a line"
					m.skip("seriesOverrides.bars false")
				}
			case "fill":
				m.unreadable("seriesOverrides.fill", v)
				if n, ok := numberOf(v); ok && !boolOf(s["bars"]) {
					set["custom.fillOpacity"] = n * 10
				}
			case "linewidth":
				m.unreadable("seriesOverrides.linewidth", v)
				if n, ok := numberOf(v); ok {
					set["custom.lineWidth"] = n
				}
			case "stack":
				group := strOf(v)
				switch {
				case string(v) == "false":
					set["custom.stacking"] = map[string]any{"group": "A", "mode": "none"}
				case boolOf(v) || group != "":
					mode := "normal"
					if boolOf(m.old["percentage"]) {
						mode = "percent"
					}
					if group == "" {
						group = "A"
					}
					set["custom.stacking"] = map[string]any{"group": group, "mode": mode}
				}
			case "dashes":
				if boolOf(v) {
					set["custom.lineStyle"] = dashStyle(s)
				} else {
					m.skip("seriesOverrides.dashes false")
				}
			case "dashLength", "spaceLength":
			case "transform":
				if strOf(v) == "negative-Y" {
					set["custom.transform"] = "negative-Y"
				} else {
					m.skip("seriesOverrides.transform")
				}
			case "$$hashKey":
			default:
				m.skip("seriesOverrides." + k)
			}
		}
		// a line over bars is not to take the bars' full fill
		if bars && set["custom.drawStyle"] == "line" && set["custom.fillOpacity"] == nil {
			fill, ok := numberOf(m.old["fill"])
			if !ok {
				fill = 1
			}
			set["custom.fillOpacity"] = fill * 10
		}
		m.override(matcherOf(alias), alias, set)
	}
}

// graphThresholds moves a graph's thresholds when every one is critical, above its value and on the left axis, the one
// pair seen on Grafana's screen; a part of them would draw other bands than the graph's.
func (m *mover) graphThresholds() (moved bool) {
	if grid, ok := asObj(m.old["grid"]); ok && (present(grid["threshold1"]) || present(grid["threshold2"])) {
		m.skip("grid thresholds")
	}
	list := m.listOf("thresholds")
	if len(list) == 0 {
		return
	}
	// thresholds written the new way win, and a part of the old ones would draw bands neither has
	for _, path := range []string{"/fieldDefaults/thresholds", customAt + "thresholdsStyle"} {
		if _, ok := valueAt(m.raw, pointer(path)); ok {
			m.skipWhy("thresholds", "the panel has new thresholds already")
			return
		}
	}
	var values []float64
	line, fill := false, false
	for _, t := range list {
		v, ok := numberOf(t["value"])
		if !ok || strOf(t["colorMode"]) != "critical" || strOf(t["op"]) != "gt" || strOf(t["yaxis"]) == "right" {
			m.skipWhy("thresholds", "only critical ones above a value on the left axis are moved")
			return
		}
		values = append(values, v)
		line, fill = line || boolOf(t["line"]), fill || boolOf(t["fill"])
	}
	style := map[[2]bool]string{{true, true}: "line+area", {true, false}: "line", {false, true}: "area"}[[2]bool{line, fill}]
	if style == "" {
		m.skipWhy("thresholds", "neither a line nor a fill")
		return
	}
	slices.Sort(values)
	colors := []string{"transparent"}
	for range values {
		colors = append(colors, "red")
	}
	m.thresholds(steps(values, colors))
	return m.put(customAt+"thresholdsStyle", map[string]any{"mode": style})
}

func (m *mover) legend() {
	l, ok := asObj(m.old["legend"])
	if !ok {
		return
	}
	if string(l["show"]) == "false" {
		m.put("/options/legend/showLegend", false)
	}
	if boolOf(l["alignAsTable"]) {
		m.put("/options/legend/displayMode", "table")
	}
	if boolOf(l["rightSide"]) {
		m.put("/options/legend/placement", "right")
		if w, ok := numberOf(l["sideWidth"]); ok && w > 0 {
			m.put("/options/legend/width", w)
		}
	}
	var calcs []string
	for _, c := range [][2]string{{"avg", "mean"}, {"current", "lastNotNull"}, {"max", "max"}, {"min", "min"}, {"total", "sum"}} {
		if boolOf(l[c[0]]) {
			calcs = append(calcs, c[1])
		}
	}
	switch {
	case len(calcs) == 0:
	case boolOf(l["values"]):
		m.put("/options/legend/calcs", calcs)
	default:
		m.skip("legend values (switched off)")
	}
	if present(l["sort"]) {
		m.skip("legend.sort")
	}
	for _, k := range []string{"hideEmpty", "hideZero"} {
		if boolOf(l[k]) {
			m.skip("legend." + k)
		}
	}
	m.sweep("legend.", l, keys("show", "alignAsTable", "rightSide", "sideWidth", "values", "avg", "current", "max", "min", "total", "sort", "sortDesc", "hideEmpty", "hideZero"))
}

// valueNames are a singlestat's valueName as a calculation.
var valueNames = map[string]string{"": "mean", "avg": "mean", "current": "lastNotNull", "min": "min", "max": "max", "total": "sum", "first": "first"}

func (m *mover) singlestat() {
	o := m.old
	if u := strOf(o["format"]); u != "" && m.put("/fieldDefaults/unit", u) {
		m.unit(u)
	}
	if v, ok := m.decimalsOf("decimals", o["decimals"]); ok {
		m.put("/fieldDefaults/decimals", v)
	}
	if calc := valueNames[strOf(o["valueName"])]; calc != "" {
		m.put("/options/reduceOptions/calcs", []string{calc})
	} else {
		m.skip("valueName " + strOf(o["valueName"]))
	}
	// the stat's field filter matches series names, not the columns of a table
	if strOf(o["tableColumn"]) != "" {
		m.skipWhy("tableColumn", "a stat here picks series by name, not a column")
	}
	colorMode := "none"
	switch {
	case boolOf(o["colorBackground"]):
		colorMode = "background"
	case boolOf(o["colorValue"]):
		colorMode = "value"
	}
	m.put("/options/colorMode", colorMode)
	spark, _ := asObj(o["sparkline"])
	graphMode := "none"
	if boolOf(spark["show"]) {
		graphMode = "area"
		// a fixed colour would take the thresholds' place where the value or the background is coloured
		if c := strOf(spark["lineColor"]); c != "" {
			if colorMode != "none" {
				m.skipWhy("sparkline.lineColor", "a fixed colour would replace the threshold colours")
			} else if token, exact := Token(c); m.put("/fieldDefaults/color", model.Color{Mode: "fixed", Token: token}) && !exact {
				m.put("/ext/fieldConfig.defaults.color", map[string]any{"mode": "fixed", "fixedColor": c})
				m.rep.Adjusted = append(m.rep.Adjusted, Finding{Path: m.at + ".color", Reason: fmt.Sprintf("%s drawn as the theme colour %s (original kept)", c, token)})
			}
		}
		if boolOf(spark["full"]) {
			m.skip("sparkline.full")
		}
		m.sweep("sparkline.", spark, keys("show", "lineColor", "full"))
	}
	m.put("/options/graphMode", graphMode)

	if raw := strOf(o["thresholds"]); raw != "" {
		var values []float64
		ok := true
		for _, part := range strings.Split(raw, ",") {
			v, good := numberOf(mustJSON(part))
			values, ok = append(values, v), ok && good
		}
		switch colors := stringsOf(o["colors"]); {
		case !ok || len(colors) <= len(values):
			m.skipWhy("thresholds", "not a number with a colour for each")
		case !slices.IsSorted(values):
			m.skipWhy("thresholds", "the values do not go up")
		default:
			m.thresholds(steps(values, colors))
		}
	} else if present(o["thresholds"]) {
		m.skipWhy("thresholds", "not a list of values in text")
	}
	if g, ok := asObj(o["gauge"]); ok && boolOf(g["show"]) {
		for _, k := range [][2]string{{"minValue", "min"}, {"maxValue", "max"}} {
			if v, ok := numberOf(g[k[0]]); ok {
				m.put("/fieldDefaults/"+k[1], v)
			}
		}
		m.skipWhy("gauge.show", "a stat draws no gauge")
		for _, k := range []string{"thresholdMarkers", "thresholdLabels"} {
			if _, ok := g[k]; ok {
				m.skip("gauge." + k)
			}
		}
		m.sweep("gauge.", g, keys("show", "minValue", "maxValue", "thresholdMarkers", "thresholdLabels"))
	}
	m.valueMappings()
	if v := strOf(o["nullText"]); v != "" {
		m.put("/fieldDefaults/noValue", v)
	}
	for _, k := range []string{"prefix", "postfix"} {
		if strOf(o[k]) != "" {
			m.skip(k)
		}
	}
	if size := strOf(o["valueFontSize"]); size != "" && size != "80%" {
		m.skip("valueFontSize")
	}
	// the stat's small line joins over missing points already
	if present(o["nullPointMode"]) && strOf(o["nullPointMode"]) != "connected" {
		m.skip("nullPointMode")
	}
	handled := keys(oldKeys["singlestat"]...)
	for _, k := range []string{"prefix", "postfix", "valueFontSize", "nullPointMode", "prefixFontSize", "postfixFontSize", "mappingTypes"} {
		handled[k] = true
	}
	m.sweep("", o, handled)
}

func (m *mover) valueMappings() {
	var mappings []any
	if intOf(m.old["mappingType"]) == 2 {
		for _, r := range m.listOf("rangeMaps") {
			from, a := numberOf(r["from"])
			to, b := numberOf(r["to"])
			if !a || !b {
				m.skip("rangeMaps without both ends")
				continue
			}
			mappings = append(mappings, map[string]any{"type": "range", "options": map[string]any{"from": from, "to": to, "result": map[string]any{"text": textOf(r["text"])}}})
		}
	} else {
		values := map[string]any{}
		for _, v := range m.listOf("valueMaps") {
			result := map[string]any{"text": textOf(v["text"])}
			switch value := textOf(v["value"]); {
			case strOf(v["op"]) != "" && strOf(v["op"]) != "=":
				m.skip("valueMaps " + strOf(v["op"]))
			case value == "null":
				mappings = append(mappings, map[string]any{"type": "special", "options": map[string]any{"match": "null", "result": result}})
			case value != "":
				values[value] = result
			default:
				m.skip("valueMaps without a value")
			}
		}
		if len(values) > 0 {
			mappings = append(mappings, map[string]any{"type": "value", "options": values})
		}
	}
	if len(mappings) > 0 {
		m.put("/fieldDefaults/mappings", mappings)
	}
}

func (m *mover) table() {
	o := m.old
	styles := m.listOf("styles")
	// the pattern that takes every column goes first, then the other expressions, so that a column's own style is over them
	rank := func(s obj) int {
		switch p := strOf(s["pattern"]); {
		case p == "/.*/":
			return 0
		case matcherOf(p) == model.MatchByRegexp:
			return 1
		}
		return 2
	}
	slices.SortStableFunc(styles, func(a, b obj) int { return rank(a) - rank(b) })
	expressions := 0
	for _, s := range styles {
		if rank(s) == 1 {
			expressions++
		}
	}
	if expressions > 1 {
		m.skipWhy("styles that may overlap", "which of two expressions wins a column is not known")
	}
	for _, s := range styles {
		if m.ctx.Err() != nil {
			return
		}
		pattern := strOf(s["pattern"])
		if pattern == "" {
			m.skip("styles without a pattern")
			continue
		}
		set := map[string]any{}
		if alias := strOf(s["alias"]); alias != "" {
			set["displayName"] = alias
		}
		switch strOf(s["type"]) {
		case "hidden":
			set["custom.hidden"] = true
		case "date":
			if f := strOf(s["dateFormat"]); f != "" {
				set["unit"] = "time: " + f
			} else {
				m.skip("styles date without a format")
			}
		case "number":
			if u := strOf(s["unit"]); u != "" {
				set["unit"] = u
			}
			if v, ok := m.decimalsOf("styles decimals", s["decimals"]); ok {
				set["decimals"] = v
			}
		case "", "string":
		default:
			m.skip("styles type " + strOf(s["type"]))
		}
		if a := strOf(s["align"]); a != "" && a != "auto" {
			m.skip("styles align")
		}
		var raw []json.RawMessage
		_ = json.Unmarshal(s["thresholds"], &raw)
		// an editor left empty writes one empty text
		raw = slices.DeleteFunc(raw, func(v json.RawMessage) bool { return string(v) == `""` })
		mode := map[string]string{"cell": "color-background", "row": "color-background", "value": "color-text"}[strOf(s["colorMode"])]
		if len(raw) > 0 {
			values, ok := numbersOf(raw)
			if colors := stringsOf(s["colors"]); ok && !slices.IsSorted(values) {
				m.skipWhy("styles thresholds", "the values do not go up")
			} else if ok && mode != "" && len(colors) > len(values) {
				set["custom.cellOptions"] = map[string]any{"type": mode}
				set["thresholds"] = map[string]any{"mode": "absolute", "steps": steps(values, colors)}
				if strOf(s["colorMode"]) == "row" {
					m.skip("styles colorMode row (the column's cells are coloured, not the row)")
				}
			} else {
				m.skip("styles thresholds")
			}
		}
		if boolOf(s["link"]) {
			url := strOf(s["linkUrl"])
			switch scheme := model.LinkScheme(url); {
			case url == "":
				m.skip("styles link without an address")
			case scheme != "" && scheme != "http" && scheme != "https":
				m.skipWhy("styles link", "only an http or https address or a path is taken")
			default:
				set["links"] = []map[string]any{{"title": strOf(s["linkTooltip"]), "url": url, "targetBlank": boolOf(s["linkTargetBlank"])}}
				if strings.Contains(url, "__cell") {
					m.skip("the $__cell variables of a link")
				}
			}
		}
		if len(objsOf(s["valueMaps"])) > 0 && strOf(s["type"]) == "string" || len(objsOf(s["rangeMaps"])) > 0 && strOf(s["type"]) == "string" {
			m.skip("styles value mappings")
		}
		for _, k := range []string{"preserveFormat", "sanitize"} {
			if boolOf(s[k]) {
				m.skip(k)
			}
		}
		m.sweep("styles.", s, keys("pattern", "alias", "type", "dateFormat", "unit", "decimals", "colorMode", "colors",
			"thresholds", "link", "linkUrl", "linkTooltip", "linkTargetBlank", "valueMaps", "rangeMaps", "mappingType",
			"preserveFormat", "sanitize", "align"))
		m.override(matcherOf(pattern), pattern, set)
	}
	switch t := strOf(o["transform"]); {
	case t == "":
	case t == "timeseries_to_columns" && len(styles) > 0:
		var have []model.Transform
		if raw, ok := valueAt(m.raw, []string{"transforms"}); ok {
			_ = json.Unmarshal(raw, &have)
		}
		if !slices.ContainsFunc(have, func(h model.Transform) bool { return h.ID == "seriesToColumns" }) {
			m.add("transforms", model.Transform{ID: "seriesToColumns", Options: json.RawMessage(`{"reducers":[]}`)})
		}
	default:
		m.skip("transform " + t)
	}
	for _, k := range []string{"sort", "columns", "pageSize", "fontSize", "scroll"} {
		raw := o[k]
		switch k {
		case "sort":
			s, _ := asObj(raw)
			raw = s["col"]
		case "fontSize":
			if strOf(raw) == "100%" {
				continue
			}
		case "scroll":
			if string(raw) == "false" {
				m.skip(k)
			}
			continue
		}
		if present(raw) {
			m.skip(k)
		}
	}
	if string(o["showHeader"]) == "false" {
		m.skip("showHeader")
	}
	m.sweep("", o, keys("showHeader", "styles", "transform", "sort", "columns", "pageSize", "fontSize", "scroll"))
}

// unmoved is a panel with a move taken out of it: asRead, the panel with every moved line undone, whether there was one,
// and whether every value the move wrote still stood (one changed or deleted since is a change to the panel).
func unmoved(raw json.RawMessage, lines []filledLine) (asRead json.RawMessage, any, kept bool) {
	kept = true
	// the entries of each list are found by their canonical text, the list read and written once
	type list struct {
		entries []json.RawMessage
		at      map[string][]int
		gone    map[int]bool
	}
	lists := map[string]*list{}
	for i := len(lines) - 1; i >= 0; i-- {
		l := lines[i]
		if l.Why != whyMoved {
			continue
		}
		any = true
		at := pointer(l.Path)
		if len(at) == 0 {
			continue
		}
		if l.Path == "/overrides" || l.Path == "/transforms" {
			have := lists[l.Path]
			if have == nil {
				have = &list{at: map[string][]int{}, gone: map[int]bool{}}
				v, _ := valueAt(raw, at)
				_ = json.Unmarshal(v, &have.entries)
				for j, e := range have.entries {
					k := canonical(e)
					have.at[k] = append(have.at[k], j)
				}
				lists[l.Path] = have
			}
			k := canonical(l.Value)
			if found := have.at[k]; len(found) > 0 {
				have.gone[found[0]], have.at[k] = true, found[1:]
			} else {
				kept = false
			}
			continue
		}
		v, ok := valueAt(raw, at)
		if !ok {
			kept = false
			continue
		}
		if string(l.Value) == "{}" {
			if string(v) != "{}" {
				continue
			}
		} else if !sameJSON(v, l.Value) {
			kept = false
		}
		raw = withValue(raw, at, l.Before)
	}
	for _, path := range []string{"/overrides", "/transforms"} {
		have := lists[path]
		if have == nil || len(have.gone) == 0 {
			continue
		}
		var rest []json.RawMessage
		for j, e := range have.entries {
			if !have.gone[j] {
				rest = append(rest, e)
			}
		}
		var next json.RawMessage
		if len(rest) > 0 {
			next = mustJSON(rest)
		}
		raw = withValue(raw, pointer(path), next)
	}
	return raw, any, kept
}

// canonical is a JSON value written with its keys in order, the text by which two same values are equal.
func canonical(raw json.RawMessage) string {
	v, err := jsonValue(raw)
	if err != nil {
		return string(raw)
	}
	return string(mustJSON(v))
}
