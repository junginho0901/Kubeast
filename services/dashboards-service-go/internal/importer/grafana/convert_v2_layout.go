package grafana

// The v2 layout of a classic dashboard that carries Kubeast's tabs, auto grids and show rules (the kubeast:* keys of
// v2_native.go): TabsLayout, AutoGridLayout and conditionalRendering as Grafana 13 writes them. A classic dashboard
// without those keys converts as it always did.

// rowMeta is what a classic row (or the panels above the first row) also is.
type rowMeta struct {
	tab  bool
	show any            // the carried show rule, as decoded JSON
	auto map[string]any // the carried auto grid settings
}

// v2RowOut is a v2 row whose layout is a grid or an auto grid.
type v2RowOut struct {
	Title                *string      `json:"title,omitempty"`
	Collapse             *bool        `json:"collapse,omitempty"`
	HideHeader           *bool        `json:"hideHeader,omitempty"`
	Repeat               *v2RowRepeat `json:"repeat,omitempty"`
	ConditionalRendering any          `json:"conditionalRendering,omitempty"`
	Layout               any          `json:"layout"`
}

type v2TabsLayoutSpec struct {
	Tabs []v2Kind[v2TabSpec] `json:"tabs"`
}

type v2TabSpec struct {
	Title                *string      `json:"title,omitempty"`
	Repeat               *v2RowRepeat `json:"repeat,omitempty"`
	ConditionalRendering any          `json:"conditionalRendering,omitempty"`
	Layout               any          `json:"layout"`
}

type v2AutoGridSpec struct {
	MaxColumnCount  *int64                   `json:"maxColumnCount,omitempty"`
	ColumnWidthMode string                   `json:"columnWidthMode"`
	ColumnWidth     *int64                   `json:"columnWidth,omitempty"`
	RowHeightMode   string                   `json:"rowHeightMode"`
	RowHeight       *int64                   `json:"rowHeight,omitempty"`
	FillScreen      *bool                    `json:"fillScreen,omitempty"`
	Items           []v2Kind[v2AutoItemSpec] `json:"items"`
}

type v2AutoItemSpec struct {
	Element              v2ElementRef     `json:"element"`
	Repeat               *v2RepeatOptions `json:"repeat,omitempty"`
	ConditionalRendering any              `json:"conditionalRendering,omitempty"`
}

// v2Conditional writes a show rule as Grafana's ConditionalRenderingGroup.
func v2Conditional(show map[string]any) any {
	type item struct {
		Kind string         `json:"kind"`
		Spec map[string]any `json:"spec"`
	}
	items := []item{}
	for _, c := range anyMaps(show["conditions"]) {
		switch str(c, "kind") {
		case "variable":
			items = append(items, item{"ConditionalRenderingVariable", map[string]any{
				"variable": str(c, "variable"), "operator": strOr(c, "operator", "equals"), "value": str(c, "value")}})
		case "timeRangeSize":
			items = append(items, item{"ConditionalRenderingTimeRangeSize", map[string]any{"value": str(c, "value")}})
		case "data":
			items = append(items, item{"ConditionalRenderingData", map[string]any{"value": boolField(c, "hasData", false)}})
		}
	}
	return v2Kind[map[string]any]{Kind: "ConditionalRenderingGroup", Spec: map[string]any{
		"visibility": strOr(show, "visibility", "show"), "condition": strOr(show, "match", "and"), "items": items}}
}

