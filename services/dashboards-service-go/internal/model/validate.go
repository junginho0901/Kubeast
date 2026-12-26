package model

import (
	"bytes"
	"encoding/json"
	"fmt"
	"regexp"
	"slices"
	"sort"
	"strconv"
	"strings"
	"time"
	"unicode"
	"unicode/utf8"
)

// MaxSourceUID is the longest Grafana uid a dashboard's source may keep (Grafana's own limit is 40): the list finds a
// dashboard by it through an index that holds uids up to this length alone (migration 00060).
const MaxSourceUID = 128

// Problem is one thing wrong with a dashboard, at a JSON path such as
// spec.panels.req-rate.queries[0].store.
type Problem struct {
	Path    string `json:"path"`
	Message string `json:"message"`
}

func (p Problem) String() string { return p.Path + ": " + p.Message }

// PanelKinds are the panel kinds the model accepts: Grafana's core
// visualizations under the same names, plus Unsupported for a panel kept only
// to be preserved (a plugin panel, a library panel that was not inlined).
var PanelKinds = map[string]bool{
	"timeseries": true, "stat": true, "gauge": true, "bargauge": true, "table": true, "logs": true, "text": true,
	"state-timeline": true, "status-history": true, "barchart": true, "histogram": true, "heatmap": true,
	"piechart": true, "trend": true, "xychart": true, "candlestick": true,
	"dashlist": true, "alertlist": true, "annolist": true, "datagrid": true,
	"nodeGraph": true, "traces": true, "flamegraph": true,
	// not Grafana core kinds: drawn from a panel's own series (box plot, host map)
	"boxplot": true, "hostmap": true, "issues": true,
	"canvas": true, "geomap": true, "news": true,
	"nativehistogram": true, "slo": true,
	Unsupported: true,
}

// LibraryVariableKinds are the variable kinds a library keeps. An adhoc variable's value is its filters (ext), which a
// link could not lay over.
var LibraryVariableKinds = []string{VarQuery, VarCustom, VarInterval, VarTextbox, VarConstant, VarSwitch, VarCluster,
	VarDate, VarGroupBy}

// NotDrawnKinds are the kinds of PanelKinds kept under their own name that the
// screens do not draw yet: an import counts them as not drawn.
var NotDrawnKinds = map[string]bool{"news": true}

// Unsupported marks a panel the console does not draw; its source stays in Ext.
const Unsupported = "unsupported"

// ColorTokens are the theme tokens a colour may name.
var ColorTokens = map[string]bool{
	"series-1": true, "series-2": true, "series-3": true, "series-4": true, "series-5": true,
	"series-6": true, "series-7": true, "series-8": true, "series-9": true, "series-10": true,
	"state-ok": true, "state-warn": true, "state-crit": true, "state-info": true, "neutral": true,
}

var (
	stores        = map[string]bool{StorePrometheus: true, StoreLoki: true, StoreTempo: true, StoreAlertmanager: true, StoreVictoriaLogs: true}
	variableKinds = map[string]bool{VarQuery: true, VarCustom: true, VarInterval: true, VarTextbox: true, VarConstant: true, VarSwitch: true, VarAdhoc: true, VarGroupBy: true, VarCluster: true, VarDate: true}
	matcherKinds  = map[string]bool{MatchByName: true, MatchByNames: true, MatchByRegexp: true, MatchByType: true, MatchByRefID: true, MatchByValue: true}
	cursorSyncs   = map[string]bool{"": true, CursorSyncNone: true, CursorSyncShared: true, CursorSyncSharedTooltip: true}
	refreshPoints = map[string]bool{"": true, RefreshOnLoad: true, RefreshOnTimeRange: true}

	slugRe      = regexp.MustCompile(SlugPattern)
	panelNameRe = regexp.MustCompile(PanelNamePattern)
	varNameRe   = regexp.MustCompile(VariableNamePattern)
	dnsLabelRe  = regexp.MustCompile(NamespacePattern)
	sourceRe    = regexp.MustCompile(SourcePattern)
	refreshRe   = regexp.MustCompile(RefreshPattern)
	uuidRe      = regexp.MustCompile(UUIDPattern)
)

// Patterns the validator checks; the JSON Schema carries the same strings.
const (
	SlugPattern         = `^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$`
	PanelNamePattern    = `^[A-Za-z0-9][A-Za-z0-9_.-]{0,62}$`
	VariableNamePattern = `^[A-Za-z_][A-Za-z0-9_]{0,63}$`
	NamespacePattern    = `^[a-z0-9]([-a-z0-9]{0,61}[a-z0-9])?$`
	// SourcePattern is the name of a store a query reads: a store name of the cluster (a slug of 1 to 32 characters;
	// Validate also refuses a "--" in it) or "install", the install-wide store.
	SourcePattern = `^(install|[a-z0-9]([-a-z0-9]{0,30}[a-z0-9])?)$`
	// Grafana-style durations: 30s, 5m, 1h, 1d.
	RefreshPattern = `^([0-9]+)(s|m|h|d)$`
	// A library panel's id is a UUID.
	UUIDPattern = `^[0-9A-Fa-f]{8}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{12}$`
)

