// Package grafana imports a Grafana classic/v1 dashboard JSON into the
// dashboards model without losing anything: every key of every object it
// reads is either carried into a model field (mapped), kept in the Ext map of
// the object it came from (preserved), or left out on purpose (dropped — only
// Grafana's database id). The whole original also stays in Source.Raw. The
// Report says which, so the screen can show what will and will not be drawn.
// Export (export.go) writes a dashboard back as a classic Grafana JSON.
package grafana

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"regexp"
	"sort"
	"strings"

	"github.com/junginho0901/kubeast/services/dashboards-service-go/internal/model"
)

// MinSchemaVersion is the oldest Grafana dashboard schema imported directly:
// 16 (Grafana 5.0) moved panels to the grid. Older files are opened and saved
// once in Grafana, which upgrades them, then imported.
const MinSchemaVersion = 16

// resourceGroup prefixes the apiVersion of a dashboard Grafana serves as a resource.
const resourceGroup = "dashboard.grafana.app/"

// MaxTitleRunes is the longest title a dashboard of this service has (internal/api maxTitle holds the two equal).
const MaxTitleRunes = 100

var (
	ErrNotJSON      = errors.New("not a JSON object")
	ErrNoPanels     = errors.New("not a Grafana dashboard: no panels")
	ErrTooOld       = fmt.Errorf("dashboard schemaVersion is below %d: open it in Grafana and save it once, then export it again", MinSchemaVersion)
	ErrV2Alpha1     = errors.New("this is Grafana 12's experimental dashboard schema v2alpha1, which is not imported: open it in Grafana 13 and export it again")
	ErrV2NoEnvelope = errors.New("this is a Grafana dashboard schema v2 spec without its resource envelope: export the whole resource (apiVersion, kind, metadata, spec)")
)

// Report is what Import did with the source.
type Report struct {
	Panels      int       `json:"panels"`
	Preserved   []string  `json:"preserved"`   // paths kept in an Ext map
	Dropped     []string  `json:"dropped"`     // paths left out on purpose
	Adjusted    []Finding `json:"adjusted"`    // values changed to fit the model
	Unsupported []Finding `json:"unsupported"` // kept, but the console will not draw or run them

	// Inputs are the constants the file asked for, as ImportWith filled them in.
	Inputs []Input `json:"-"`

	accounted map[string]string // every object key read: "mapped", "preserved" or "dropped"
	untitled  bool              // the title gives no name (Untitled)
	// A schema v2 import accounts through the classic dashboard it was turned into.
	alias   []pathAlias
	classic map[string]string
}

type Finding struct {
	Path   string `json:"path"`
	Reason string `json:"reason"`
}

// Untitled says the dashboard's title has no ASCII letter or digit, or there is none, so its name is not made from
// it but is the same for every such dashboard ("imported", "imported-dashboard"): a caller that stores it gives it
// a name of its own.
func (r *Report) Untitled() bool { return r.untitled }

// Accounted reports how one source key path was handled ("" if it was not read).
func (r *Report) Accounted(path string) string {
	if how := r.accounted[path]; how != "" || r.alias == nil {
		return how
	}
	to, ok := r.toClassic(path)
	if !ok {
		return ""
	}
	return classicHow(r.classic, to)
}

type obj = map[string]json.RawMessage

// Import converts a Grafana dashboard: the classic JSON (the dashboard itself
// or an API envelope {"dashboard": {...}, "meta": {...}}), or a resource Grafana
// 12+ serves (v1 with the classic spec, or schema v2 — see v2.go).
func Import(raw []byte) (*model.Dashboard, *Report, error) {
	return ImportContext(context.Background(), raw)
}

// ImportContext is Import that stops, with ctx's error, once ctx is done: a request that was cancelled or ran out of
// time does not keep converting. Both stop with a *TooLargeError at a panel past which the library panels or schema v2
// elements written out for each reference would make the dashboard larger than a stored one may be.
func ImportContext(ctx context.Context, raw []byte) (*model.Dashboard, *Report, error) {
	return ImportWith(ctx, raw, nil)
}

// ImportWith is ImportContext that first puts a value in place of each ${NAME} of the file's constant inputs (inputs.go):
// the one sent under NAME, else the file's own default. A value sent for a name the file does not ask for is an
// *UnknownInputError. The report's Inputs say what was asked and put in.
func ImportWith(ctx context.Context, raw []byte, values map[string]string) (*model.Dashboard, *Report, error) {
	raw, inputs, err := fillInputs(raw, values)
	if err != nil {
		return nil, nil, err
	}
	d, rep, err := importFilled(ctx, raw)
	if rep != nil {
		rep.Inputs = inputs
		rep.noteInputs()
	}
	return d, rep, err
}

func importFilled(ctx context.Context, raw []byte) (*model.Dashboard, *Report, error) {
	var root obj
	if err := json.Unmarshal(raw, &root); err != nil || root == nil {
		return nil, nil, ErrNotJSON
	}
	if inner, ok := root["dashboard"]; ok {
		if err := json.Unmarshal(inner, &root); err != nil || root == nil {
			return nil, nil, ErrNotJSON
		}
		raw = inner
	}
	// Grafana 12 and later serve a dashboard as a Kubernetes-style resource:
	// apiVersion dashboard.grafana.app/<version>, metadata and spec. In
	// v0alpha1, v1beta1 and v1 the spec is the classic dashboard; v2alpha1,
	// v2beta1 and v2 hold the new schema (Grafana 13's default export).
	var envelope obj
	if av := strOf(root["apiVersion"]); strings.HasPrefix(av, resourceGroup) {
		switch version := strings.TrimPrefix(av, resourceGroup); {
		case version == "v2" || version == "v2beta1":
			return importV2(ctx, root, raw, version == "v2beta1")
		case strings.HasPrefix(version, "v2"):
			return nil, nil, ErrV2Alpha1
		}
		var spec obj
		if err := json.Unmarshal(root["spec"], &spec); err != nil || spec == nil {
			return nil, nil, ErrNoPanels
		}
		envelope, root = root, spec
	}
	sv := intOf(root["schemaVersion"])
	if sv > 0 && sv < MinSchemaVersion {
		return nil, nil, ErrTooOld
	}
	if _, ok := root["panels"]; !ok {
		switch {
		case root["elements"] != nil:
			return nil, nil, ErrV2NoEnvelope
		case root["rows"] != nil:
			return nil, nil, ErrTooOld // pre-grid layout without a schemaVersion
		}
		return nil, nil, ErrNoPanels
	}

	im := newImporter(ctx)
	im.library = libraryDefinitions(root["__elements"])
	d := im.dashboard(root)
	if im.err != nil {
		return nil, nil, im.err
	}
	uid := strOf(root["uid"])
	if envelope != nil {
		// The envelope is the Grafana instance's record of the dashboard (its
		// name, resource version, who changed it); source.raw keeps all of it.
		for k := range envelope {
			if k == "spec" {
				im.mark(k, "mapped")
				continue
			}
			im.mark(k, "dropped")
			im.rep.Dropped = append(im.rep.Dropped, k)
		}
		if uid == "" {
			var meta obj
			_ = json.Unmarshal(envelope["metadata"], &meta)
			uid = strOf(meta["name"])
		}
	}
	var compact bytes.Buffer
	if err := json.Compact(&compact, raw); err == nil {
		raw = compact.Bytes()
	}
	d.Source = &model.Source{Kind: model.SourceGrafanaV1, SchemaVersion: sv, UID: uid, Raw: json.RawMessage(raw)}
	sort.Strings(im.rep.Preserved)
	sort.Strings(im.rep.Dropped)
	return d, im.rep, nil
}