// autoGridLayout is the AutoGridLayout of items in their order, with the carried settings.
func autoGridLayout(items []v2Kind[v2GridItemSpec], auto map[string]any) v2Kind[v2AutoGridSpec] {
	s := v2AutoGridSpec{ColumnWidthMode: strOr(auto, "columnWidthMode", "standard"), RowHeightMode: strOr(auto, "rowHeightMode", "standard"), Items: []v2Kind[v2AutoItemSpec]{}}
	if n := intField(auto, "maxColumns", 0); n > 0 {
		s.MaxColumnCount = ptr(int64(n))
	}
	if n := intField(auto, "columnWidth", 0); n > 0 {
		s.ColumnWidth = ptr(int64(n))
	}
	if n := intField(auto, "rowHeight", 0); n > 0 {
		s.RowHeight = ptr(int64(n))
	}
	if boolField(auto, "fillScreen", false) {
		s.FillScreen = ptr(true)
	}
	for _, it := range items {
		ai := v2AutoItemSpec{Element: it.Spec.Element, ConditionalRendering: it.Spec.ConditionalRendering}
		if r := it.Spec.Repeat; r != nil {
			ai.Repeat = &v2RepeatOptions{Mode: r.Mode, Value: r.Value}
		}
		s.Items = append(s.Items, v2Kind[v2AutoItemSpec]{Kind: "AutoGridLayoutItem", Spec: ai})
	}
	return v2Kind[v2AutoGridSpec]{Kind: "AutoGridLayout", Spec: s}
}

// assembleLayout turns the rows built from a classic dashboard's row panels into a RowsLayout, or, when some rows are
// tabs, a TabsLayout: a tab holds its own panels and the rows after it up to the next tab, and rows before the first
// tab stay rows above a header-less row that holds the tabs.
func assembleLayout(rows []v2Kind[v2RowSpec], metas []rowMeta) any {
	out := make([]v2Kind[v2RowOut], len(rows))
	layouts := make([]any, len(rows))
	hasTab := false
	for i, r := range rows {
		m := metas[i]
		hasTab = hasTab || m.tab
		var layout any = r.Spec.Layout
		if m.auto != nil {
			layout = autoGridLayout(r.Spec.Layout.Spec.Items, m.auto)
		}
		layouts[i] = layout
		o := v2RowOut{Title: r.Spec.Title, Collapse: r.Spec.Collapse, HideHeader: r.Spec.HideHeader, Repeat: r.Spec.Repeat, Layout: layout}
		if sh, ok := mapOf(m.show); ok {
			o.ConditionalRendering = v2Conditional(sh)
		}
		out[i] = v2Kind[v2RowOut]{Kind: "RowsLayoutRow", Spec: o}
	}
	if !hasTab {
		return v2Kind[v2RowsLayoutSpec]{Kind: "RowsLayout", Spec: v2RowsLayoutSpec{Rows: out}}
	}
	var lead []v2Kind[v2RowOut]
	var tabs []v2Kind[v2TabSpec]
	hasItems := func(i int) bool { return len(rows[i].Spec.Layout.Spec.Items) > 0 }
	for i := 0; i < len(rows); i++ {
		if !metas[i].tab {
			if len(tabs) == 0 {
				lead = append(lead, out[i])
			}
			continue
		}
		end := i + 1
		for end < len(rows) && !metas[end].tab {
			end++
		}
		t := v2TabSpec{Title: rows[i].Spec.Title, Repeat: rows[i].Spec.Repeat, ConditionalRendering: out[i].Spec.ConditionalRendering, Layout: layouts[i]}
		if end > i+1 {
			var inner []v2Kind[v2RowOut]
			if hasItems(i) {
				first := out[i]
				first.Spec = v2RowOut{Title: ptr(""), Collapse: ptr(false), HideHeader: ptr(true), Layout: layouts[i]}
				inner = append(inner, first)
			}
			inner = append(inner, out[i+1:end]...)
			t.Layout = v2Kind[v2RowsLayoutSpec]{Kind: "RowsLayout", Spec: v2RowsLayoutSpec{Rows: inner}}
		}
		tabs = append(tabs, v2Kind[v2TabSpec]{Kind: "TabsLayoutTab", Spec: t})
		i = end - 1
	}
	tabsLayout := v2Kind[v2TabsLayoutSpec]{Kind: "TabsLayout", Spec: v2TabsLayoutSpec{Tabs: tabs}}
	if len(lead) == 0 {
		return tabsLayout
	}
	holder := v2Kind[v2RowOut]{Kind: "RowsLayoutRow", Spec: v2RowOut{Title: ptr(""), Collapse: ptr(false), HideHeader: ptr(true), Layout: tabsLayout}}
	return v2Kind[v2RowsLayoutSpec]{Kind: "RowsLayout", Spec: v2RowsLayoutSpec{Rows: append(lead, holder)}}
}