// Validate lists every problem in d; nil means the document is valid. The order
// is stable (by path) so callers and tests can compare it.
func Validate(d *Dashboard) []Problem { return ValidateSaved(d, nil) }

// ValidateSaved is Validate for a save of a dashboard that is already stored (an edit or a patch): the stored one,
// prev, may hold what the checks added later refuse (more than MaxTags tags, a tag past MaxTagLength characters, a
// variable named "__x"), so only what the save adds is refused: tags beyond the larger of MaxTags and the stored count,
// a tag that is not among the stored ones, and a variable whose name the stored dashboard has none of. A nil prev is
// Validate: a new dashboard and an import are checked whole.
func ValidateSaved(d *Dashboard, prev *Dashboard) []Problem {
	v := &validator{}
	if prev != nil {
		v.prevTags = map[string]bool{}
		for _, tag := range prev.Metadata.Tags {
			v.prevTags[tag] = true
		}
		v.tagRoom = max(MaxTags, len(prev.Metadata.Tags))
		v.prevVars = map[string]bool{}
		for _, va := range prev.Spec.Variables {
			v.prevVars[va.Name] = true
		}
		for _, row := range prev.Spec.Layout.Rows {
			for _, va := range row.Variables {
				v.prevVars[va.Name] = true
			}
		}
	} else {
		v.tagRoom = MaxTags
	}
	v.check(d.APIVersion == APIVersion, "apiVersion", fmt.Sprintf("must be %q", APIVersion))
	v.check(d.Kind == Kind, "kind", fmt.Sprintf("must be %q", Kind))
	v.metadata(&d.Metadata)
	v.spec(&d.Spec)
	if d.Source != nil {
		v.check(sourceKinds[d.Source.Kind], "source.kind", fmt.Sprintf("must be %q or %q", SourceGrafanaV1, SourceGrafanaV2))
		v.check(utf8.RuneCountInString(d.Source.UID) <= MaxSourceUID, "source.uid", fmt.Sprintf("must be at most %d characters", MaxSourceUID))
	}
	for _, p := range append(NulProblems(d), depthProblems(d)...) {
		v.add(p.Path, p.Message)
	}
	sort.SliceStable(v.problems, func(i, j int) bool { return v.problems[i].Path < v.problems[j].Path })
	if v.more > 0 {
		v.problems = append(v.problems, Problem{Message: fmt.Sprintf("and %d more problems are not listed", v.more)})
	}
	return v.problems
}

// MaxProblems is how many problems a check names; the rest are counted in one last problem with no path.
const MaxProblems = 100

// maxNameInPath is how much of a name a problem's path holds: a panel name's own limit.
const maxNameInPath = 63

// ShortName is s cut to its first 63 characters, as a problem's or a report's path holds a name: a path is written once
// for each thing wrong under it, so a long name is never held whole.
func ShortName(s string) string {
	n := 0
	for i := range s {
		if n == maxNameInPath {
			return s[:i] + "…"
		}
		n++
	}
	return s
}

func panelPath(name string) string { return "spec.panels." + ShortName(name) }

// NulMessage is the problem of a text holding U+0000, which PostgreSQL's text and jsonb cannot hold.
const NulMessage = "must not hold U+0000 (the NUL character)"

// maxNulProblems is how many such texts a check names at most.
const maxNulProblems = 20

// ValidName says whether name is what a dashboard may be called in its folder.
func ValidName(name string) bool { return slugRe.MatchString(name) }

// NulProblems names each text of d that holds U+0000, the metadata, every text of the spec and the source's raw
// document alike, by its JSON path (a key holding it is named by its object's path).
func NulProblems(d *Dashboard) []Problem {
	b, err := json.Marshal(d)
	if err != nil || !bytes.Contains(b, []byte(`\u0000`)) {
		return nil // JSON writes U+0000 in a string as \u0000 and nowhere else
	}
	var doc any
	dec := json.NewDecoder(bytes.NewReader(b))
	dec.UseNumber()
	if dec.Decode(&doc) != nil {
		return nil
	}
	var out []Problem
	var walk func(path string, v any)
	depth := 0
	walk = func(path string, v any) {
		// past MaxJSONDepth the document is refused anyway, and a path per level would add up with the levels
		if len(out) >= maxNulProblems || depth > MaxJSONDepth {
			return
		}
		depth++
		defer func() { depth-- }()
		switch x := v.(type) {
		case string:
			if strings.ContainsRune(x, 0) {
				out = append(out, Problem{Path: path, Message: NulMessage})
			}
		case []any:
			for i, e := range x {
				if holdsText(e) {
					walk(fmt.Sprintf("%s[%d]", path, i), e)
				}
			}
		case map[string]any:
			ks := make([]string, 0, len(x))
			for k := range x {
				ks = append(ks, k)
			}
			sort.Strings(ks)
			for _, k := range ks {
				if strings.ContainsRune(k, 0) {
					out = append(out, Problem{Path: path, Message: "has a key that " + NulMessage})
					continue
				}
				if !holdsText(x[k]) {
					continue
				}
				kp := ShortName(k)
				if path != "" {
					kp = path + "." + kp
				}
				walk(kp, x[k])
			}
		}
	}
	walk("", doc)
	return out
}