type importer struct {
	rep     *Report
	dsVars  map[string]string // data source variable name → store
	names   map[string]bool   // panel names taken
	next    map[string]int    // a panel name's base → the number its last panel took (0: the base itself)
	library map[string]obj    // library panel uid → its definition, from __elements
	ctx     context.Context
	err     error                  // why the import stopped: ctx's error, or a *TooLargeError
	written int                    // the bytes of the library panel definitions written out, once per reference
	read    []readQuery            // the panels' and query variables' queries, for textboxRegexUses
	hints   map[string]*layoutHint // what rows and panels also were in a v2 file, by classic path (nil for a classic file)
}

// TooLargeError is an import whose library panels (or schema v2 elements), written out once for each panel that
// places them, would hold more than Max bytes, what a stored dashboard may hold (model.MaxStoredBytes): the import
// stopped once they had come to Bytes. With Inputs it is the strings a file's constants are written into (inputs.go).
type TooLargeError struct {
	Bytes, Max int
	Inputs     bool
	// Paths: the report's paths of a schema v2 layout would hold more than Max bytes (v2.go).
	Paths bool
}

func (e *TooLargeError) Error() string {
	if e.Paths {
		return fmt.Sprintf("its layout nests so that the paths naming its items come to more than %d bytes", e.Max)
	}
	if e.Inputs {
		return fmt.Sprintf("its constant inputs, filled in at every ${NAME}, come to more than %d bytes", e.Max)
	}
	return fmt.Sprintf("its library panels or elements, written out once for each panel that places them, come to more than %d bytes", e.Max)
}

// objSize is about the length of o as JSON: its keys and its raw values.
func objSize(o obj) int {
	n := 2
	for k, v := range o {
		n += len(k) + len(v) + 4
	}
	return n
}

// wrote counts a definition written out once more; past model.MaxStoredBytes the import stops with a *TooLargeError.
func (im *importer) wrote(n int) {
	im.written += n
	if im.err == nil && im.written > model.MaxStoredBytes {
		im.err = &TooLargeError{Bytes: im.written, Max: model.MaxStoredBytes}
	}
}

func newImporter(ctx context.Context) *importer {
	return &importer{rep: &Report{accounted: map[string]string{}}, dsVars: map[string]string{}, names: map[string]bool{},
		next: map[string]int{}, ctx: ctx}
}

// stopped says whether the import is to stop, its context being done; the reason is kept in err.
func (im *importer) stopped() bool {
	if im.err == nil && im.ctx != nil {
		im.err = im.ctx.Err()
	}
	return im.err != nil
}

var dashboardKeys = keys("uid", "id", "title", "tags", "description", "timezone", "graphTooltip", "time", "refresh",
	"templating", "annotations", "links", "panels", "schemaVersion", "weekStart", "fiscalYearStartMonth", carryAuto, carryQuestions)

func (im *importer) dashboard(root obj) *model.Dashboard {
	d := &model.Dashboard{APIVersion: model.APIVersion, Kind: model.Kind}
	// id and version are the database id and save counter of the Grafana it came from.
	d.Spec.Ext = im.split(root, dashboardKeys, "", map[string]bool{"id": true, "version": true})
	d.Metadata.Title = strOf(root["title"])
	im.rep.untitled = nonSlug.ReplaceAllString(strings.ToLower(d.Metadata.Title), "") == ""
	if d.Metadata.Title == "" {
		d.Metadata.Title = "Imported dashboard"
	}
	// a title is at most 100 characters here (the API's maxTitle); Grafana's is longer: cut at a letter, never inside one, and say so
	if r := []rune(d.Metadata.Title); len(r) > MaxTitleRunes {
		d.Metadata.Title = string(r[:MaxTitleRunes])
		im.adjusted("title", fmt.Sprintf("is longer than %d characters, so it is cut to its first %d", MaxTitleRunes, MaxTitleRunes))
	}
	d.Metadata.Name = slug(d.Metadata.Title)
	d.Metadata.Description = strOf(root["description"])
	_ = json.Unmarshal(root["tags"], &d.Metadata.Tags)
	d.Metadata.Scope.Cluster = "*"

	// "" is not "browser": Grafana reads it as the viewer's default (the
	// organisation's or user's preference), so it stays empty.
	d.Spec.Timezone = strOf(root["timezone"])
	d.Spec.CursorSync = map[int]string{0: model.CursorSyncNone, 1: model.CursorSyncShared, 2: model.CursorSyncSharedTooltip}[intOf(root["graphTooltip"])]
	d.Spec.Time = model.TimeRange{From: "now-6h", To: "now"}
	if t, ok := asObj(root["time"]); ok {
		if v := strOf(t["from"]); v != "" {
			d.Spec.Time.From = v
		}
		if v := strOf(t["to"]); v != "" {
			d.Spec.Time.To = v
		}
		for k := range t {
			if k != "from" && k != "to" {
				d.Spec.Ext["time."+k] = t[k]
				im.mark("time."+k, "preserved")
			} else {
				im.mark("time."+k, "mapped")
			}
		}
	}
	d.Spec.Refresh = im.refresh(strOf(root["refresh"]), d.Spec.Ext)
	im.timePicker(root, d)

	if tpl, ok := asObj(root["templating"]); ok {
		im.mark("templating.list", "mapped")
		var list []json.RawMessage
		_ = json.Unmarshal(tpl["list"], &list)
		// Data source variables first, so queries that name them resolve.
		for _, raw := range list {
			if v, ok := asObj(raw); ok && strOf(v["type"]) == "datasource" {
				im.dsVars[strOf(v["name"])] = storeOfType(strOf(v["query"]))
			}
		}
		for i, raw := range list {
			if v, ok := asObj(raw); ok {
				d.Spec.Variables = append(d.Spec.Variables, im.variable(v, fmt.Sprintf("templating.list[%d]", i)))
			}
		}
		for k := range tpl {
			if k != "list" {
				d.Spec.Ext["templating."+k] = tpl[k]
				im.mark("templating."+k, "preserved")
			}
		}
	}

	d.Spec.Questions = carriedQuestions(root[carryQuestions])
	d.Spec.Panels = map[string]model.Panel{}
	var panels []json.RawMessage
	_ = json.Unmarshal(root["panels"], &panels)
	im.panels(panels, d)
	if len(d.Spec.Layout.Items) > 0 {
		d.Spec.Layout.Auto = carriedAuto(root[carryAuto])
		if h := im.hints[rootHint]; h != nil {
			d.Spec.Layout.Auto = h.auto
		}
	}

	if ann, ok := asObj(root["annotations"]); ok {
		var list []json.RawMessage
		_ = json.Unmarshal(ann["list"], &list)
		im.mark("annotations.list", "mapped")
		for i, raw := range list {
			if a, ok := asObj(raw); ok {
				if an, keep := im.annotation(a, fmt.Sprintf("annotations.list[%d]", i)); keep {
					d.Spec.Annotations = append(d.Spec.Annotations, an)
				}
			}
		}
		for k := range ann {
			if k != "list" {
				d.Spec.Ext["annotations."+k] = ann[k]
				im.mark("annotations."+k, "preserved")
			}
		}
	}

	var links []json.RawMessage
	_ = json.Unmarshal(root["links"], &links)
	for i, raw := range links {
		path := fmt.Sprintf("links[%d]", i)
		l, ok := asObj(raw)
		if !ok {
			continue
		}
		if strOf(l["type"]) == model.LinkDashboards {
			// A link to the dashboards that carry its tags: the console lists them from its own dashboard list.
			ext := im.split(l, keys("title", "type", "tags", "asDropdown", "targetBlank", "keepTime", "includeVars"), path, keys("oneClick"))
			for k, v := range ext {
				d.Spec.Ext[path+"."+k] = v
			}
			var tags []string
			_ = json.Unmarshal(l["tags"], &tags)
			d.Spec.Links = append(d.Spec.Links, model.Link{Title: strOf(l["title"]), Type: model.LinkDashboards, Tags: tags, AsDropdown: boolOf(l["asDropdown"]),
				NewTab: boolOf(l["targetBlank"]), KeepTime: boolOf(l["keepTime"]), IncludeVars: boolOf(l["includeVars"])})
			continue
		}
		// a dashboard link has no One click in Grafana (v13.3): the key is dropped and reported, not kept in silence
		ext := im.split(l, keys("title", "url", "targetBlank", "type", "keepTime", "includeVars"), path, keys("oneClick"))
		for k, v := range ext {
			d.Spec.Ext[path+"."+k] = v
		}
		d.Spec.Links = append(d.Spec.Links, model.Link{Title: strOf(l["title"]), URL: strOf(l["url"]), NewTab: boolOf(l["targetBlank"]), KeepTime: boolOf(l["keepTime"]), IncludeVars: boolOf(l["includeVars"])})
	}
	if len(d.Spec.Ext) == 0 {
		d.Spec.Ext = nil
	}
	im.textboxRegexUses(d.Spec.Variables)
	return d
}

