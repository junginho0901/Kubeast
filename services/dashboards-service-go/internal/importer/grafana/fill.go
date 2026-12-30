package grafana

// What a new import writes into the document it stores, on top of what Import makes of the file, and what an export
// takes out again. Import itself stays as it was: an export reads the source file with Import and compares.

import (
	"bytes"
	"context"
	_ "embed"
	"encoding/json"
	"fmt"
	"slices"
	"strings"

	"github.com/junginho0901/kubeast/services/dashboards-service-go/internal/model"
)

const (
	filledKey = "kubeast.filled" // a panel's ext: the lines of what the import wrote
	plainKey  = "kubeast:plain"  // a panel's option: write no default (true, or the positions not to write)
	drawKey   = "kubeast.draw"   // a panel's option: Kubeast's drawing switches

	whyFilled = "filled" // a default or a switch

	byDocs = "문서"   // a row decided from Grafana's documentation, with no screen check
	ourKey = "우리 키" // a key of Kubeast's own
)

// filledLine is one thing the import wrote into a panel. Path is a JSON Pointer into the panel; Before is what stood
// there, left out where the key was missing. A group the import made has its own line with the value {}.
type filledLine struct {
	Path   string          `json:"path"`
	Value  json.RawMessage `json:"value"`
	Before json.RawMessage `json:"before,omitempty"`
	Why    string          `json:"why"`
}

// fillRow writes value at path where the panel has no such key and when (if any) holds of its options. check is the
// number of the Grafana screen check the row rests on.
type fillRow struct {
	kind, path, value, check string
	when                     func(o obj, p model.Panel) bool
}