// holdsText says v is a string, or an object or array that may hold one.
func holdsText(v any) bool {
	switch v.(type) {
	case string, []any, map[string]any:
		return true
	}
	return false
}

// MaxJSONDepth is how deep a dashboard may nest as JSON: objects and arrays inside one another, the document's own
// object the first. The values kept as they came (a panel's options, an ext, a variable's current, the source's raw
// document) hold whatever a person or a Grafana file wrote, and a reader that walks them, as ai-service does to mask an
// answer, runs out of stack well before the 10 000 levels encoding/json takes.
const MaxJSONDepth = 64

// DepthMessage is the problem of a document nested past MaxJSONDepth.
const DepthMessage = "must not nest JSON more than 64 levels deep, the document's own object the first"

// JSONDepth is how many objects and arrays of the JSON text b are open inside one another at the most; b is valid JSON.
func JSONDepth(b []byte) int {
	depth, deepest := 0, 0
	inString := false
	for i := 0; i < len(b); i++ {
		c := b[i]
		if inString {
			switch c {
			case '\\':
				i++
			case '"':
				inString = false
			}
			continue
		}
		switch c {
		case '"':
			inString = true
		case '{', '[':
			depth++
			if depth > deepest {
				deepest = depth
			}
		case '}', ']':
			depth--
		}
	}
	return deepest
}

// depthProblems is the one problem of a d that nests past MaxJSONDepth, named at the document.
func depthProblems(d *Dashboard) []Problem {
	b, err := json.Marshal(d)
	if err != nil || JSONDepth(b) <= MaxJSONDepth {
		return nil
	}
	return []Problem{{Path: "document", Message: DepthMessage}}
}

type validator struct {
	problems []Problem
	// what a save of a stored dashboard leaves alone (ValidateSaved): its tags and variable names, and how many tags it may hold
	prevTags map[string]bool
	prevVars map[string]bool
	tagRoom  int
	more     int // problems past MaxProblems, counted only
}

func (v *validator) add(path, msg string) {
	if len(v.problems) >= MaxProblems {
		v.more++
		return
	}
	v.problems = append(v.problems, Problem{Path: path, Message: msg})
}

func (v *validator) check(ok bool, path, msg string) {
	if !ok {
		v.add(path, msg)
	}
}

func (v *validator) metadata(m *Metadata) {
	v.check(slugRe.MatchString(m.Name), "metadata.name", "must be lowercase letters, digits and dashes (at most 63)")
	v.check(strings.TrimSpace(m.Title) != "", "metadata.title", "is required")
	v.check(m.Scope.Cluster != "", "metadata.scope.cluster", `is required (a cluster ID or "*")`)
	for i, ns := range m.Scope.Namespaces {
		v.check(dnsLabelRe.MatchString(ns), fmt.Sprintf("metadata.scope.namespaces[%d]", i), "is not a namespace name")
	}
	v.check(len(m.Tags) <= v.tagRoom, "metadata.tags", fmt.Sprintf("holds at most %d tags", v.tagRoom))
	for i, tag := range m.Tags {
		if v.prevTags[tag] {
			continue
		}
		path := fmt.Sprintf("metadata.tags[%d]", i)
		v.check(tag != "" && tag == strings.TrimSpace(tag), path, "must not be empty or start or end with a space")
		v.check(utf8.RuneCountInString(tag) <= MaxTagLength, path, fmt.Sprintf("is at most %d characters", MaxTagLength))
	}
}

// The tags of a dashboard: how many, and how long each is (in characters).
const (
	MaxTags      = 20
	MaxTagLength = 50
)

// ValidQuestion is whether text may be a question chip: one line of at most MaxQuestionLength characters with something
// to see in it, without a space at either end and without characters a reader of the chip cannot see but a model reads
// (controls, line separators, format characters such as direction marks, tags and the zero width space, fillers, the
// variation selectors of the supplement). The joiners of scripts and emoji stay.
func ValidQuestion(text string) bool {
	return text == strings.TrimSpace(text) && utf8.RuneCountInString(text) <= MaxQuestionLength &&
		strings.IndexFunc(text, hiddenRune) < 0 && strings.IndexFunc(text, visibleRune) >= 0
}