// timePicker reads the settings the model has fields for: the week start, the fiscal year's first month, the now
// delay and the hidden picker. The rest of the time picker (its refresh intervals, quick ranges) stays in ext; a value
// the model would refuse is kept there as it came and the field is left at its default.
func (im *importer) timePicker(root obj, d *model.Dashboard) {
	if ws := strings.ToLower(strOf(root["weekStart"])); ws != "" {
		if ws == "saturday" || ws == "sunday" || ws == "monday" {
			d.Spec.WeekStart = ws
		} else {
			d.Spec.Ext["weekStart"] = root["weekStart"]
			im.adjusted("weekStart", fmt.Sprintf("%q is not saturday, sunday or monday; the week starts on the default (original kept)", ws))
		}
	}
	if m := intOf(root["fiscalYearStartMonth"]); m >= 0 && m <= 11 {
		d.Spec.FiscalYearStartMonth = m
	} else {
		d.Spec.Ext["fiscalYearStartMonth"] = root["fiscalYearStartMonth"]
		im.adjusted("fiscalYearStartMonth", fmt.Sprintf("%d is not a month from 0 to 11; the fiscal year starts in January (original kept)", m))
	}
	tp, ok := asObj(root["timepicker"])
	if !ok {
		return
	}
	rest := obj{}
	for k, v := range tp {
		rest[k] = v
	}
	if boolOf(tp["hidden"]) {
		d.Spec.HideTimePicker = true
	}
	delete(rest, "hidden")
	if nd := strOf(tp["nowDelay"]); nd != "" {
		if secs, ok := model.RefreshSeconds(nd); ok && secs <= 3600 {
			d.Spec.NowDelay = nd
			delete(rest, "nowDelay")
		} else {
			im.adjusted("timepicker.nowDelay", fmt.Sprintf("%q is not a delay of at most 1h; no delay is applied (original kept)", nd))
		}
	}
	if len(rest) > 0 {
		d.Spec.Ext["timepicker"] = mustJSON(rest)
		return
	}
	// everything the time picker held is a field now: it is mapped, not kept
	delete(d.Spec.Ext, "timepicker")
	im.mark("timepicker", "mapped")
	kept := im.rep.Preserved[:0]
	for _, p := range im.rep.Preserved {
		if p != "timepicker" {
			kept = append(kept, p)
		}
	}
	im.rep.Preserved = kept
}

func (im *importer) refresh(r string, ext obj) string {
	if r == "" {
		return ""
	}
	if r == model.RefreshAuto {
		return r
	}
	secs, ok := model.RefreshSeconds(r)
	if !ok {
		ext["refresh"] = mustJSON(r)
		im.adjusted("refresh", fmt.Sprintf("%q is not a refresh interval; auto refresh is off (original kept)", r))
		return ""
	}
	if secs < model.MinRefreshSeconds {
		ext["refresh"] = mustJSON(r)
		im.adjusted("refresh", fmt.Sprintf("%s raised to %ds, the shortest refresh (original kept)", r, model.MinRefreshSeconds))
	}
	return refreshFrom(r)
}

// refreshFrom is the refresh the import reads of Grafana's: off for one that is not an interval, the shortest refresh
// for a shorter one.
func refreshFrom(r string) string {
	if r == model.RefreshAuto {
		return r
	}
	secs, ok := model.RefreshSeconds(r)
	switch {
	case r == "" || !ok:
		return ""
	case secs < model.MinRefreshSeconds:
		return fmt.Sprintf("%ds", model.MinRefreshSeconds)
	}
	return r
}

// ---- panels and layout ----

func (im *importer) panels(list []json.RawMessage, d *model.Dashboard) {
	var row *model.LayoutRow // the open (expanded) row panels after it belong to
	for i, raw := range list {
		if im.stopped() {
			return
		}
		path := fmt.Sprintf("panels[%d]", i)
		p, ok := asObj(raw)
		if !ok {
			continue
		}
		if strOf(p["type"]) == "row" {
			r := im.row(p, path, d)
			applyRowHint(&r, im.hints[path])
			d.Spec.Layout.Rows = append(d.Spec.Layout.Rows, r)
			row = &d.Spec.Layout.Rows[len(d.Spec.Layout.Rows)-1]
			if r.Collapsed {
				row = nil // a folded row holds its panels inside it
			}
			continue
		}
		name, panel, item := im.panel(p, path)
		if h := im.hints[path]; h != nil {
			panel.Show = h.show
		}
		d.Spec.Panels[name] = panel
		if row != nil {
			row.Items = append(row.Items, item)
		} else {
			d.Spec.Layout.Items = append(d.Spec.Layout.Items, item)
		}
	}
}

var rowKeys = keys("type", "title", "collapsed", "gridPos", "panels", "repeat", carryTab, carryAuto, carryShow, carryVars, carryQuestions)