var fillRows = []fillRow{
	{kind: "logs", path: "/options/prettifyLogMessage", value: `true`, check: "S4 p12", when: func(o obj, _ model.Panel) bool { return boolOf(o["wrapLogMessage"]) }},
	{kind: "logs", path: "/options/syntaxHighlighting", value: `true`, check: "S4 p01"},
	{kind: "logs", path: "/options/showControls", value: `false`, check: "S4 p01, p09"},
	{kind: "logs", path: "/options/timestampResolution", value: `"ms"`, check: "S4 p08"},
	{kind: "logs", path: "/options/detailsMode", value: `"inline"`, check: "S4 p01"},
	{kind: "logs", path: "/options/kubeast.draw/labels", value: `"unique"`, check: "S4 p15", when: func(o obj, _ model.Panel) bool { return boolOf(o["showLabels"]) }},
	{kind: "logs", path: "/options/kubeast.draw/fieldsOnly", value: `true`, check: "S4 p02, p17", when: func(o obj, _ model.Panel) bool {
		var fields []string
		return json.Unmarshal(o["displayedFields"], &fields) == nil && len(fields) > 0
	}},
	{kind: "logs", path: "/options/kubeast.draw/dedup", value: `"grafana"`, check: byDocs, when: func(o obj, _ model.Panel) bool {
		s := strOf(o["dedupStrategy"])
		return s == "exact" || s == "signature"
	}},
	{kind: "timeseries", path: "/options/tooltip/mode", value: `"single"`, check: "S3 p01, p02", when: notLegacy},
	{kind: "trend", path: "/options/tooltip/mode", value: `"single"`, check: "S3 p01, p02"},
	{kind: "timeseries", path: "/options/kubeast.draw/thresholdLine", value: `"solid"`, check: "S3 p18", when: hasThresholdLine},
	{kind: "trend", path: "/options/kubeast.draw/thresholdLine", value: `"solid"`, check: "S3 p18", when: hasThresholdLine},
	{kind: "timeseries", path: "/options/kubeast.draw/axisText", value: `"mapped"`, check: "S8", when: hasMappings},
	{kind: "trend", path: "/options/kubeast.draw/axisText", value: `"mapped"`, check: "S8", when: hasMappings},
	{kind: "state-timeline", path: "/options/perPage", value: `0`, check: "S3 p04, p05"},
	{kind: "status-history", path: "/options/perPage", value: `0`, check: "S3 p04, p05"},
	{kind: "state-timeline", path: customAt + "fillOpacity", value: `70`, check: "S3 p04, p05"},
	{kind: "status-history", path: customAt + "fillOpacity", value: `70`, check: "S3 p04, p05"},
	{kind: "state-timeline", path: customAt + "lineWidth", value: `0`, check: "S3 p04"},
	{kind: "table", path: customAt + "minWidth", value: `150`, check: "S3 p03"},
	{kind: "dashlist", path: "/options/showStarred", value: `true`, check: "S3 p15", when: noDashSections},
	{kind: "annolist", path: "/options/showNotes", value: `true`, check: ourKey},
	{kind: "piechart", path: "/options/sort", value: `"desc"`, check: "S3 p06"},
	{kind: "piechart", path: "/options/legend/placement", value: `"bottom"`, check: "S3 p06"},
	{kind: "piechart", path: "/options/kubeast.draw/eachValue", value: `true`, check: byDocs, when: eachValueWritten},
	{kind: "bargauge", path: "/options/displayMode", value: `"gradient"`, check: "S3 p10"},
	{kind: "bargauge", path: "/options/valueMode", value: `"color"`, check: "S3 p10"},
	{kind: "bargauge", path: "/options/namePlacement", value: `"auto"`, check: "S3 p10"},
	{kind: "bargauge", path: thresholdsAt, value: grafanaThresholds, check: "S3 p10"},
	{kind: "stat", path: thresholdsAt, value: grafanaThresholds, check: "S3 p14"},
	{kind: "barchart", path: customAt + "fillOpacity", value: `80`, check: "S3 p16"},
	{kind: "barchart", path: customAt + "lineWidth", value: `1`, check: "S3 p16"},
	{kind: "histogram", path: customAt + "fillOpacity", value: `80`, check: "S3 p11"},
	{kind: "histogram", path: customAt + "lineWidth", value: `1`, check: "S3 p11"},
	{kind: "histogram", path: "/options/kubeast.draw/axes", value: `true`, check: "S3 p11"},
	{kind: "candlestick", path: "/options/colors/up", value: `"green"`, check: "S3 p12"},
	{kind: "candlestick", path: "/options/colors/down", value: `"red"`, check: "S3 p12"},
	{kind: "candlestick", path: "/options/kubeast.draw/axes", value: `true`, check: "S3 p12"},
	{kind: "candlestick", path: "/options/kubeast.draw/marks", value: `true`, check: "S3 p12"},
	{kind: "trend", path: "/options/kubeast.draw/axes", value: `true`, check: "S3 p02"},
	{kind: "xychart", path: customAt + "pointSize/fixed", value: `5`, check: "S3 p13", when: pinnedVersion},
	{kind: "xychart", path: customAt + "fillOpacity", value: `50`, check: "S3 p13", when: pinnedVersion},
	{kind: "xychart", path: customAt + "pointStrokeWidth", value: `1`, check: "S3 p13", when: pinnedVersion},
	{kind: "xychart", path: "/options/tooltip/mode", value: `"single"`, check: "S3 p13", when: pinnedVersion},
	{kind: "xychart", path: "/options/kubeast.draw/axes", value: `true`, check: "S3 p13", when: pinnedVersion},
	{kind: "gauge", path: "/options/effects/gradient", value: `true`, check: "S3 p08", when: pinnedVersion},
	{kind: "gauge", path: "/options/barShape", value: `"flat"`, check: "S3 p08", when: pinnedVersion},
	{kind: "gauge", path: thresholdsAt, value: grafanaThresholds, check: "S3 p08", when: pinnedVersion},
	{kind: "heatmap", path: "/options/color/mode", value: `"scheme"`, check: "S3 p07", when: pinnedVersion},
	{kind: "heatmap", path: "/options/color/scheme", value: `"Oranges"`, check: "S3 p07", when: pinnedVersion},
	// the key's name is not confirmed: a file with another control of its own may turn a scale on, so it is left as it is
	{kind: "geomap", path: "/options/controls/showScale", value: `false`, check: "S5", when: func(o obj, _ model.Panel) bool {
		c, _ := asObj(o["controls"])
		_, own := c["showScale"]
		return len(c) == 0 || len(c) == 1 && own
	}},
}

// noDashSections holds where none of a dashboard list's three section switches is written.
func noDashSections(o obj, _ model.Panel) bool {
	for _, k := range []string{"showStarred", "showRecentlyViewed", "showSearch"} {
		if _, ok := o[k]; ok {
			return false
		}
	}
	return true
}

// notLegacy keeps a panel migrated from an old type, which may show all series, from being told to show one.
func notLegacy(_ obj, p model.Panel) bool { return p.Ext["legacyType"] == nil }

