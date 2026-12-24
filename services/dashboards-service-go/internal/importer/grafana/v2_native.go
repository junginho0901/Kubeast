package grafana

import (
	"encoding/json"
	"fmt"
	"math"
	"regexp"

	"github.com/junginho0901/kubeast/services/dashboards-service-go/internal/model"
)

// What the model keeps of Grafana 13's tabs, auto grids and conditional rendering. The classic dashboard a v2 file
// is read through (as Grafana converts it) has cells, rows and panels only; these hints ride beside it, keyed by the
// classic path of the row or panel they belong to, and the classic import puts them on the model's LayoutRow, Layout
// and Panel. The cells stay as Grafana's conversion made them, so a viewer that does not know the hints draws the
// same dashboard.

// layoutHint is what one classic row or panel also was in the v2 file.
type layoutHint struct {
	tab  bool
	auto *model.AutoGrid
	show *model.ShowRule
}

const rootHint = "$root"

// The keys a classic dashboard carries these under (Grafana's classic JSON ignores keys it does not know): a row's tab,
// auto grid and show rule, a panel's show rule and the auto grid of the panels above the first row. The classic import
// reads them back, so the export of a dashboard imports as the dashboard it was.
const (
	carryTab  = "kubeast:tab"
	carryAuto = "kubeast:auto"
	carryShow = "kubeast:show"
	// a row's own (section) variables, as the model writes them; a Kubeast file only, the v2 file has no place for them
	carryVars = "kubeast:variables"
	// the question chips of the dashboard (at the top) or of a row; a v2 file has no place for them either
	carryQuestions = "kubeast:questions"
)

// carriedQuestions reads carried question chips: the ones the model takes, at most MaxQuestions of them; a file is
// anyone's text.
func carriedQuestions(raw json.RawMessage) []string {
	var all, out []string
	if len(raw) == 0 || json.Unmarshal(raw, &all) != nil {
		return nil
	}
	for _, q := range all {
		if model.ValidQuestion(q) && len(out) < model.MaxQuestions {
			out = append(out, q)
		}
	}
	return out
}

// carriedVars reads a row's carried section variables; a value that is not a list of variables is left out.
func carriedVars(raw json.RawMessage) []model.Variable {
	var vars []model.Variable
	if len(raw) == 0 || json.Unmarshal(raw, &vars) != nil || len(vars) > model.MaxSectionVariables {
		return nil
	}
	return vars
}

// carried reads a carried show rule or auto grid; a value that is not one is left out (and reported by the caller as dropped).
func carriedShow(raw json.RawMessage) *model.ShowRule {
	var r model.ShowRule
	if len(raw) == 0 || json.Unmarshal(raw, &r) != nil || len(r.Conditions) == 0 {
		return nil
	}
	return &r
}

func carriedAuto(raw json.RawMessage) *model.AutoGrid {
	var a model.AutoGrid
	if len(raw) == 0 || json.Unmarshal(raw, &a) != nil {
		return nil
	}
	return &a
}

var showDurationRe = regexp.MustCompile(`^[0-9]+(s|m|h|d|w)$`)

// showRule reads a v2 conditionalRendering group; the second value says why it is not applied when it cannot be.
func showRule(raw json.RawMessage) (*model.ShowRule, string) {
	g, ok := asObj(raw)
	if !ok || strOf(g["kind"]) != "ConditionalRenderingGroup" {
		return nil, "is not a conditional rendering group"
	}
	spec, _ := asObj(g["spec"])
	rule := &model.ShowRule{Visibility: strOf(spec["visibility"]), Match: strOf(spec["condition"])}
	if rule.Visibility != model.ShowHidden {
		rule.Visibility = model.ShowVisible
	}
	if rule.Match != model.MatchAny {
		rule.Match = model.MatchAll
	}
	for _, it := range objList(spec["items"]) {
		s, _ := asObj(it["spec"])
		switch strOf(it["kind"]) {
		case "ConditionalRenderingVariable":
			op := strOf(s["operator"])
			if op == "" {
				op = "equals"
			}
			if op == "matches" || op == "notMatches" {
				if _, err := regexp.Compile(strOf(s["value"])); err != nil || len(strOf(s["value"])) > 256 {
					return nil, "holds a regular expression this console cannot read"
				}
			}
			rule.Conditions = append(rule.Conditions, model.ShowCondition{Kind: model.CondVariable, Variable: strOf(s["variable"]), Operator: op, Value: strOf(s["value"])})
		case "ConditionalRenderingTimeRangeSize":
			if !showDurationRe.MatchString(strOf(s["value"])) {
				return nil, "holds a time range size that is no duration"
			}
			rule.Conditions = append(rule.Conditions, model.ShowCondition{Kind: model.CondTimeRangeSize, Value: strOf(s["value"])})
		case "ConditionalRenderingData":
			b := boolOf(s["value"])
			rule.Conditions = append(rule.Conditions, model.ShowCondition{Kind: model.CondData, HasData: &b})
		default:
			return nil, fmt.Sprintf("holds a %q condition this console does not know", strOf(it["kind"]))
		}
	}
	if len(rule.Conditions) == 0 {
		return nil, "holds no conditions"
	}
	if len(rule.Conditions) > model.MaxShowConditions {
		return nil, fmt.Sprintf("holds more than %d conditions", model.MaxShowConditions)
	}
	return rule, ""
}