func hiddenRune(r rune) bool {
	if r == 0x200C || r == 0x200D || unicode.Is(unicode.Prepended_Concatenation_Mark, r) {
		return false
	}
	return unicode.IsControl(r) || unicode.In(r, unicode.Zl, unicode.Zp, unicode.Cf, unicode.Bidi_Control, unicode.Other_Default_Ignorable_Code_Point) ||
		(r >= 0xE0000 && r <= 0xE01EF)
}

func visibleRune(r rune) bool {
	return unicode.IsGraphic(r) && !unicode.IsSpace(r) && !unicode.IsMark(r)
}

func (v *validator) questions(path string, qs []string) {
	v.check(len(qs) <= MaxQuestions, path, fmt.Sprintf("holds at most %d questions", MaxQuestions))
	for i, q := range qs {
		v.check(ValidQuestion(q), fmt.Sprintf("%s[%d]", path, i), fmt.Sprintf("must be one line of 1 to %d characters with no space at either end", MaxQuestionLength))
	}
}

// ReservedVariablePrefix starts the names of the built-in variables (__from, __interval); a variable of the
// dashboard's own may not take such a name.
const ReservedVariablePrefix = "__"

func (v *validator) spec(s *Spec) {
	v.check(s.Time.From != "" && s.Time.To != "", "spec.time", "from and to are required")
	v.check(weekStarts[s.WeekStart], "spec.weekStart", "must be saturday, sunday or monday")
	v.check(s.FiscalYearStartMonth >= 0 && s.FiscalYearStartMonth <= 11, "spec.fiscalYearStartMonth", "must be 0 (January) to 11 (December)")
	if s.NowDelay != "" {
		if secs, ok := refreshSeconds(s.NowDelay); !ok || secs > 3600 {
			v.add("spec.nowDelay", "must be a duration of at most 1h, such as 30s or 1m")
		}
	}
	// auto: the view takes the interval from the length of the range
	if s.Refresh != "" && s.Refresh != RefreshAuto {
		if secs, ok := refreshSeconds(s.Refresh); !ok {
			v.add("spec.refresh", "must be a duration such as 30s, 5m or 1h")
		} else if secs < MinRefreshSeconds {
			v.add("spec.refresh", fmt.Sprintf("must be at least %ds", MinRefreshSeconds))
		}
	}
	v.check(cursorSyncs[s.CursorSync], "spec.cursorSync", "must be none, shared or sharedTooltip")

	varNames := map[string]bool{}
	for i := range s.Variables {
		v.variable(fmt.Sprintf("spec.variables[%d]", i), &s.Variables[i], varNames)
	}

	for i := range s.Layout.Rows {
		row := &s.Layout.Rows[i]
		v.check(len(row.Variables) <= MaxSectionVariables, fmt.Sprintf("spec.layout.rows[%d].variables", i), fmt.Sprintf("holds at most %d variables", MaxSectionVariables))
		for j := range row.Variables {
			path := fmt.Sprintf("spec.layout.rows[%d].variables[%d]", i, j)
			v.variable(path, &row.Variables[j], varNames)
			v.check(row.Variables[j].Library == nil, path+".libraryVariable", "a section's variable is not linked to a library variable")
			v.check(row.Variables[j].Kind != VarCluster && row.Variables[j].Kind != VarAdhoc, path+".kind", "a section holds no cluster or ad hoc variable")
		}
	}

	v.check(len(s.Panels) > 0, "spec.panels", "a dashboard needs at least one panel")
	names := make([]string, 0, len(s.Panels))
	for name := range s.Panels {
		names = append(names, name)
	}
	sort.Strings(names)
	for _, name := range names {
		p := s.Panels[name]
		v.panel(panelPath(name), name, &p, varNames)
	}
	v.layout(&s.Layout, s.Panels)
	v.structure(s, varNames)
	v.questions("spec.questions", s.Questions)
	for i, row := range s.Layout.Rows {
		v.questions(fmt.Sprintf("spec.layout.rows[%d].questions", i), row.Questions)
	}

	for i, l := range s.Links {
		v.check(l.Type == "" || l.Type == LinkDashboards, fmt.Sprintf("spec.links[%d].type", i), "must be empty or dashboards")
		v.check(l.URL != "" || l.Type == LinkDashboards, fmt.Sprintf("spec.links[%d].url", i), "is required")
		v.linkURL(fmt.Sprintf("spec.links[%d].url", i), l.URL)
		v.check(!l.OneClick, fmt.Sprintf("spec.links[%d].oneClick", i), "is only for a panel's data link")
	}
	for i, a := range s.Annotations {
		path := fmt.Sprintf("spec.annotations[%d]", i)
		v.check(a.Name != "", path+".name", "is required")
		v.check(a.Store == "" || stores[a.Store], path+".store", "is not a known store")
		v.check(a.Color == "" || ColorTokens[a.Color], path+".color", "must be a theme token")
	}
}