func (im *importer) row(p obj, path string, d *model.Dashboard) model.LayoutRow {
	r := model.LayoutRow{Title: strOf(p["title"]), Collapsed: boolOf(p["collapsed"]), Repeat: strOf(p["repeat"]),
		Tab: boolOf(p[carryTab]), Auto: carriedAuto(p[carryAuto]), Show: carriedShow(p[carryShow]), Variables: carriedVars(p[carryVars]), Questions: carriedQuestions(p[carryQuestions])}
	if ext := im.split(p, rowKeys, path, nil); len(ext) > 0 {
		r.Ext = ext
	}
	if g, ok := asObj(p["gridPos"]); ok {
		r.Y = intOf(g["y"])
	}
	var inner []json.RawMessage
	_ = json.Unmarshal(p["panels"], &inner)
	for j, raw := range inner {
		if im.stopped() {
			break
		}
		if ip, ok := asObj(raw); ok {
			inner := fmt.Sprintf("%s.panels[%d]", path, j)
			name, panel, item := im.panel(ip, inner)
			if h := im.hints[inner]; h != nil {
				panel.Show = h.show
			}
			d.Spec.Panels[name] = panel
			r.Items = append(r.Items, item)
		}
	}
	return r
}

var panelKeys = keys("id", "type", "title", "description", "gridPos", "targets", "datasource", "fieldConfig", "options",
	"transformations", "repeat", "repeatDirection", "maxPerRow", "libraryPanel", carryShow)

// legacyKinds are old Grafana panel types and the core panel Grafana itself
// migrates them to when a dashboard loads.
var legacyKinds = map[string]string{
	"graph": "timeseries", "singlestat": "stat", "table-old": "table",
	"grafana-singlestat-panel": "stat", "grafana-piechart-panel": "piechart", "grafana-worldmap-panel": "geomap",
}

func (im *importer) panel(p obj, path string) (string, model.Panel, model.LayoutItem) {
	im.rep.Panels++
	stub := p
	def, inline := im.definition(p)
	var accounted map[string]string
	var preserved int
	if inline {
		im.wrote(objSize(def))
		p = inlined(stub, def)
		accounted, preserved = im.rep.accounted, len(im.rep.Preserved)
		im.rep.accounted = map[string]string{}
	}
	out := model.Panel{Title: strOf(p["title"]), Description: strOf(p["description"])}
	out.Ext = im.split(p, panelKeys, path, nil)
	if raw, ok := p["datasource"]; ok && string(raw) != "null" {
		out.Ext["datasource"] = raw // the instance reference, kept for a later export
	}

	typ := strOf(p["type"])
	switch {
	case model.PanelKinds[typ] && typ != model.Unsupported:
		out.Kind = typ
		if model.NotDrawnKinds[typ] {
			im.unsupported(path, fmt.Sprintf("%s panels are kept but not drawn yet", typ))
		}
	case legacyKinds[typ] != "":
		out.Kind = legacyKinds[typ]
		out.Ext["legacyType"] = mustJSON(typ)
		im.adjusted(path+".type", fmt.Sprintf("%s is drawn as %s, as Grafana migrates it; its old settings are kept", typ, out.Kind))
	case p["libraryPanel"] != nil && (typ == "" || typ == libraryPanelRef):
		out.Kind = model.Unsupported
		if typ != "" {
			out.Ext["pluginType"] = mustJSON(typ)
		}
		im.unsupported(path, "library panel whose definition is not in this file: Grafana adds it under __elements when it exports the dashboard for sharing externally")
	default:
		out.Kind = model.Unsupported
		out.Ext["pluginType"] = mustJSON(typ)
		im.unsupported(path, fmt.Sprintf("Grafana plugin panel %q is kept but not drawn", typ))
	}
	if raw, ok := p["libraryPanel"]; ok {
		out.Ext["libraryPanel"] = raw
	}

	panelStore, _ := im.storeOf(p["datasource"], path+".datasource")
	var targets []json.RawMessage
	_ = json.Unmarshal(p["targets"], &targets)
	var queryPaths []string
	for j, raw := range targets {
		if t, ok := asObj(raw); ok {
			qp := fmt.Sprintf("%s.targets[%d]", path, j)
			out.Queries = append(out.Queries, im.query(t, qp, panelStore))
			queryPaths = append(queryPaths, qp)
		}
	}
	im.nameQueries(out.Queries, queryPaths)

	if fc, ok := asObj(p["fieldConfig"]); ok {
		im.fieldConfig(fc, path+".fieldConfig", &out)
	}
	if raw, ok := p["options"]; ok && string(raw) != "null" {
		out.Options = raw
	}
	var transforms []json.RawMessage
	_ = json.Unmarshal(p["transformations"], &transforms)
	for j, raw := range transforms {
		if t, ok := asObj(raw); ok {
			out.Transforms = append(out.Transforms, im.transform(t, fmt.Sprintf("%s.transformations[%d]", path, j)))
		}
	}
	if v := strOf(p["repeat"]); v != "" {
		out.Repeat = &model.Repeat{Variable: v, Direction: strOf(p["repeatDirection"]), MaxPerRow: intOf(p["maxPerRow"])}
	}

	out.Show = carriedShow(p[carryShow])

	item := model.LayoutItem{W: 12, H: 8}
	if g, ok := asObj(p["gridPos"]); ok {
		item.X, item.Y, item.W, item.H = intOf(g["x"]), intOf(g["y"]), intOf(g["w"]), intOf(g["h"])
		if item.W < 1 {
			item.W = 12
		}
		if item.H < 1 {
			item.H = 8
		}
	}
	if inline {
		// The definition is kept whole in __elements: only the reference's
		// own keys are accounted, under its path.
		im.rep.accounted, im.rep.Preserved = accounted, im.rep.Preserved[:preserved]
		out.Ext["libraryPanelStub"] = mustJSON(im.accountStub(stub, path))
		lp, _ := asObj(stub["libraryPanel"])
		im.adjusted(path, fmt.Sprintf("library panel %q (%s) drawn from its definition in __elements, as Grafana draws it; it goes out again as the reference",
			strOf(lp["name"]), strOf(lp["uid"])))
	}
	if len(out.Ext) == 0 {
		out.Ext = nil
	}
	item.Panel = im.panelName(p, out.Title)
	return item.Panel, out, item
}

// libraryPanelRef is the type Grafana 13 saves a library panel reference with
// (transformSceneToSaveModel vizPanelToPanel, v13.3.0).
const libraryPanelRef = "library-panel-ref"

// libraryDefinitions reads the library panel definitions that Grafana's
// export for sharing externally puts in __elements (makeExportableV1,
// v13.3.0): {uid: {name, uid, kind: 1, model}} → uid → model.
func libraryDefinitions(raw json.RawMessage) map[string]obj {
	var els map[string]json.RawMessage
	if json.Unmarshal(raw, &els) != nil {
		return nil // absent, or the empty list some exports write
	}
	out := map[string]obj{}
	for key, e := range els {
		el, ok := asObj(e)
		if !ok || (el["kind"] != nil && intOf(el["kind"]) != 1) {
			continue
		}
		m, ok := asObj(el["model"])
		if !ok {
			continue
		}
		uid := strOf(el["uid"])
		if uid == "" {
			uid = key
		}
		out[uid] = m
	}
	return out
}

