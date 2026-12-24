package api

import (
	"encoding/json"
	"net/http"
	"strings"
	"testing"

	"github.com/junginho0901/kubeast/services/dashboards-service-go/internal/model"
)

type partAnswer struct {
	Part       string          `json:"part"`
	PanelCount int             `json:"panel_count"`
	Dashboard  model.Dashboard `json:"dashboard"`
}

func twoPanelDoc() model.Dashboard {
	d := doc("web")
	d.Spec.Panels["errors"] = model.Panel{Title: "Errors", Kind: "stat", Description: "long text",
		FieldDefaults: model.FieldConfig{Unit: "percent", Decimals: new(int)}, Options: json.RawMessage(`{"big":true}`),
		Queries: []model.Query{{RefID: "A", Store: model.StorePrometheus, Expr: `sum(up)`, Legend: "x"}}}
	d.Spec.Layout.Items = append(d.Spec.Layout.Items, model.LayoutItem{Panel: "errors", X: 12, W: 12, H: 8})
	d.Spec.Variables = []model.Variable{{Name: "ns", Kind: "custom", Options: []model.VariableOption{{Value: "a"}, {Value: "b"}}, Current: json.RawMessage(`"a"`)}}
	return d
}

// view=summary keeps titles, kinds, units and queries and leaves out the layout, options and a variable's options;
// panels= keeps the named panels whole; the plain read is the document.
func TestAReadInPartKeepsWhatWasAsked(t *testing.T) {
	hs := newHarness(t)
	id := hs.create(writer, twoPanelDoc(), "shared").Dashboard.Metadata.ID

	read := func(query string) (partAnswer, int, string) {
		rec := hs.do(reader, http.MethodGet, "/"+id+query, nil)
		var got partAnswer
		_ = json.Unmarshal(rec.Body.Bytes(), &got)
		return got, rec.Code, rec.Body.String()
	}

	got, code, body := read("?view=summary")
	if code != 200 || got.Part != "summary" || got.PanelCount != 2 || len(got.Dashboard.Spec.Panels) != 2 {
		t.Fatalf("summary = %d %s", code, body)
	}
	e := got.Dashboard.Spec.Panels["errors"]
	if e.Title != "Errors" || e.Kind != "stat" || e.FieldDefaults.Unit != "percent" || len(e.Queries) != 1 || e.Queries[0].Expr != "sum(up)" {
		t.Errorf("summary panel = %+v", e)
	}
	if e.Description != "" || e.Options != nil || e.Queries[0].Legend != "" || len(got.Dashboard.Spec.Layout.Items) != 0 {
		t.Errorf("summary kept more than it names: %s", body)
	}
	if v := got.Dashboard.Spec.Variables; len(v) != 1 || v[0].Name != "ns" || len(v[0].Options) != 0 || string(v[0].Current) != `"a"` {
		t.Errorf("summary variables = %+v", v)
	}
	if got.Dashboard.Metadata.Version != 1 {
		t.Errorf("the version is the dashboard's: %+v", got.Dashboard.Metadata)
	}

	got, code, body = read("?panels=errors")
	if code != 200 || got.Part != "panels" || got.PanelCount != 2 || len(got.Dashboard.Spec.Panels) != 1 ||
		got.Dashboard.Spec.Panels["errors"].Description != "long text" || len(got.Dashboard.Spec.Variables[0].Options) != 2 {
		t.Errorf("panels = %d %s", code, body)
	}
	got, _, _ = read("?view=summary&panels=errors&panels=req-rate")
	if got.Part != "summary" || len(got.Dashboard.Spec.Panels) != 2 {
		t.Errorf("summary of two = %+v", got)
	}
	if _, code, _ = read("?panels=nope"); code != http.StatusNotFound {
		t.Errorf("unknown panel = %d", code)
	}
	if _, code, _ = read("?view=other"); code != http.StatusBadRequest {
		t.Errorf("unknown view = %d", code)
	}
	if _, code, body = read("?view=full"); code != 200 || strings.Contains(body, `"part"`) {
		t.Errorf("full read = %d %s", code, body)
	}
}