func (v *validator) variable(path string, va *Variable, seen map[string]bool) {
	if !varNameRe.MatchString(va.Name) {
		v.add(path+".name", "must be a letter or underscore followed by letters, digits or underscores")
	} else if strings.HasPrefix(va.Name, ReservedVariablePrefix) && !v.prevVars[va.Name] {
		v.add(path+".name", `must not start with "__" (the built-in variables use it)`)
	} else if seen[va.Name] {
		v.add(path+".name", "is used by another variable")
	}
	seen[va.Name] = true
	v.check(variableKinds[va.Kind], path+".kind", "is not a known variable kind")
	// a linked variable's definition is the library's, checked when it was kept: what is sent of it is compared with
	// that, never stored
	if va.Library != nil {
		v.check(slices.Contains(LibraryVariableKinds, va.Kind), path+".libraryVariable", "a variable of this kind is not linked to a library variable")
		v.check(uuidRe.MatchString(va.Library.ID), path+".libraryVariable.id", "is not a library variable's id: a UUID")
		if va.Kind == VarDate {
			v.dateCurrent(path, va)
		}
		return
	}
	v.check(refreshPoints[va.Refresh], path+".refresh", "must be load or timeRange")
	v.check(va.Source == "" || (sourceRe.MatchString(va.Source) && !strings.Contains(va.Source, "--")), path+".source", "must be the name of a registered store: lowercase letters, digits and dashes (at most 32), no double dash")
	if va.Kind == VarQuery {
		v.check(stores[va.Store], path+".store", "a query variable needs a store")
		v.check(va.Query != nil && va.Query.Fn != "", path+".query", "a query variable needs a query")
	}
	if va.Kind == VarCustom {
		v.check(len(va.Options) > 0, path+".options", "a custom variable needs options")
	}
	if va.Kind == VarDate {
		v.dateVariable(path, va)
	}
}

// dateVariable checks what a date variable holds: its format and time zone are text and the zone a name the
// time zone database knows (empty: the viewer's), and the day picked is a real YYYY-MM-DD (empty: today).
func (v *validator) dateVariable(path string, va *Variable) {
	text := func(key string) (string, bool) {
		raw, ok := va.Ext[key]
		if !ok {
			return "", true
		}
		var s string
		return s, json.Unmarshal(raw, &s) == nil
	}
	if _, ok := text("format"); !ok {
		v.add(path+".ext.format", "must be text")
	}
	if zone, ok := text("timezone"); !ok {
		v.add(path+".ext.timezone", "must be text")
	} else if zone != "" {
		if _, err := time.LoadLocation(zone); err != nil {
			v.add(path+".ext.timezone", "is not a time zone name")
		}
	}
	v.dateCurrent(path, va)
}

// dateCurrent checks a date variable's picked day.
func (v *validator) dateCurrent(path string, va *Variable) {
	if len(va.Current) > 0 {
		var cur struct {
			Value json.RawMessage `json:"value"`
		}
		var day string
		if json.Unmarshal(va.Current, &cur) != nil || (len(cur.Value) > 0 && json.Unmarshal(cur.Value, &day) != nil) {
			v.add(path+".current", "a date variable's value must be a day written YYYY-MM-DD")
		} else if day != "" {
			if _, err := time.Parse("2006-01-02", day); err != nil {
				v.add(path+".current", "a date variable's value must be a real day written YYYY-MM-DD")
			}
		}
	}
}

