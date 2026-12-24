package grafana

import (
	"encoding/json"
	"errors"
	"strings"
	"testing"
)

// A schema v2 element's name is in the report path of everything under it: a long one is not held once per query.
func TestALongElementNameIsNotHeldOncePerQuery(t *testing.T) {
	long := strings.Repeat("n", 30000)
	queries := make([]any, 200)
	for i := range queries {
		queries[i] = map[string]any{"kind": "PanelQuery", "spec": map[string]any{"refId": "A", "query": map[string]any{"kind": "DataQuery", "group": "prometheus", "spec": map[string]any{"expr": "up"}}}}
	}
	raw, err := json.Marshal(map[string]any{"apiVersion": "dashboard.grafana.app/v2", "kind": "Dashboard", "metadata": map[string]any{"name": "u"},
		"spec": map[string]any{"title": "long element",
			"elements": map[string]any{long: map[string]any{"kind": "Panel", "spec": map[string]any{"id": 1, "title": "p",
				"data": map[string]any{"kind": "QueryGroup", "spec": map[string]any{"queries": queries}}}}},
			"layout": map[string]any{"kind": "GridLayout", "spec": map[string]any{"items": []any{map[string]any{"kind": "GridLayoutItem",
				"spec": map[string]any{"x": 0, "y": 0, "width": 12, "height": 8, "element": map[string]any{"kind": "ElementReference", "name": long}}}}}}}})
	if err != nil {
		t.Fatal(err)
	}
	n := allocated(func() { _, _, err = Import(raw) })
	t.Logf("a file of %d bytes allocated %d bytes", len(raw), n)
	if err != nil {
		t.Fatal(err)
	}
	if n > 16<<20 {
		t.Errorf("allocated %d bytes for a file of %d", n, len(raw))
	}
}

// rows nests levels RowsLayouts around a layout of n empty items.
func nestedRows(t *testing.T, levels, n int) []byte {
	t.Helper()
	items := make([]any, n)
	for i := range items {
		items[i] = map[string]any{}
	}
	layout := map[string]any{"kind": "GridLayout", "spec": map[string]any{"items": items}}
	for range levels {
		layout = map[string]any{"kind": "RowsLayout", "spec": map[string]any{"rows": []any{map[string]any{"kind": "RowsLayoutRow",
			"spec": map[string]any{"title": "r", "layout": layout}}}}}
	}
	raw, err := json.Marshal(map[string]any{"apiVersion": "dashboard.grafana.app/v2", "kind": "Dashboard", "metadata": map[string]any{"name": "u"},
		"spec": map[string]any{"title": "deep", "elements": map[string]any{}, "layout": layout}})
	if err != nil {
		t.Fatal(err)
	}
	return raw
}

// A deeply nested layout is refused before it is converted, and one within the depth whose paths add up is stopped.
func TestADeepLayoutDoesNotMultiplyPaths(t *testing.T) {
	_, _, err := Import(nestedRows(t, 200, 12000))
	if err == nil || !strings.Contains(err.Error(), "64 levels") {
		t.Fatalf("200 levels: %v", err)
	}
	raw := nestedRows(t, 9, 90000)
	var tooLarge *TooLargeError
	n := allocated(func() { _, _, err = Import(raw) })
	t.Logf("9 levels, %d bytes: allocated %d bytes, %v", len(raw), n, err)
	if !errors.As(err, &tooLarge) || !tooLarge.Paths {
		t.Fatalf("9 levels: %v", err)
	}
}