// customAt is where a panel keeps fieldConfig.defaults.custom.
const customAt = "/ext/fieldConfig.defaults.custom/"

// thresholdsAt is where a panel keeps its default thresholds, and grafanaThresholds what Grafana gives a new panel:
// green, and red from 80.
const (
	thresholdsAt      = "/fieldDefaults/thresholds"
	grafanaThresholds = `{"mode":"absolute","steps":[{"color":"state-ok"},{"value":80,"color":"state-crit"}]}`
)

// pinned are the kinds whose defaults were checked on one Grafana version only: a file of another version, or one that
// names none, gets none of their rows.
var pinned = map[string]string{"gauge": "13.2.", "heatmap": "13.2.", "xychart": "13.2."}

// versionOf says whether the panel's file was written by the Grafana version its kind's rows were checked on.
func versionOf(p model.Panel) bool {
	want, ok := pinned[p.Kind]
	return !ok || strings.HasPrefix(strings.TrimPrefix(strOf(p.Ext["pluginVersion"]), "v"), want)
}

// eachValueWritten says whether the file asks for every value of each series.
func eachValueWritten(o obj, _ model.Panel) bool {
	reduce, _ := asObj(o["reduceOptions"])
	return boolOf(reduce["values"])
}

func pinnedVersion(_ obj, p model.Panel) bool { return versionOf(p) }

// hasThresholdLine says whether the panel, or an override of it, draws its thresholds as lines.
func hasThresholdLine(_ obj, p model.Panel) bool {
	line := func(raw json.RawMessage) bool {
		style, _ := asObj(raw)
		mode := strOf(style["mode"])
		return mode == "line" || mode == "line+area"
	}
	custom, _ := asObj(p.Ext["fieldConfig.defaults.custom"])
	if line(custom["thresholdsStyle"]) {
		return true
	}
	return slices.ContainsFunc(p.Overrides, func(o model.Override) bool { return line(o.Set["custom.thresholdsStyle"]) })
}

// hasMappings says whether the panel, or an override of it, has value mappings.
func hasMappings(_ obj, p model.Panel) bool {
	return len(p.FieldDefaults.Mappings) > 0 || slices.ContainsFunc(p.Overrides, func(o model.Override) bool { return len(o.Set["mappings"]) > 0 })
}

// otherData are the kinds that show other data than Grafana's panel of the same name.
var otherData = map[string]string{
	"nodeGraph": "shows Kubeast's service call map, not the stored query",
	"alertlist": "shows Kubeast's alert inbox, not Grafana's alert rules",
	"annolist":  "shows the cluster's events and rollouts and this dashboard's notes, not Grafana's annotations",
}

//go:embed read_options.json
var readOptionsJSON []byte

// readOptions are the option keys each panel kind's drawing reads; the screen's tests read the same file.
var readOptions = func() map[string][]string {
	out := map[string][]string{}
	if err := json.Unmarshal(readOptionsJSON, &out); err != nil {
		panic("read_options.json: " + err.Error())
	}
	return out
}()

// Fill writes into a document Import has just made the Grafana defaults that differ from the console's and the drawing
// switches, each kept as a line in the panel's ext, and adds to the report what it wrote, the options no panel reads,
// the colours drawn as another and the panels that show other data. It is for a new import only.
func Fill(d *model.Dashboard, rep *Report) error {
	return FillContext(context.Background(), d, rep, true)
}