func (v *validator) panel(path, name string, p *Panel, vars map[string]bool) {
	v.check(panelNameRe.MatchString(name), path, "panel name must be letters, digits, dot, dash or underscore (at most 63)")
	v.check(PanelKinds[p.Kind], path+".kind", "is not a known panel kind")
	if p.Library != nil {
		v.check(uuidRe.MatchString(p.Library.ID), path+".libraryPanel.id", "is not a library panel's id: a UUID")
	}
	refs := map[string]bool{}
	for i, q := range p.Queries {
		qp := fmt.Sprintf("%s.queries[%d]", path, i)
		v.check(q.RefID != "", qp+".refId", "is required")
		v.check(!refs[q.RefID], qp+".refId", "is used by another query of this panel")
		refs[q.RefID] = true
		if p.Kind == Unsupported {
			continue // kept as it came; nothing runs it
		}
		v.check(q.Store == "" || stores[q.Store], qp+".store", "is not a known store")
		v.check(q.Source == "" || (sourceRe.MatchString(q.Source) && !strings.Contains(q.Source, "--")), qp+".source", "must be the name of a registered store: lowercase letters, digits and dashes (at most 32), no double dash")
		v.check(q.Hide || q.Store == "" || strings.TrimSpace(q.Expr) != "" || isExpressionTarget(q), qp+".expr", "is required for a query that runs")
		// a query with no store is read as Prometheus by the screens (and kept as it came by the import)
		// "auto": the editor's Read as choice, which Instant was written from for the kind the panel had (a table and a gauge read the latest value)
		v.check(q.ReadAs == "" || q.ReadAs == "auto", qp+".readAs", "must be auto, or left out")
		v.check(!q.Exemplar || q.Store == "" || q.Store == StorePrometheus, qp+".exemplar", "is an option of a Prometheus query only")
	}
	if c := p.FieldDefaults.Color; c != nil {
		v.check(c.Token == "" || ColorTokens[c.Token], path+".fieldDefaults.color.token", "must be a theme token")
	}
	if t := p.FieldDefaults.Thresholds; t != nil {
		v.thresholds(path+".fieldDefaults.thresholds", t)
	}
	for i, o := range p.Overrides {
		v.check(matcherKinds[o.Matcher.Kind], fmt.Sprintf("%s.overrides[%d].matcher.kind", path, i), "is not a known matcher")
		v.rawLinks(fmt.Sprintf("%s.overrides[%d].set.links", path, i), o.Set["links"])
	}
	oneClick := -1
	for i, l := range p.FieldDefaults.Links {
		v.linkURL(fmt.Sprintf("%s.fieldDefaults.links[%d].url", path, i), l.URL)
		if l.OneClick && oneClick >= 0 {
			v.add(fmt.Sprintf("%s.fieldDefaults.links[%d].oneClick", path, i), fmt.Sprintf("a panel has one one-click link at most, and links[%d] is already one", oneClick))
		} else if l.OneClick {
			oneClick = i
		}
	}
	v.rawLinks(path+".ext.links", p.Ext["links"]) // a Grafana panel's own links, kept as they came
	for i, t := range p.Transforms {
		v.check(t.ID != "", fmt.Sprintf("%s.transforms[%d].id", path, i), "is required")
	}
	if p.Repeat != nil {
		v.check(vars[p.Repeat.Variable], path+".repeat.variable", "names no variable of this dashboard")
		v.check(p.Repeat.Direction == "" || repeatDirections[p.Repeat.Direction], path+".repeat.direction", "must be h or v")
	}
}

// linkURL checks a link's address: an http or https one, or one with no scheme (a path on the console's host, which
// may start with a variable). A browser runs a javascript: or vbscript: address in the page, shows a data: one, and
// hands others to another program.
func (v *validator) linkURL(path, url string) {
	if scheme := LinkScheme(url); scheme != "" && scheme != "http" && scheme != "https" {
		v.add(path, fmt.Sprintf("must be an http or https address or a path, not a %s: one", scheme))
	}
}

// rawLinks checks the addresses of a list of links kept as JSON ({"url": …} objects); a value of another shape is not
// a list of links and is left alone.
func (v *validator) rawLinks(path string, raw json.RawMessage) {
	var links []struct {
		URL string `json:"url"`
	}
	if len(raw) == 0 || json.Unmarshal(raw, &links) != nil {
		return
	}
	for i, l := range links {
		v.linkURL(fmt.Sprintf("%s[%d].url", path, i), l.URL)
	}
}

// LinkScheme is the scheme of an address as a browser reads it (the WHATWG URL Standard), in lower case, or "" for
// none: the C0 controls and spaces around it and every tab and line break in it are taken out first, and a scheme
// is a letter, then letters, digits, +, - or ., up to a colon.
func LinkScheme(url string) string {
	s := strings.TrimFunc(url, func(r rune) bool { return r <= ' ' })
	s = strings.Map(func(r rune) rune {
		if r == '\t' || r == '\n' || r == '\r' {
			return -1
		}
		return r
	}, s)
	for i, r := range s {
		switch {
		case r == ':' && i > 0:
			return strings.ToLower(s[:i])
		case 'a' <= r && r <= 'z', 'A' <= r && r <= 'Z':
		case i > 0 && ('0' <= r && r <= '9' || r == '+' || r == '-' || r == '.'):
		default:
			return ""
		}
	}
	return ""
}

func (v *validator) thresholds(path string, t *Thresholds) {
	v.check(thresholdModes[t.Mode], path+".mode", "must be absolute or percentage")
	var last *float64
	for i, s := range t.Steps {
		sp := fmt.Sprintf("%s.steps[%d]", path, i)
		v.check(ColorTokens[s.Color], sp+".color", "must be a theme token")
		if i == 0 {
			continue // the base step starts at minus infinity
		}
		if s.Value == nil {
			v.add(sp+".value", "is required after the first step")
			continue
		}
		if last != nil && *s.Value < *last {
			v.add(sp+".value", "steps must go up")
		}
		last = s.Value
	}
}