// definition finds the definition of a library panel reference in the file.
func (im *importer) definition(p obj) (obj, bool) {
	lp, ok := asObj(p["libraryPanel"])
	if !ok || strOf(lp["uid"]) == "" {
		return nil, false
	}
	def, ok := im.library[strOf(lp["uid"])]
	return def, ok
}

// inlined is the panel Grafana draws for a library panel reference
// (LibraryPanelBehavior, transformSaveModelToScene, v13.3.0): the definition
// without its id and gridPos, at the reference's id and gridPos, under the
// reference's title when it has one.
func inlined(stub, def obj) obj {
	p := obj{}
	for k, v := range def {
		if k != "id" && k != "gridPos" && k != "libraryPanel" {
			p[k] = v
		}
	}
	for _, k := range []string{"id", "gridPos", "title"} {
		if v, ok := stub[k]; ok {
			p[k] = v
		}
	}
	return p
}

// accountStub accounts a library panel reference's keys and returns the ones
// an export writes back as they came (all but id and gridPos).
func (im *importer) accountStub(stub obj, path string) obj {
	kept := obj{}
	for k, v := range stub {
		switch k {
		case "id", "gridPos":
			im.mark(join(path, k), "mapped")
		default:
			kept[k] = v
			im.mark(join(path, k), "preserved")
			im.rep.Preserved = append(im.rep.Preserved, join(path, k))
		}
	}
	return kept
}

func (im *importer) panelName(p obj, title string) string {
	base := ""
	if id := intOf(p["id"]); id > 0 {
		base = fmt.Sprintf("p%d", id)
	} else if s := slug(title); s != "imported" {
		base = s
	} else {
		base = "panel"
	}
	// The first free of base, base-2, base-3 …: the names taken only grow, so every one up to the name a base's last
	// panel took stays taken and its next panel starts there (two tries a panel, not one per panel before it).
	if im.next == nil {
		im.next = map[string]int{} // the exporter's namer (export.go) makes the importer bare
	}
	n := im.next[base] // 0: base itself
	name := base
	if n > 0 {
		name = fmt.Sprintf("%s-%d", base, n)
	}
	for im.names[name] {
		n = max(n+1, 2)
		name = fmt.Sprintf("%s-%d", base, n)
	}
	im.next[base] = n
	im.names[name] = true
	return name
}

var (
	targetKeys = keys("refId", "expr", "query", "legendFormat", "instant", "interval", "hide", "datasource")
	// a Prometheus target's exemplar: true is the model's exemplar field, read from there and not kept in ext as well
	exemplarTargetKeys = keys("refId", "expr", "query", "legendFormat", "instant", "interval", "hide", "datasource", "exemplar")
)

func (im *importer) query(t obj, path, panelStore string) model.Query {
	store := panelStore
	ds, named := t["datasource"]
	named = named && string(ds) != "null"
	if named {
		if s, known := im.storeOf(ds, path+".datasource"); known {
			store = s
		}
	}
	known := targetKeys
	// exemplar: false, or on a target of another store, stays in ext as it came: the field holds an exemplar that is on
	exemplar := store == model.StorePrometheus && string(bytes.TrimSpace(t["exemplar"])) == "true"
	if exemplar {
		known = exemplarTargetKeys
	}
	q := model.Query{RefID: strOf(t["refId"]), Legend: strOf(t["legendFormat"]), Instant: boolOf(t["instant"]), Exemplar: exemplar, MinStep: strOf(t["interval"]), Hide: boolOf(t["hide"])}
	q.Ext = im.split(t, known, path, nil)
	if named {
		q.Ext["datasource"] = ds
	}
	q.Store = store
	if store == model.StoreVictoriaLogs {
		// the plugin's queryType (kept in ext) says the read: stats one time, statsRange a series, instant raw lines (the reverse of Loki)
		qt := strOf(t["queryType"])
		q.Instant = qt == "stats"
		if qt == "hits" {
			im.unsupported(path, "VictoriaLogs hits query is kept but not run")
		}
	}
	switch store {
	case model.StoreTempo:
		q.Expr = strOf(t["query"]) // TraceQL
		if raw, ok := t["expr"]; ok {
			q.Ext["expr"] = raw
		}
	default:
		q.Expr = strOf(t["expr"])
		if raw, ok := t["query"]; ok {
			q.Ext["query"] = raw
		}
		im.read = append(im.read, readQuery{path: path + ".expr", expr: q.Expr, store: store})
	}
	if store == "" {
		im.unsupported(path, "data source the console has no store for; the query is kept but not run")
	}
	if len(q.Ext) == 0 {
		q.Ext = nil
	}
	return q
}

var fieldConfigKeys = keys("defaults", "overrides")
var defaultsKeys = keys("unit", "min", "max", "decimals", "displayName", "color", "thresholds", "mappings", "noValue", "links")

