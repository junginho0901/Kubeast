package model

import (
	"encoding/json"
	"strings"
	"testing"
)

func yes() *bool { b := true; return &b }

// The screen's cost rule: a quantified group holding a quantifier or an alternation at any depth, and the bounds.
func TestRegexTooCostly(t *testing.T) {
	for _, src := range []string{"(a+)+", "((a+))+", "(a|a)+", "((a|b))*", "(x(a+)y)+", "((a)+)+", "a{1,101}", "a{2}b{2}c{2}d{2}", "(a?a)+", "[]|(a+)+$]", ".*.*.*.*.*.*"} {
		if !RegexTooCostly(src) {
			t.Errorf("%q passed", src)
		}
	}
	for _, src := range []string{"pod-.*", "(a|b)", "(ab)+", "a+b+", `\(a+\)+`, "[(a+]+", "a{1,100}", "a{1}b{2}c{3}", "(?:ab)+", "(api|web)-.*", ".*.*.*", "[^]a]+"} {
		if RegexTooCostly(src) {
			t.Errorf("%q refused", src)
		}
	}
	if RegexBoundMax != 100 || RegexBoundedMax != 3 || RegexUnboundedMax != 3 {
		t.Errorf("bounds %d, %d, %d", RegexBoundMax, RegexBoundedMax, RegexUnboundedMax)
	}
}

// structured is valid() with tabs, an auto grid, show rules and a repeated row.
func structured() *Dashboard {
	d := valid()
	d.Spec.Layout.Auto = &AutoGrid{MaxColumns: 3, ColumnWidthMode: "standard", RowHeightMode: "tall", FillScreen: true}
	d.Spec.Layout.Rows = []LayoutRow{
		{Title: "Overview", Y: 8, Tab: true, Items: []LayoutItem{{Panel: "note", X: 0, Y: 9, W: 24, H: 3}},
			Auto: &AutoGrid{MaxColumns: 2, ColumnWidthMode: "custom", ColumnWidth: 320, RowHeightMode: "custom", RowHeight: 260},
			Show: &ShowRule{Visibility: ShowVisible, Match: MatchAny, Conditions: []ShowCondition{
				{Kind: CondVariable, Variable: "pod", Operator: "equals", Value: "web-1"},
				{Kind: CondTimeRangeSize, Value: "6h"},
				{Kind: CondData, HasData: yes()},
			}}, Repeat: "pod"},
	}
	p := d.Spec.Panels["req-rate"]
	p.Show = &ShowRule{Visibility: ShowHidden, Conditions: []ShowCondition{{Kind: CondVariable, Variable: "cluster", Operator: "matches", Value: "prod-.*"}}}
	d.Spec.Panels["req-rate"] = p
	return d
}

func TestValidate_AcceptsTabsAutoGridAndShowRules(t *testing.T) {
	if probs := Validate(structured()); len(probs) != 0 {
		t.Fatalf("structured dashboard got problems: %v", probs)
	}
}