// layout checks the grid and that every panel is placed exactly once.
func (v *validator) layout(l *Layout, panels map[string]Panel) {
	placed := map[string]int{}
	checkItems := func(path string, items []LayoutItem) {
		for i, it := range items {
			ip := fmt.Sprintf("%s[%d]", path, i)
			if _, ok := panels[it.Panel]; !ok {
				v.add(ip+".panel", fmt.Sprintf("names no panel (%q)", ShortName(it.Panel)))
			}
			placed[it.Panel]++
			v.check(it.W >= 1 && it.H >= 1, ip, "w and h must be at least 1")
			v.check(it.X >= 0 && it.Y >= 0, ip, "x and y must not be negative")
			v.check(it.X+it.W <= GridColumns, ip, fmt.Sprintf("x + w must be at most %d", GridColumns))
		}
	}
	checkItems("spec.layout.items", l.Items)
	for i, r := range l.Rows {
		checkItems(fmt.Sprintf("spec.layout.rows[%d].items", i), r.Items)
	}
	names := make([]string, 0, len(panels))
	for name := range panels {
		names = append(names, name)
	}
	sort.Strings(names)
	for _, name := range names {
		switch n := placed[name]; {
		case n == 0:
			v.add(panelPath(name), "is not placed in the layout")
		case n > 1:
			v.add(panelPath(name), fmt.Sprintf("is placed %d times in the layout", n))
		}
	}
}

var (
	autoWidthModes  = map[string]bool{"": true, "narrow": true, "standard": true, "wide": true, "custom": true}
	autoHeightModes = map[string]bool{"": true, "short": true, "standard": true, "tall": true, "custom": true}
	showVisibility  = map[string]bool{"": true, ShowVisible: true, ShowHidden: true}
	showMatches     = map[string]bool{"": true, MatchAll: true, MatchAny: true}
	showOperators   = map[string]bool{"": true, "equals": true, "notEquals": true, "matches": true, "notMatches": true}
	durationRe      = regexp.MustCompile(`^[0-9]+(s|m|h|d|w)$`)
)

// structure checks what Grafana 13's layouts add to the grid: auto grid settings, show rules and tab rows.
func (v *validator) structure(s *Spec, vars map[string]bool) {
	if s.Layout.Auto != nil {
		v.auto("spec.layout.auto", s.Layout.Auto)
	}
	for i, r := range s.Layout.Rows {
		path := fmt.Sprintf("spec.layout.rows[%d]", i)
		if r.Auto != nil {
			v.auto(path+".auto", r.Auto)
		}
		if r.Show != nil {
			v.show(path+".show", r.Show, vars)
		}
		if r.Repeat != "" {
			v.check(vars[r.Repeat], path+".repeat", "names no variable of this dashboard")
		}
	}
	names := make([]string, 0, len(s.Panels))
	for name := range s.Panels {
		names = append(names, name)
	}
	sort.Strings(names)
	for _, name := range names {
		if p := s.Panels[name]; p.Show != nil {
			v.show(panelPath(name)+".show", p.Show, vars)
		}
	}
}

func (v *validator) auto(path string, a *AutoGrid) {
	v.check(a.MaxColumns >= 0 && a.MaxColumns <= MaxAutoColumns, path+".maxColumns", fmt.Sprintf("must be 1 to %d", MaxAutoColumns))
	v.check(autoWidthModes[a.ColumnWidthMode], path+".columnWidthMode", "must be narrow, standard, wide or custom")
	v.check(autoHeightModes[a.RowHeightMode], path+".rowHeightMode", "must be short, standard, tall or custom")
	v.check(a.ColumnWidth >= 0 && a.ColumnWidth <= MaxAutoPixels, path+".columnWidth", fmt.Sprintf("must be 0 to %d pixels", MaxAutoPixels))
	v.check(a.RowHeight >= 0 && a.RowHeight <= MaxAutoPixels, path+".rowHeight", fmt.Sprintf("must be 0 to %d pixels", MaxAutoPixels))
	v.check(a.ColumnWidthMode != "custom" || a.ColumnWidth > 0, path+".columnWidth", "a custom width needs its pixels")
	v.check(a.RowHeightMode != "custom" || a.RowHeight > 0, path+".rowHeight", "a custom height needs its pixels")
}

func (v *validator) show(path string, r *ShowRule, vars map[string]bool) {
	v.check(showVisibility[r.Visibility], path+".visibility", "must be show or hide")
	v.check(showMatches[r.Match], path+".match", "must be and or or")
	v.check(len(r.Conditions) > 0, path+".conditions", "needs at least one condition")
	v.check(len(r.Conditions) <= MaxShowConditions, path+".conditions", fmt.Sprintf("holds at most %d conditions", MaxShowConditions))
	for i, c := range r.Conditions {
		cp := fmt.Sprintf("%s.conditions[%d]", path, i)
		switch c.Kind {
		case CondVariable:
			v.check(vars[c.Variable], cp+".variable", "names no variable of this dashboard")
			v.check(showOperators[c.Operator], cp+".operator", "must be equals, notEquals, matches or notMatches")
			if c.Operator == "matches" || c.Operator == "notMatches" {
				_, err := regexp.Compile(c.Value)
				v.check(err == nil && len(c.Value) <= 256, cp+".value", "must be a regular expression of at most 256 characters")
				v.check(!RegexTooCostly(c.Value), cp+".value", "must not hold a quantified group that holds a quantifier, a repeat over 100 or more than 3 bounded repeats")
			}
		case CondTimeRangeSize:
			v.check(durationRe.MatchString(c.Value), cp+".value", "must be a duration such as 30m, 6h or 7d")
		case CondData:
			v.check(c.HasData != nil, cp+".hasData", "is required")
		default:
			v.add(cp+".kind", "must be variable, timeRangeSize or data")
		}
	}
}