// FillContext is Fill that stops, with ctx's error, once ctx is done. move false writes none of the old panel kinds'
// settings the new way, for a dashboard that they would make too large to store.
func FillContext(ctx context.Context, d *model.Dashboard, rep *Report, move bool) error {
	colours := 0
	budget := moveBudget{entries: oldEntriesMax, bytes: model.MaxSpecBytes}
	if !move {
		budget.entries = -1
	}
	// each panel of an old kind gets a line of its own below, in place of Import's
	rep.Adjusted = slices.DeleteFunc(rep.Adjusted, func(f Finding) bool { return strings.HasSuffix(f.Reason, oldKindNote) })
	for _, name := range sortedKeys(d.Spec.Panels) {
		at := "panels." + name
		if err := ctx.Err(); err != nil {
			return err
		}
		p, moved, old, err := moveOld(ctx, d.Spec.Panels[name], at, rep, &budget)
		if err != nil {
			return err
		}
		if old != nil {
			rep.Adjusted = append(rep.Adjusted, *old)
		}
		opts := obj{}
		if len(p.Options) > 0 {
			if o, ok := asObj(p.Options); ok {
				opts = o
			} else {
				opts = nil // not an object: nothing can be written into it
			}
		}
		colours += otherColours(p)
		_, marked := opts[plainKey]
		if why := otherData[p.Kind]; why != "" && !marked {
			rep.Adjusted = append(rep.Adjusted, Finding{Path: at, Reason: why})
		}
		if names := deferred(p, opts); len(names) > 0 {
			// under .options: a panel linked to a library panel takes what is said there out with its own copy
			rep.Unsupported = append(rep.Unsupported, Finding{Path: at + ".options", Reason: "kept but not drawn yet: " + strings.Join(names, ", ")})
		}
		if read, ok := readOptions[p.Kind]; ok {
			var unread []string
			for _, k := range sortedKeys(opts) {
				if k != plainKey && k != drawKey && !slices.Contains(read, k) {
					unread = append(unread, k)
				}
			}
			if len(unread) > 0 {
				rep.Unsupported = append(rep.Unsupported, Finding{Path: at + ".options", Reason: fmt.Sprintf("kept but not read: %s", strings.Join(unread, ", "))})
			}
		}
		if opts == nil {
			if len(moved) > 0 {
				d.Spec.Panels[name] = withMark(p, moved)
			}
			continue
		}
		if !marked && !versionOf(p) && p.Ext["legacyType"] == nil {
			rep.Adjusted = append(rep.Adjusted, Finding{Path: at, Reason: fmt.Sprintf("no Grafana default written: the file was not saved by Grafana %sx, so its defaults are not known", pinned[p.Kind])})
		}
		filled, wrote, err := fillPanel(p, opts)
		if err != nil {
			return err
		}
		if !marked {
			shown := p
			if wrote != nil {
				shown = filled
			}
			rep.Adjusted = append(rep.Adjusted, drawnOtherwise(at, shown)...)
		}
		if wrote != nil {
			p = filled
		}
		if len(moved) > 0 {
			p = withMark(p, append(moved, wrote...))
		}
		if wrote != nil || len(moved) > 0 {
			d.Spec.Panels[name] = p
		}
		for _, l := range wrote {
			if string(l.Value) != "{}" {
				rep.Filled = append(rep.Filled, Finding{Path: at + strings.ReplaceAll(l.Path, "/", "."), Reason: fmt.Sprintf("%s written: Grafana draws the panel so", l.Value)})
			}
		}
	}
	if colours > 0 {
		rep.Adjusted = append(rep.Adjusted, Finding{Path: "panels", Reason: fmt.Sprintf("%d colours of overrides and value mappings drawn as the nearest theme colours (originals kept)", colours)})
	}
	return nil
}

// withMark is p with the lines of what the import wrote in its ext.
func withMark(p model.Panel, lines []filledLine) model.Panel {
	ext := map[string]json.RawMessage{filledKey: mustJSON(lines)}
	for k, v := range p.Ext {
		if k != filledKey {
			ext[k] = v
		}
	}
	p.Ext = ext
	return p
}

// drawnOtherwise are the colourings of a panel the screen draws in another way.
func drawnOtherwise(at string, p model.Panel) []Finding {
	switch p.Kind {
	case "heatmap":
		colour, _ := asObj(optionsOf(p)["color"])
		if scheme := strOf(colour["scheme"]); strOf(colour["mode"]) == "scheme" && scheme != "" {
			return []Finding{{Path: at + ".options.color.scheme", Reason: fmt.Sprintf("colour scheme %s drawn in theme colours", scheme)}}
		}
	}
	return nil
}

// drawnCells are the table cell types the console draws (the screen's CELL_KINDS).
var drawnCells = []string{"auto", "color-text", "color-background", "gauge", "json-view", "pill", "sparkline", "markdown", "data-links"}