func (im *importer) fieldConfig(fc obj, path string, out *model.Panel) {
	for k, v := range im.split(fc, fieldConfigKeys, path, nil) {
		out.Ext["fieldConfig."+k] = v
	}
	if def, ok := asObj(fc["defaults"]); ok {
		dp := path + ".defaults"
		for k, v := range im.split(def, defaultsKeys, dp, nil) {
			out.Ext["fieldConfig.defaults."+k] = v // custom (per-visualization options) lands here
		}
		f := &out.FieldDefaults
		f.Unit, f.DisplayName, f.NoValue = strOf(def["unit"]), strOf(def["displayName"]), strOf(def["noValue"])
		im.unit(f.Unit, dp+".unit")
		f.Min, f.Max = floatPtr(def["min"]), floatPtr(def["max"])
		if v := floatPtr(def["decimals"]); v != nil {
			n := int(*v)
			f.Decimals = &n
		}
		_ = json.Unmarshal(def["mappings"], &f.Mappings)
		var links []obj
		_ = json.Unmarshal(def["links"], &links)
		oneClick := -1
		for i, l := range links {
			one := boolOf(l["oneClick"])
			if one && oneClick >= 0 {
				// a panel has one One click link: the first stays on, the others are written off
				one = false
				im.adjusted(fmt.Sprintf("%s.links[%d].oneClick", dp, i), fmt.Sprintf("a panel has one One click link, and links[%d] is already one; this one is off", oneClick))
			} else if one {
				oneClick = i
			}
			f.Links = append(f.Links, model.Link{Title: strOf(l["title"]), URL: strOf(l["url"]), NewTab: boolOf(l["targetBlank"]), OneClick: one})
		}
		if c, ok := asObj(def["color"]); ok {
			f.Color = colorFrom(c)
			if fixed := strOf(c["fixedColor"]); fixed != "" {
				if _, exact := Token(fixed); !exact {
					out.Ext["fieldConfig.defaults.color"] = def["color"]
					im.adjusted(dp+".color.fixedColor", fmt.Sprintf("%s drawn as the theme colour %s (original kept)", fixed, f.Color.Token))
				}
			}
			if !onlyKeys(c, "mode", "fixedColor") {
				out.Ext["fieldConfig.defaults.color"] = def["color"] // seriesBy and the like, kept with the colour
			}
		}
		if th, ok := asObj(def["thresholds"]); ok {
			if mode := strOf(th["mode"]); mode != "percentage" && mode != "absolute" {
				if mode != "" {
					out.Ext["fieldConfig.defaults.thresholds.mode"] = th["mode"]
				}
				im.adjusted(dp+".thresholds.mode", fmt.Sprintf("mode %q read as absolute, as Grafana draws it", mode))
			}
			var steps []obj
			_ = json.Unmarshal(th["steps"], &steps)
			changed := false
			whole := !onlyKeys(th, "mode", "steps")
			for _, s := range steps {
				whole = whole || !onlyKeys(s, "color", "value")
				_, exact := Token(strOf(s["color"]))
				changed = changed || !exact
			}
			if changed {
				out.Ext["fieldConfig.defaults.thresholds"] = def["thresholds"]
				im.adjusted(dp+".thresholds", "threshold colours drawn as the nearest theme colours (original kept)")
			} else if whole {
				out.Ext["fieldConfig.defaults.thresholds"] = def["thresholds"] // keys beyond mode, steps, color and value
			}
			f.Thresholds = thresholdsFrom(th)
		}
	}
	var overrides []obj
	_ = json.Unmarshal(fc["overrides"], &overrides)
	for i, o := range overrides {
		op := fmt.Sprintf("%s.overrides[%d]", path, i)
		im.markObj(o, op, keys("matcher", "properties"))
		var m obj
		_ = json.Unmarshal(o["matcher"], &m)
		kind := map[string]string{"byName": model.MatchByName, "byNames": model.MatchByNames, "byRegexp": model.MatchByRegexp, "byType": model.MatchByType,
			"byFrameRefID": model.MatchByRefID, "byValue": model.MatchByValue}[strOf(m["id"])]
		if kind == "" {
			out.Ext[fmt.Sprintf("fieldConfig.overrides[%d]", i)] = mustJSON(o)
			im.unsupported(op, fmt.Sprintf("override matcher %q is kept but not applied", strOf(m["id"])))
			continue
		}
		ov := model.Override{Matcher: model.Matcher{Kind: kind, Value: m["options"]}, Set: obj{}}
		var props []obj
		_ = json.Unmarshal(o["properties"], &props)
		for _, pr := range props {
			if id := strOf(pr["id"]); id != "" {
				ov.Set[id] = pr["value"]
				if id == "unit" {
					im.unit(strOf(pr["value"]), op+".unit")
				}
			}
		}
		out.Overrides = append(out.Overrides, ov)
	}
}

// drawnUnits are the units the console converts (frontend `format.ts` UNITS); another is written after the number.
var drawnUnits = keys("", "none", "string", "short", "percent", "percentunit", "bytes", "decbytes", "bits", "decbits", "kbytes", "mbytes",
	"gbytes", "tbytes", "deckbytes", "decmbytes", "decgbytes", "bps", "Bps", "binBps", "binbps", "reqps", "rps", "wps", "iops",
	"ops", "cps", "pps", "eps", "locale", "s", "ms", "µs", "ns", "m", "h", "d", "hertz", "celsius", "bool", "bool_yes_no", "bool_on_off")

func (im *importer) unit(u, path string) {
	if drawnUnits[u] || strings.HasPrefix(u, "suffix:") || strings.HasPrefix(u, "prefix:") || strings.HasPrefix(u, "si:") || strings.HasPrefix(u, "count:") {
		return
	}
	im.unsupported(path, fmt.Sprintf("unit %q is not converted: the number is shown with its name after it", u))
}

// colorFrom is the colour the import reads of a field's colour object: its mode and the theme colour of its fixed
// colour, the nearest one when no theme colour is that colour.
func colorFrom(c obj) *model.Color {
	out := &model.Color{Mode: strOf(c["mode"])}
	if fixed := strOf(c["fixedColor"]); fixed != "" {
		out.Token, _ = Token(fixed)
	}
	return out
}

// thresholdsFrom is the thresholds the import reads of a field's thresholds object: every mode but percentage read as
// absolute, as Grafana draws it (thresholds.ts, v13.3.0), and each step's colour the nearest theme colour (neutral for
// none).
func thresholdsFrom(th obj) *model.Thresholds {
	t := &model.Thresholds{Mode: strOf(th["mode"])}
	if t.Mode != "percentage" {
		t.Mode = "absolute"
	}
	var steps []obj
	_ = json.Unmarshal(th["steps"], &steps)
	for _, s := range steps {
		token, _ := Token(strOf(s["color"]))
		if token == "" {
			token = "neutral"
		}
		t.Steps = append(t.Steps, model.ThresholdStep{Value: floatPtr(s["value"]), Color: token})
	}
	return t
}

// runTransforms are the transformations the console runs in the browser (frontend
// `transforms/index.ts` OPS holds the same ids); the rest are kept on the panel and reported.
var runTransforms = keys("reduce", "organize", "merge", "joinByField", "seriesToColumns", "ensureColumns", "filterFieldsByName",
	"filterByRefId", "filterByValue", "limit", "groupBy", "calculateField", "renameByRegex", "sortBy", "labelsToFields",
	"seriesToRows", "concatenate", "convertFieldType", "extractFields", "histogram", "transpose", "partitionByValues",
	"formatString", "noop", "order", "rename", "formatTime", "groupingToMatrix", "rowsToFields", "joinByLabels", "regression", "timeSeriesTable", "prepareTimeSeries",
	"smoothing", "groupToNestedTable", "heatmap", "configFromData", "fieldLookup", "spatial")

func (im *importer) transform(t obj, path string) model.Transform {
	out := model.Transform{ID: strOf(t["id"]), Options: t["options"], Disabled: boolOf(t["disabled"])}
	out.Ext = im.split(t, keys("id", "options", "disabled"), path, nil)
	if len(out.Ext) == 0 {
		out.Ext = nil
	}
	if !runTransforms[out.ID] {
		im.unsupported(path, fmt.Sprintf("transformation %q is kept but not run yet", out.ID))
	}
	return out
}

// ---- variables ----

var variableKeys = keys("name", "label", "type", "datasource", "query", "definition", "regex", "sort", "refresh", "options",
	"multi", "includeAll", "allValue", "current", "hide")

var (
	reLabelValues = regexp.MustCompile(`^\s*label_values\(\s*(?:(.+?)\s*,\s*)?([A-Za-z_][A-Za-z0-9_]*)\s*\)\s*$`)
	reLabelNames  = regexp.MustCompile(`^\s*label_names\(\s*(.*?)\s*\)\s*$`)
	reMetrics     = regexp.MustCompile(`^\s*metrics\(\s*(.*?)\s*\)\s*$`)
	reQueryResult = regexp.MustCompile(`^\s*query_result\(\s*(.+)\s*\)\s*$`)
)