var (
	escapedRe          = regexp.MustCompile(`\\.`)
	groupQuantifierRe  = regexp.MustCompile(`^\s*(?:[*+]|\{\d)`)
	repeatBoundStartRe = regexp.MustCompile(`^\{\d`)
	boundedRepeatRe    = regexp.MustCompile(`\{(\d+)(?:,(\d*))?\}`)
)

// The screen's bounds (structure.ts REGEX_BOUND_MAX, REGEX_BOUNDED_MAX, REGEX_UNBOUNDED_MAX).
const (
	RegexBoundMax     = 100
	RegexBoundedMax   = 3
	RegexUnboundedMax = 3
)

// scanRegex reads a pattern as JavaScript does, since the page runs it: a class ends at the first ] after [ or [^, so []
// is an empty class. nested is whether a quantified group holds a quantifier (* + ? {n}) or an alternation at any depth
// ((a+)+, ((a+))+, (a|a)+, (a?a)+; a quantified group counts as a quantifier in the group around it); unbounded counts the
// * and + quantifiers.
func scanRegex(plain string) (nested bool, unbounded int) {
	var stack []bool
	mark := func() {
		if len(stack) > 0 {
			stack[len(stack)-1] = true
		}
	}
	for i := 0; i < len(plain); i++ {
		switch c := plain[i]; c {
		case '[':
			from := i + 1
			if from < len(plain) && plain[from] == '^' {
				from++
			}
			if from > len(plain) {
				return nested, unbounded
			}
			end := strings.IndexByte(plain[from:], ']')
			if end < 0 {
				return nested, unbounded
			}
			i = from + end
		case '(':
			stack = append(stack, false)
		case ')':
			if len(stack) == 0 {
				continue
			}
			holds := stack[len(stack)-1]
			stack = stack[:len(stack)-1]
			quantified := groupQuantifierRe.MatchString(plain[i+1:])
			if holds && quantified {
				nested = true
			}
			if holds || quantified {
				mark()
			}
		case '*', '+':
			unbounded++
			mark()
		case '|':
			mark()
		case '?':
			if i == 0 || plain[i-1] != '(' {
				mark()
			}
		case '{':
			if repeatBoundStartRe.MatchString(plain[i:]) {
				mark()
			}
		}
	}
	return nested, unbounded
}

// RegexTooCostly is the screen's own cost rule for a show rule's pattern (structure.ts regexTooCostly): the page runs it
// with a backtracking engine (this service compiles with RE2 and never runs it), so a quantified group that holds a
// quantifier or an alternation at any depth, more than three * or + quantifiers, a repeat bound over 100 and more than
// three bounded repeats are refused.
func RegexTooCostly(src string) bool {
	plain := escapedRe.ReplaceAllString(src, "x")
	if nested, unbounded := scanRegex(plain); nested || unbounded > RegexUnboundedMax {
		return true
	}
	bounds := boundedRepeatRe.FindAllStringSubmatch(plain, -1)
	if len(bounds) > RegexBoundedMax {
		return true
	}
	for _, b := range bounds {
		for _, n := range b[1:] {
			if k, err := strconv.Atoi(n); n != "" && (err != nil || k > RegexBoundMax) {
				return true
			}
		}
	}
	return false
}

// RefreshAuto is the refresh whose interval the view takes from the length of the range.
const RefreshAuto = "auto"

var weekStarts = map[string]bool{"": true, "saturday": true, "sunday": true, "monday": true}

// refreshSeconds reads a Grafana refresh interval.
func refreshSeconds(s string) (int, bool) {
	m := refreshRe.FindStringSubmatch(s)
	if m == nil {
		return 0, false
	}
	var n int
	if _, err := fmt.Sscanf(m[1], "%d", &n); err != nil {
		return 0, false
	}
	unit := map[string]time.Duration{"s": time.Second, "m": time.Minute, "h": time.Hour, "d": 24 * time.Hour}[m[2]]
	return int((time.Duration(n) * unit) / time.Second), true
}

// RefreshSeconds is refreshSeconds for callers outside the package (the
// importer raises a refresh below the minimum).
func RefreshSeconds(s string) (int, bool) { return refreshSeconds(s) }

// isExpressionTarget is a target of Grafana's expression data source (Math, Reduce, …), kept as it came: its text is
// in ext.expression, not in expr.
func isExpressionTarget(q Query) bool {
	var ds struct {
		Type string `json:"type"`
		UID  string `json:"uid"`
	}
	if raw, ok := q.Ext["datasource"]; ok && json.Unmarshal(raw, &ds) == nil {
		return ds.UID == "__expr__" || ds.Type == "__expr__"
	}
	return false
}