// deferred names what p asks for that this release does not draw yet, each once.
func deferred(p model.Panel, opts obj) []string {
	var out []string
	add := func(name string) {
		if !slices.Contains(out, name) {
			out = append(out, name)
		}
	}
	custom, _ := asObj(p.Ext["fieldConfig.defaults.custom"])
	// one value of the field's custom settings, from the defaults or an override
	each := func(key string, seen func(json.RawMessage)) {
		if v, ok := custom[key]; ok {
			seen(v)
		}
		for _, o := range p.Overrides {
			if v, ok := o.Set["custom."+key]; ok {
				seen(v)
			}
		}
	}
	each("gradientMode", func(v json.RawMessage) {
		if m := strOf(v); m == "opacity" || m == "hue" {
			add("gradient shading (" + m + ")")
		}
	})
	listed := func(v json.RawMessage) bool {
		var items []json.RawMessage
		return json.Unmarshal(v, &items) == nil && len(items) > 0
	}
	if listed(p.Ext["fieldConfig.defaults.actions"]) || slices.ContainsFunc(p.Overrides, func(o model.Override) bool { return listed(o.Set["actions"]) }) {
		add("actions")
	}
	switch p.Kind {
	case "table":
		each("cellOptions", func(v json.RawMessage) {
			if o, ok := asObj(v); ok {
				if t := strOf(o["type"]); t != "" && !slices.Contains(drawnCells, t) {
					add(t + " cells")
				}
			}
		})
	case "text":
		if strOf(opts["mode"]) == "html" {
			add("the HTML mode of a text panel")
		}
		if content := strOf(opts["content"]); strings.Contains(content, "![") || strings.Contains(content, "<img") {
			add("images")
		}
		if strOf(opts["renderMode"]) == "perRow" {
			add("a text panel drawn once per row")
		}
		if code, _ := asObj(opts["code"]); strOf(opts["mode"]) == "code" && strOf(code["language"]) != "" && strOf(code["language"]) != "plaintext" {
			add("syntax colouring of code in a text panel")
		}
	case "geomap":
		var layers []obj
		_ = json.Unmarshal(opts["layers"], &layers)
		for _, l := range layers {
			if t := strOf(l["type"]); t != "" && t != "markers" {
				add("map layer " + t)
			}
		}
	case "canvas":
		// decoded once: reading each nested frame's JSON again costs its size times the depth
		var root any
		_ = json.Unmarshal(opts["root"], &root)
		var walk func(any)
		walk = func(v any) {
			node, _ := v.(map[string]any)
			elements, _ := node["elements"].([]any)
			for _, e := range elements {
				el, _ := e.(map[string]any)
				switch t, _ := el["type"].(string); t {
				case "frame":
					walk(el)
				case "", "rectangle", "ellipse", "text", "metric-value":
				default:
					add("canvas element " + t)
				}
			}
		}
		walk(root)
		for _, n := range canvasNotDrawn(opts) {
			add(n)
		}
	}
	return out
}

// rowsOf are the rows Fill writes into p, whose options are opts, where it lacks the key: the value by position. No
// row's condition reads a key a row writes.
func rowsOf(p model.Panel, opts obj) map[string]json.RawMessage {
	out := map[string]json.RawMessage{}
	all, not := plainOf(opts[plainKey])
	// a panel made of an old kind keeps that kind's settings, which a new panel's defaults would contradict; an old
	// graph drawn as a time series still takes the series rows
	if all || p.Ext["legacyType"] != nil && p.Kind != "timeseries" {
		return out
	}
	for _, row := range fillRows {
		if row.kind == p.Kind && !not[row.path] && (row.when == nil || row.when(opts, p)) {
			out[row.path] = json.RawMessage(row.value)
		}
	}
	return out
}

// fillPanel is p with the rows of its kind written, and the lines of what was written (nil: nothing, p as it was).
func fillPanel(p model.Panel, opts obj) (model.Panel, []filledLine, error) {
	rows := rowsOf(p, opts)
	if len(rows) == 0 {
		return p, nil, nil
	}
	raw, err := marshalPlain(p)
	if err != nil {
		return p, nil, err
	}
	var lines []filledLine
next:
	for _, row := range fillRows { // in the table's order
		value, ok := rows[row.path]
		if !ok || row.kind != p.Kind {
			continue
		}
		at := pointer(row.path)
		if _, ok := valueAt(raw, at); ok {
			continue
		}
		for i := 1; i < len(at); i++ {
			group, ok := valueAt(raw, at[:i])
			if !ok {
				raw = withValue(raw, at[:i], json.RawMessage(`{}`))
				lines = append(lines, filledLine{Path: "/" + strings.Join(at[:i], "/"), Value: json.RawMessage(`{}`), Why: whyFilled})
			} else if _, isObj := asObj(group); !isObj {
				continue next
			}
		}
		raw = withValue(raw, at, value)
		lines = append(lines, filledLine{Path: row.path, Value: value, Why: whyFilled})
	}
	if len(lines) == 0 {
		return p, nil, nil
	}
	mark, err := marshalPlain(lines)
	if err != nil {
		return p, nil, err
	}
	var out model.Panel
	if err := json.Unmarshal(raw, &out); err != nil {
		return p, nil, err
	}
	if out.Ext == nil {
		out.Ext = map[string]json.RawMessage{}
	}
	out.Ext[filledKey] = mark
	return out, lines, nil
}