func TestValidate_FindsStructureProblems(t *testing.T) {
	cases := []struct {
		name   string
		change func(d *Dashboard)
		path   string
		msg    string
	}{
		{"too many columns", func(d *Dashboard) { d.Spec.Layout.Auto.MaxColumns = 13 }, "spec.layout.auto.maxColumns", "1 to 12"},
		{"bad width mode", func(d *Dashboard) { d.Spec.Layout.Auto.ColumnWidthMode = "huge" }, "spec.layout.auto.columnWidthMode", "narrow"},
		{"custom height without pixels", func(d *Dashboard) { d.Spec.Layout.Rows[0].Auto.RowHeight = 0 }, "spec.layout.rows[0].auto.rowHeight", "custom height"},
		{"pixels out of range", func(d *Dashboard) { d.Spec.Layout.Rows[0].Auto.ColumnWidth = 9000 }, "spec.layout.rows[0].auto.columnWidth", "0 to 4000"},
		{"row repeat names no variable", func(d *Dashboard) { d.Spec.Layout.Rows[0].Repeat = "nope" }, "spec.layout.rows[0].repeat", "no variable"},
		{"no conditions", func(d *Dashboard) { d.Spec.Layout.Rows[0].Show.Conditions = nil }, "spec.layout.rows[0].show.conditions", "at least one"},
		{"unknown condition", func(d *Dashboard) { d.Spec.Layout.Rows[0].Show.Conditions[0].Kind = "magic" }, "spec.layout.rows[0].show.conditions[0].kind", "variable, timeRangeSize or data"},
		{"condition names no variable", func(d *Dashboard) { d.Spec.Layout.Rows[0].Show.Conditions[0].Variable = "nope" }, "spec.layout.rows[0].show.conditions[0].variable", "no variable"},
		{"bad regexp", func(d *Dashboard) {
			c := &d.Spec.Layout.Rows[0].Show.Conditions[0]
			c.Operator, c.Value = "matches", "("
		}, "spec.layout.rows[0].show.conditions[0].value", "regular expression"},
		{"long regexp", func(d *Dashboard) {
			c := &d.Spec.Layout.Rows[0].Show.Conditions[0]
			c.Operator, c.Value = "matches", strings.Repeat("a", 300)
		}, "spec.layout.rows[0].show.conditions[0].value", "256"},
		{"nested quantifier", func(d *Dashboard) {
			c := &d.Spec.Layout.Rows[0].Show.Conditions[0]
			c.Operator, c.Value = "matches", "(a+)+$"
		}, "spec.layout.rows[0].show.conditions[0].value", "quantifier"},
		{"large bounded repeat", func(d *Dashboard) {
			c := &d.Spec.Layout.Rows[0].Show.Conditions[0]
			c.Operator, c.Value = "notMatches", "a{1,500}"
		}, "spec.layout.rows[0].show.conditions[0].value", "over 100"},
		{"bad duration", func(d *Dashboard) { d.Spec.Layout.Rows[0].Show.Conditions[1].Value = "six hours" }, "spec.layout.rows[0].show.conditions[1].value", "duration"},
		{"data without answer", func(d *Dashboard) { d.Spec.Layout.Rows[0].Show.Conditions[2].HasData = nil }, "spec.layout.rows[0].show.conditions[2].hasData", "required"},
		{"bad visibility", func(d *Dashboard) { d.Spec.Layout.Rows[0].Show.Visibility = "maybe" }, "spec.layout.rows[0].show.visibility", "show or hide"},
		{"bad match", func(d *Dashboard) { d.Spec.Layout.Rows[0].Show.Match = "xor" }, "spec.layout.rows[0].show.match", "and or or"},
		{"panel rule names no variable", func(d *Dashboard) { d.Spec.Panels["req-rate"].Show.Conditions[0].Variable = "nope" }, "spec.panels.req-rate.show.conditions[0].variable", "no variable"},
		{"too many conditions", func(d *Dashboard) {
			c := make([]ShowCondition, MaxShowConditions+1)
			for i := range c {
				c[i] = ShowCondition{Kind: CondData, HasData: yes()}
			}
			d.Spec.Layout.Rows[0].Show.Conditions = c
		}, "spec.layout.rows[0].show.conditions", "at most 10"},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			d := structured()
			c.change(d)
			for _, p := range Validate(d) {
				if p.Path == c.path && strings.Contains(p.Message, c.msg) {
					return
				}
			}
			t.Fatalf("no problem %q at %s in %v", c.msg, c.path, Validate(d))
		})
	}
}

// An older document, written before tabs, auto grids and show rules, reads and validates as it did, and writes
// none of the new keys back.
func TestOldDocumentsOpenUnchanged(t *testing.T) {
	d := valid()
	b, err := json.Marshal(d)
	if err != nil {
		t.Fatal(err)
	}
	for _, key := range []string{`"auto"`, `"tab"`, `"show"`, `"conditions"`} {
		if strings.Contains(string(b), key) {
			t.Errorf("an old document gained %s: %s", key, b)
		}
	}
	var back Dashboard
	if err := json.Unmarshal(b, &back); err != nil {
		t.Fatal(err)
	}
	if len(Validate(&back)) != 0 {
		t.Fatalf("an old document no longer validates: %v", Validate(&back))
	}
	if back.Spec.Layout.Auto != nil || back.Spec.Layout.Rows[0].Tab || back.Spec.Layout.Rows[0].Show != nil || back.Spec.Panels["req-rate"].Show != nil {
		t.Fatal("an old document read with new fields set")
	}
}

func TestStructureRoundTripsAsJSON(t *testing.T) {
	d := structured()
	b, _ := json.Marshal(d)
	var back Dashboard
	if err := json.Unmarshal(b, &back); err != nil {
		t.Fatal(err)
	}
	b2, _ := json.Marshal(back)
	if string(b) != string(b2) {
		t.Fatalf("round trip changed the document:\n%s\n%s", b, b2)
	}
	if !back.Spec.Layout.Rows[0].Tab || back.Spec.Layout.Auto == nil || *back.Spec.Layout.Rows[0].Show.Conditions[2].HasData != true {
		t.Fatal("the new fields did not survive")
	}
}