func (im *importer) variable(v obj, path string) model.Variable {
	out := model.Variable{Name: strOf(v["name"]), Label: strOf(v["label"]), Regex: strOf(v["regex"]), Sort: intOf(v["sort"]),
		Multi: boolOf(v["multi"]), IncludeAll: boolOf(v["includeAll"]), AllValue: strOf(v["allValue"]), Hide: intOf(v["hide"])}
	out.Ext = im.split(v, variableKeys, path, nil)
	if raw, ok := v["current"]; ok && string(raw) != "null" {
		out.Current = raw
	}
	out.Refresh = map[int]string{1: model.RefreshOnLoad, 2: model.RefreshOnTimeRange}[intOf(v["refresh"])]
	var opts []obj
	_ = json.Unmarshal(v["options"], &opts)
	for _, o := range opts {
		out.Options = append(out.Options, model.VariableOption{Text: textOf(o["text"]), Value: textOf(o["value"])})
	}
	queryText := strOf(v["query"])
	if q, ok := asObj(v["query"]); ok {
		queryText = strOf(q["query"])
		out.Ext["query"] = v["query"]
	}
	if def := strOf(v["definition"]); def != "" {
		out.Ext["definition"] = v["definition"]
	}
	if raw, ok := v["datasource"]; ok {
		// kept for every type: the model reads it only for a query variable's
		// store, and Grafana needs it back (a group by without one stops its
		// v2 conversion)
		out.Ext["datasource"] = raw
	}

	typ := strOf(v["type"])
	switch typ {
	case "datasource":
		out.Kind = model.VarCluster
		out.Store = storeOfType(queryText)
		out.Ext["datasource.query"] = mustJSON(queryText)
		im.adjusted(path, "data source variable becomes the Kubeast cluster selector")
	case "query":
		store, _ := im.storeOf(v["datasource"], path+".datasource")
		if isClusterVar(out.Name) {
			out.Kind = model.VarCluster
			out.Store = store
			out.Ext["clusterQuery"] = mustJSON(queryText)
			im.adjusted(path, fmt.Sprintf("variable %q is bound to the Kubeast cluster selector; the server adds the cluster to every query", out.Name))
			break
		}
		out.Kind, out.Store = model.VarQuery, store
		out.Query = variableQuery(queryText, store)
		im.read = append(im.read, readQuery{path: path + ".query", expr: queryText, store: store})
		if store == "" {
			im.unsupported(path, "query variable on a data source the console has no store for")
			out.Store = model.StorePrometheus // keeps the document valid; the original is in ext
		}
	case "custom", "interval":
		out.Kind = map[string]string{"custom": model.VarCustom, "interval": model.VarInterval}[typ]
		if len(out.Options) == 0 && queryText != "" {
			for _, s := range strings.Split(queryText, ",") {
				if s = strings.TrimSpace(s); s != "" {
					out.Options = append(out.Options, model.VariableOption{Text: s, Value: s})
				}
			}
		}
		if queryText != "" {
			out.Ext["query"] = mustJSON(queryText)
		}
	case "textbox", "constant", "switch":
		out.Kind = typ
		if queryText != "" {
			out.Ext["query"] = mustJSON(queryText)
		}
	case "adhoc":
		out.Kind = model.VarAdhoc
	case "groupby":
		out.Kind = model.VarGroupBy
	default:
		out.Kind = model.VarConstant
		out.Ext["grafanaType"] = mustJSON(typ)
		im.unsupported(path, fmt.Sprintf("variable type %q is kept as a constant", typ))
	}
	if out.Kind == model.VarCustom && len(out.Options) == 0 {
		out.Options = []model.VariableOption{{Text: "", Value: ""}}
	}
	if len(out.Ext) == 0 {
		out.Ext = nil
	}
	return out
}

func isClusterVar(name string) bool {
	switch strings.ToLower(name) {
	case "cluster", "k8s_cluster", "kube_cluster":
		return true
	}
	return false
}

func variableQuery(q, store string) *model.VariableQuery {
	if store == model.StoreLoki {
		return &model.VariableQuery{Fn: "logql", Expr: q}
	}
	if store == model.StoreVictoriaLogs {
		return &model.VariableQuery{Fn: "logsql", Expr: q}
	}
	if m := reLabelValues.FindStringSubmatch(q); m != nil {
		return &model.VariableQuery{Fn: "label_values", Expr: m[1], Label: m[2]}
	}
	if m := reLabelNames.FindStringSubmatch(q); m != nil {
		return &model.VariableQuery{Fn: "label_names", Expr: m[1]}
	}
	if m := reMetrics.FindStringSubmatch(q); m != nil {
		return &model.VariableQuery{Fn: "metrics", Expr: m[1]}
	}
	if m := reQueryResult.FindStringSubmatch(q); m != nil {
		return &model.VariableQuery{Fn: "query_result", Expr: m[1]}
	}
	return &model.VariableQuery{Fn: "raw", Expr: q}
}

// ---- annotations ----

var annotationKeys = keys("name", "datasource", "enable", "iconColor", "expr", "builtIn", "hide", "type", "target")

func (im *importer) annotation(a obj, path string) (model.Annotation, bool) {
	out := model.Annotation{Name: strOf(a["name"]), Enable: boolOf(a["enable"])}
	out.Ext = im.split(a, annotationKeys, path, nil)
	for _, k := range []string{"datasource", "builtIn", "hide", "type", "target"} {
		if raw, ok := a[k]; ok {
			out.Ext[k] = raw
		}
	}
	if c := strOf(a["iconColor"]); c != "" {
		token, exact := Token(c)
		out.Color = token
		if !exact {
			out.Ext["iconColor"] = a["iconColor"]
		}
	}
	if intOf(a["builtIn"]) == 1 {
		im.unsupported(path, "Grafana's built-in annotations and alerts are kept but not shown")
		return out, true
	}
	store, _ := im.storeOf(a["datasource"], path+".datasource")
	out.Store = store
	out.Expr = strOf(a["expr"])
	if t, ok := asObj(a["target"]); ok && out.Expr == "" {
		out.Expr = strOf(t["expr"])
	}
	if store == "" {
		im.unsupported(path, "annotation on a data source the console has no store for")
	}
	return out, true
}

// ---- data sources ----

// storeOfType maps a Grafana data source plugin id to a store.
func storeOfType(t string) string {
	switch strings.ToLower(t) {
	case "prometheus":
		return model.StorePrometheus
	case "loki":
		return model.StoreLoki
	case "tempo":
		return model.StoreTempo
	case "alertmanager":
		return model.StoreAlertmanager
	case vlPluginID, "victorialogs":
		return model.StoreVictoriaLogs
	}
	return ""
}

var varRef = regexp.MustCompile(`^\$\{?([A-Za-z_][A-Za-z0-9_]*)(?::[a-z]+)?\}?$`)