// bare is d as an export writes it, so that importing that file draws what d draws: the options of Fill(bare(p)) are
// those of p, kubeast:plain aside. What an import wrote and would write again is taken out, what a new import would
// write and p does not have is noted in kubeast:plain, and a panel that is not of the source file is marked whole. A
// panel of the source file nobody changed goes out as the file had it (one an earlier release imported, too). d itself
// is not changed.
func bare(d *model.Dashboard) (*model.Dashboard, error) {
	if d == nil {
		return nil, nil
	}
	var source map[string]model.Panel
	read, known := false, true
	// sourcePanel is the source file's panel of this name and kind; known turns false where the source no longer imports
	sourcePanel := func(name, kind string) (model.Panel, bool) {
		if !read {
			read = true
			if d.Source != nil {
				if orig, _, err := Import(d.Source.Raw); err == nil {
					source = orig.Spec.Panels
				} else {
					known = false
				}
			}
		}
		p, ok := source[name]
		return p, ok && p.Kind == kind
	}
	changed := map[string]model.Panel{}
	for name, p := range d.Spec.Panels {
		src, inSource := sourcePanel(name, p.Kind)
		out, touched, err := p, false, error(nil)
		if inSource {
			out, touched = plainKept(out, src)
		}
		mark, filled := p.Ext[filledKey]
		_, has := optionsOf(out)[plainKey]
		var took bool
		switch {
		case filled:
			var source *model.Panel
			if inSource {
				source = &src
			}
			out, err = unfilled(out, mark, source)
			took = true
		case !known || !markable(out):
		case inSource:
			if out.Library != nil || !sameDrawn(out, src) { // a linked panel goes out unlinked anyway
				out, took, err = noted(out, out, nil)
			}
		case has:
			out, took, err = noted(out, out, nil)
		default:
			out, took, err = markedPlain(out)
		}
		if err != nil {
			return nil, err
		}
		if touched || took {
			changed[name] = out
		}
	}
	if len(changed) == 0 {
		return d, nil
	}
	c := *d
	c.Spec.Panels = make(map[string]model.Panel, len(d.Spec.Panels))
	for name, p := range d.Spec.Panels {
		if out, ok := changed[name]; ok {
			p = out
		}
		c.Spec.Panels[name] = p
	}
	return &c, nil
}

// optionsOf is the panel's options object, empty where it has none or they are not an object.
func optionsOf(p model.Panel) obj {
	o, _ := asObj(p.Options)
	if o == nil {
		o = obj{}
	}
	return o
}

// sameDrawn says whether two panels hold the same of everything a row writes into or reads: the options
// (kubeast:plain aside), the draw settings, the field defaults and the overrides.
func sameDrawn(a, b model.Panel) bool {
	drawn := func(p model.Panel) []any {
		o := optionsOf(p)
		delete(o, plainKey)
		custom := p.Ext["fieldConfig.defaults.custom"]
		if string(custom) == "{}" { // draws what a panel without the group draws; a v2 file leaves it out
			custom = nil
		}
		return []any{o, custom, p.FieldDefaults, p.Overrides}
	}
	x, errX := marshalPlain(drawn(a))
	y, errY := marshalPlain(drawn(b))
	return errX == nil && errY == nil && sameJSON(json.RawMessage(x), json.RawMessage(y))
}

// plainKept gives p back the kubeast:plain its source panel had, where the options were replaced whole (a reset, a
// pasted style).
func plainKept(p, src model.Panel) (model.Panel, bool) {
	had, ok := optionsOf(src)[plainKey]
	if _, has := optionsOf(p)[plainKey]; !ok || has || !markable(p) {
		return p, false
	}
	out, err := withOption(p, plainKey, had)
	return out, err == nil
}