// autoGridOf reads the settings of a v2 AutoGridLayout spec; Grafana v13.4.0's defaults are left unset.
func autoGridOf(spec obj) *model.AutoGrid {
	a := &model.AutoGrid{ColumnWidthMode: strOf(spec["columnWidthMode"]), RowHeightMode: strOf(spec["rowHeightMode"]), FillScreen: boolOf(spec["fillScreen"])}
	var f float64
	if json.Unmarshal(spec["maxColumnCount"], &f) == nil && f >= 1 {
		a.MaxColumns = int(math.Min(f, model.MaxAutoColumns))
	}
	if json.Unmarshal(spec["columnWidth"], &f) == nil && f > 0 {
		a.ColumnWidth = int(math.Min(f, model.MaxAutoPixels))
	}
	if json.Unmarshal(spec["rowHeight"], &f) == nil && f > 0 {
		a.RowHeight = int(math.Min(f, model.MaxAutoPixels))
	}
	switch a.ColumnWidthMode {
	case "narrow", "standard", "wide", "custom":
	default:
		a.ColumnWidthMode = ""
	}
	switch a.RowHeightMode {
	case "short", "standard", "tall", "custom":
	default:
		a.RowHeightMode = ""
	}
	if a.ColumnWidthMode == "custom" && a.ColumnWidth == 0 {
		a.ColumnWidthMode = ""
	}
	if a.RowHeightMode == "custom" && a.RowHeight == 0 {
		a.RowHeightMode = ""
	}
	return a
}

// conditional applies the show rule of a v2 value that holds one, reporting it as applied (the v2 value stays kept
// for a round trip) or as kept but not applied with the reason.
func (c *v2conv) conditional(path string, raw json.RawMessage) *model.ShowRule {
	rule, why := showRule(raw)
	if rule == nil {
		c.unsupport(path, "conditional rendering is kept but not applied: it "+why)
		return nil
	}
	c.adjust(path, "conditional rendering is applied by the console's own show rule; the v2 value is kept as it came")
	return rule
}

// flat is d without what Grafana 13's tabs, auto grids and conditional rendering add to the model: the dashboard as
// its cells and rows alone say it, which is what Grafana's own conversion of a v2 file to classic gives.
func flat(d *model.Dashboard) *model.Dashboard {
	c := *d
	c.Spec.Layout.Auto = nil
	c.Spec.Layout.Rows = make([]model.LayoutRow, len(d.Spec.Layout.Rows))
	for i, r := range d.Spec.Layout.Rows {
		r.Tab, r.Auto, r.Show, r.Variables = false, nil, nil, nil
		c.Spec.Layout.Rows[i] = r
	}
	c.Spec.Panels = make(map[string]model.Panel, len(d.Spec.Panels))
	for k, p := range d.Spec.Panels {
		p.Show = nil
		c.Spec.Panels[k] = p
	}
	return &c
}

// nativeLayout is the part of d that only Grafana 13's layouts give it, to see whether an edit touched it.
func nativeLayout(d *model.Dashboard) []byte {
	type row struct {
		Tab  bool
		Auto *model.AutoGrid
		Show *model.ShowRule
		Vars []model.Variable
		// a tab's title is part of what only the v2 file's tabs hold
		Title string
	}
	out := struct {
		Auto   *model.AutoGrid
		Rows   []row
		Panels map[string]*model.ShowRule
	}{Auto: d.Spec.Layout.Auto, Panels: map[string]*model.ShowRule{}}
	for _, r := range d.Spec.Layout.Rows {
		title := ""
		if r.Tab {
			title = r.Title
		}
		out.Rows = append(out.Rows, row{r.Tab, r.Auto, r.Show, r.Variables, title})
	}
	for k, p := range d.Spec.Panels {
		if p.Show != nil {
			out.Panels[k] = p.Show
		}
	}
	b, _ := json.Marshal(out)
	return b
}

// applyHint puts a hint on the model's row; it is a no-op without one.
func applyRowHint(r *model.LayoutRow, h *layoutHint) {
	if h == nil {
		return
	}
	r.Tab, r.Auto, r.Show = h.tab, h.auto, h.show
}