// storeOf reads a datasource reference — {"type","uid"}, a name, a variable
// such as ${DS_PROMETHEUS}, or null — and says which store it means. known is
// false when the reference names nothing the console can run; null means the
// Grafana default data source, taken as Prometheus.
func (im *importer) storeOf(raw json.RawMessage, path string) (store string, known bool) {
	if len(raw) == 0 || string(raw) == "null" {
		return model.StorePrometheus, true
	}
	if o, ok := asObj(raw); ok {
		typ, uid := strOf(o["type"]), strOf(o["uid"])
		if s := storeOfType(typ); s != "" {
			return s, true
		}
		if m := varRef.FindStringSubmatch(uid); m != nil {
			if s, ok := im.dsVars[m[1]]; ok {
				return s, s != ""
			}
		}
		if typ == "datasource" || typ == "grafana" || typ == "" {
			return model.StorePrometheus, true // mixed / dashboard / default: the query's own reference decides
		}
		return "", false
	}
	name := strOf(raw)
	if m := varRef.FindStringSubmatch(name); m != nil {
		if s, ok := im.dsVars[m[1]]; ok {
			return s, s != ""
		}
		if strings.HasPrefix(strings.ToUpper(m[1]), "DS_") {
			// ${DS_PROMETHEUS}: an "export for sharing" input, named after its plugin.
			if s := storeOfType(strings.TrimPrefix(strings.ToLower(m[1]), "ds_")); s != "" {
				return s, true
			}
		}
		return "", false
	}
	lower := strings.ToLower(name)
	for _, t := range []string{"victorialogs", "prometheus", "loki", "tempo", "alertmanager"} {
		if strings.Contains(lower, t) {
			im.adjusted(path, fmt.Sprintf("data source %q taken as %s from its name", name, t))
			return storeOfType(t), true
		}
	}
	if strings.HasPrefix(name, "-- ") {
		return model.StorePrometheus, true // -- Mixed -- / -- Dashboard --
	}
	return "", false
}

// ---- accounting ----

// split marks every key of o under path: keys in drop as dropped, known keys as
// mapped, the rest preserved and returned for the object's Ext.
func (im *importer) split(o obj, known map[string]bool, path string, drop map[string]bool) obj {
	ext := obj{}
	for k, v := range o {
		p := join(path, k)
		switch {
		case drop[k]:
			im.mark(p, "dropped")
			im.rep.Dropped = append(im.rep.Dropped, p)
		case known[k]:
			im.mark(p, "mapped")
		default:
			ext[k] = v
			im.mark(p, "preserved")
			im.rep.Preserved = append(im.rep.Preserved, p)
		}
	}
	return ext
}

func (im *importer) markObj(o obj, path string, known map[string]bool) {
	for k := range o {
		if known[k] {
			im.mark(join(path, k), "mapped")
		} else {
			im.mark(join(path, k), "preserved")
		}
	}
}

func (im *importer) markAll(o obj, path, how string) {
	for k := range o {
		im.mark(join(path, k), how)
	}
}

func (im *importer) mark(path, how string) { im.rep.accounted[path] = how }

// nameQueries gives a query without a refId the name Grafana gives it when it
// loads the panel (PanelModel.ensureQueryIds with getNextRefId, v13.3.0): in
// order, the first of A…Z, AA… that no query of the panel has. Generated
// dashboards such as the kubernetes-mixin's leave refId out.
func (im *importer) nameQueries(qs []model.Query, paths []string) {
	used := map[string]bool{}
	for _, q := range qs {
		used[q.RefID] = true
	}
	// The names used only grow, so the first free one never comes before the last one given: n goes on from there.
	n := 0
	for i := range qs {
		if qs[i].RefID != "" {
			continue
		}
		for ; used[refID(n)]; n++ {
		}
		id := refID(n)
		qs[i].RefID, used[id] = id, true
		im.adjusted(paths[i]+".refId", "no refId: named "+id+", as Grafana names it")
	}
}

// refID is Grafana's getRefId: 0 → A, 25 → Z, 26 → AA.
func refID(n int) string {
	const letters = "ABCDEFGHIJKLMNOPQRSTUVWXYZ"
	if n < len(letters) {
		return letters[n : n+1]
	}
	return refID(n/len(letters)-1) + letters[n%len(letters):n%len(letters)+1]
}

func (im *importer) adjusted(path, reason string) {
	im.rep.Adjusted = append(im.rep.Adjusted, Finding{Path: path, Reason: reason})
}

func (im *importer) unsupported(path, reason string) {
	im.rep.Unsupported = append(im.rep.Unsupported, Finding{Path: path, Reason: reason})
}

// ---- small JSON helpers ----

// onlyKeys says whether o has no key but these.
func onlyKeys(o obj, ks ...string) bool {
	allowed := keys(ks...)
	for k := range o {
		if !allowed[k] {
			return false
		}
	}
	return true
}

func keys(ks ...string) map[string]bool {
	m := make(map[string]bool, len(ks))
	for _, k := range ks {
		m[k] = true
	}
	return m
}

func join(path, k string) string {
	if path == "" {
		return k
	}
	return path + "." + k
}

func asObj(raw json.RawMessage) (obj, bool) {
	var o obj
	if len(raw) == 0 || raw[0] != '{' {
		return nil, false
	}
	if err := json.Unmarshal(raw, &o); err != nil {
		return nil, false
	}
	return o, true
}

func strOf(raw json.RawMessage) string {
	var s string
	if json.Unmarshal(raw, &s) == nil {
		return s
	}
	return ""
}

// textOf reads a variable option's text or value, which Grafana writes as a
// string or, for multi-value options, an array of strings.
func textOf(raw json.RawMessage) string {
	if s := strOf(raw); s != "" {
		return s
	}
	var ss []string
	if json.Unmarshal(raw, &ss) == nil {
		return strings.Join(ss, ",")
	}
	return ""
}

func intOf(raw json.RawMessage) int {
	var f float64
	if json.Unmarshal(raw, &f) == nil {
		return int(f)
	}
	var s string
	if json.Unmarshal(raw, &s) == nil {
		var n int
		if _, err := fmt.Sscanf(s, "%d", &n); err == nil {
			return n
		}
	}
	return 0
}

func boolOf(raw json.RawMessage) bool {
	var b bool
	if json.Unmarshal(raw, &b) == nil {
		return b
	}
	return intOf(raw) != 0
}

func floatPtr(raw json.RawMessage) *float64 {
	var f float64
	if len(raw) == 0 || string(raw) == "null" || json.Unmarshal(raw, &f) != nil {
		return nil
	}
	return &f
}

func mustJSON(v any) json.RawMessage {
	b, _ := marshalPlain(v)
	return b
}

var nonSlug = regexp.MustCompile(`[^a-z0-9]+`)

// slug makes a metadata.name from a title: lowercase ASCII letters, digits and
// dashes, at most 63; a title with none of those becomes "imported".
func slug(title string) string {
	s := strings.Trim(nonSlug.ReplaceAllString(strings.ToLower(title), "-"), "-")
	if len(s) > 63 {
		s = strings.TrimRight(s[:63], "-")
	}
	if s == "" {
		return "imported"
	}
	return s
}

// noteInputs adds to Adjusted one line for the inputs that were filled in and one for each that had no value.
func (r *Report) noteInputs() {
	var filled []string
	for _, in := range r.Inputs {
		switch {
		case in.Empty && in.Used:
			r.Adjusted = append(r.Adjusted, Finding{Path: "__inputs." + in.Name, Reason: "has no value and no default, so ${" + in.Name + "} stays in the dashboard as text"})
		case !in.Empty && in.Used:
			filled = append(filled, in.Name)
		}
	}
	if len(filled) > 0 {
		r.Adjusted = append(r.Adjusted, Finding{Path: "__inputs", Reason: fmt.Sprintf("%d constant inputs were filled in (%s)", len(filled), strings.Join(filled, ", "))})
	}
}