// withOption is p with the option set, making the options object where there is none.
func withOption(p model.Panel, key string, value json.RawMessage) (model.Panel, error) {
	if string(p.Options) == "null" {
		p.Options = nil
	}
	raw, err := marshalPlain(p)
	if err != nil {
		return p, err
	}
	var out model.Panel
	err = json.Unmarshal(withValue(raw, []string{"options", key}, value), &out)
	return out, err
}

// markable says whether kubeast:plain can be written into the panel: its options are an object (or none) and it has
// content of its own to draw.
func markable(p model.Panel) bool {
	if p.Kind == model.Unsupported || p.Library != nil && (p.Library.Missing || p.Library.TooLarge) {
		return false
	}
	if len(p.Options) == 0 || string(p.Options) == "null" {
		return true
	}
	_, ok := asObj(p.Options)
	return ok
}

func markedPlain(p model.Panel) (model.Panel, bool, error) {
	out, err := withOption(p, plainKey, json.RawMessage(`true`))
	return out, err == nil, err
}

// noted is p with the positions a person took out (gone) and those a new import would write and was (p before an export
// took anything out of it) lacks added to its kubeast:plain.
func noted(p, was model.Panel, gone []string) (model.Panel, bool, error) {
	opts := optionsOf(p)
	all, not := plainOf(opts[plainKey])
	if all || !markable(p) {
		return p, false, nil
	}
	had := len(not)
	for _, path := range gone {
		not[path] = true
	}
	raw, err := marshalPlain(was)
	if err != nil {
		return p, false, err
	}
	for path := range rowsOf(p, opts) {
		if _, ok := valueAt(raw, pointer(path)); !ok {
			not[path] = true
		}
	}
	if len(not) == had {
		return p, false, nil
	}
	list, err := marshalPlain(sortedKeys(not))
	if err != nil {
		return p, false, err
	}
	out, err := withOption(p, plainKey, list)
	return out, err == nil, err
}

// unfilled is p without the mark and without the values of its lines that a new import of the result would write again,
// innermost first; a value an import would not write any more (its condition is off, the kind changed) stays. A panel of
// an old kind that is what source (its panel of the source file, nil: none) reads once its moved settings are undone
// goes out with its old kind and settings; a changed one goes out as the new kind, without the settings that were moved.
func unfilled(p model.Panel, mark json.RawMessage, source *model.Panel) (model.Panel, error) {
	var lines []filledLine
	_ = json.Unmarshal(mark, &lines) // a mark nothing can read is only taken out
	raw, err := marshalPlain(p)
	if err != nil {
		return p, err
	}
	written := slices.Clone(lines) // in the order written, which a move is undone against
	slices.SortStableFunc(lines, func(a, b filledLine) int { return strings.Count(b.Path, "/") - strings.Count(a.Path, "/") })
	rows := rowsOf(p, optionsOf(p))
	var gone []string
	for _, l := range lines {
		if l.Why != whyFilled {
			continue
		}
		at := pointer(l.Path)
		if len(at) == 0 {
			continue
		}
		group := string(l.Value) == "{}"
		v, ok := valueAt(raw, at)
		switch {
		case !ok:
			if !group {
				gone = append(gone, l.Path)
			}
		case sameJSON(v, l.Value) && (group || sameJSON(v, rows[l.Path])):
			raw = withValue(raw, at, nil)
		}
	}
	raw = withValue(raw, []string{"ext", filledKey}, nil)
	if ext, ok := valueAt(raw, []string{"ext"}); ok && string(ext) == "{}" {
		raw = withValue(raw, []string{"ext"}, nil)
	}
	asRead, moved, kept := unmoved(raw, written)
	if moved {
		var old model.Panel
		if err := json.Unmarshal(asRead, &old); err != nil {
			return p, err
		}
		if kept && source != nil && samePanel(old, *source) {
			return old, nil
		}
		for _, key := range append([]string{"legacyType"}, oldKeys[strOf(p.Ext["legacyType"])]...) {
			raw = withValue(raw, []string{"ext", key}, nil)
		}
		if ext, ok := valueAt(raw, []string{"ext"}); ok && string(ext) == "{}" {
			raw = withValue(raw, []string{"ext"}, nil)
		}
	}
	var out model.Panel
	if err := json.Unmarshal(raw, &out); err != nil {
		return p, err
	}
	out, _, err = noted(out, p, gone)
	return out, err
}

// samePanel says whether two panels hold the same, their titles aside.
func samePanel(a, b model.Panel) bool {
	a.Title, b.Title = "", ""
	x, errX := marshalPlain(a)
	y, errY := marshalPlain(b)
	return errX == nil && errY == nil && sameJSON(json.RawMessage(x), json.RawMessage(y))
}

// plainOf reads a kubeast:plain value.
func plainOf(raw json.RawMessage) (all bool, not map[string]bool) {
	not = map[string]bool{}
	if string(raw) == "true" {
		return true, not
	}
	var list []string
	_ = json.Unmarshal(raw, &list)
	for _, path := range list {
		not[path] = true
	}
	return false, not
}

// otherColours counts the colours of a panel's overrides and value mappings that are drawn as another colour.
func otherColours(p model.Panel) int {
	n := 0
	var walk func(v any, key string)
	walk = func(v any, key string) {
		switch x := v.(type) {
		case map[string]any:
			for k, e := range x {
				walk(e, k)
			}
		case []any:
			for _, e := range x {
				walk(e, key)
			}
		case string:
			if key == "color" || key == "fixedColor" {
				if token, exact := Token(x); !exact && !strings.EqualFold(ColorOf(token), x) {
					n++
				}
			}
		}
	}
	read := func(raw json.RawMessage, key string) {
		var v any
		if json.Unmarshal(raw, &v) == nil {
			walk(v, key)
		}
	}
	for _, o := range p.Overrides {
		// an override's fixed colour is drawn in the fixed mode only
		if c, ok := asObj(o.Set["color"]); ok && strOf(c["mode"]) == "fixed" {
			read(o.Set["color"], "color")
		}
		read(o.Set["thresholds"], "thresholds")
		read(o.Set["mappings"], "mappings")
	}
	for _, m := range p.FieldDefaults.Mappings {
		read(m, "")
	}
	return n
}

// pointer is the keys of a JSON Pointer.
func pointer(path string) []string {
	if !strings.HasPrefix(path, "/") {
		return nil
	}
	keys := strings.Split(path[1:], "/")
	for i, k := range keys {
		keys[i] = strings.ReplaceAll(strings.ReplaceAll(k, "~1", "/"), "~0", "~")
	}
	return keys
}

// member is one key of a JSON object with its value's bytes. The functions below keep the keys in the order they came,
// so a key added and taken out again leaves the object as it was.
type member struct {
	key   string
	value json.RawMessage
}

func membersOf(raw json.RawMessage) ([]member, bool) {
	dec := json.NewDecoder(bytes.NewReader(raw))
	if t, err := dec.Token(); err != nil || t != json.Delim('{') {
		return nil, false
	}
	var out []member
	for dec.More() {
		t, err := dec.Token()
		key, ok := t.(string)
		if err != nil || !ok {
			return nil, false
		}
		var v json.RawMessage
		if dec.Decode(&v) != nil {
			return nil, false
		}
		out = append(out, member{key, v})
	}
	return out, true
}

// valueAt is the value at the keys of an object.
func valueAt(raw json.RawMessage, at []string) (json.RawMessage, bool) {
	for _, key := range at {
		o, ok := asObj(raw)
		if !ok {
			return nil, false
		}
		if raw, ok = o[key]; !ok {
			return nil, false
		}
	}
	return raw, true
}

// withValue is the object with v at the keys (nil: the key taken out), making the objects on the way. It leaves raw as
// it is where a value on the way is not an object.
func withValue(raw json.RawMessage, at []string, v json.RawMessage) json.RawMessage {
	members, ok := membersOf(raw)
	if !ok {
		return raw
	}
	i := slices.IndexFunc(members, func(m member) bool { return m.key == at[0] })
	if len(at) > 1 {
		inner := json.RawMessage(`{}`)
		if i >= 0 {
			inner = members[i].value
		} else if v == nil {
			return raw
		}
		v = withValue(inner, at[1:], v)
	}
	switch {
	case v == nil && i >= 0:
		members = slices.Delete(members, i, i+1)
	case v == nil:
	case i >= 0:
		members[i].value = v
	default:
		members = append(members, member{at[0], v})
	}
	var b bytes.Buffer
	b.WriteByte('{')
	for n, m := range members {
		if n > 0 {
			b.WriteByte(',')
		}
		b.Write(mustJSON(m.key))
		b.WriteByte(':')
		b.Write(m.value)
	}
	b.WriteByte('}')
	return b.Bytes()
}
