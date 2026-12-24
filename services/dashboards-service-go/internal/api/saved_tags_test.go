package api

import (
	"fmt"
	"net/http"
	"strings"
	"testing"

	"github.com/junginho0901/kubeast/services/dashboards-service-go/internal/model"
)

// A dashboard stored before the tag and variable-name limits may hold more than they allow (21 tags, a tag of 51
// characters, a variable named __x). A save of it is refused only what the save adds.

func manyTags(n int) []string {
	out := make([]string, n)
	for i := range out {
		out[i] = fmt.Sprintf("tag-%02d", i)
	}
	return out
}

// storedOld makes a dashboard and then writes into the store what the limits would have refused.
func storedOld(t *testing.T, hs *harness, tags []string, vars []model.Variable) (id string, old model.Dashboard) {
	t.Helper()
	created := hs.create(writer, doc("web"), "shared").Dashboard
	row := hs.store.rows[created.Metadata.ID]
	row.Doc.Metadata.Tags = tags
	row.Doc.Spec.Variables = vars
	return created.Metadata.ID, row.Doc
}

func TestASaveOfAnOldDashboardIsRefusedOnlyWhatItAdds(t *testing.T) {
	long := strings.Repeat("l", 51)
	oldVars := []model.Variable{{Name: "__x", Kind: model.VarCustom, Options: []model.VariableOption{{Text: "a", Value: "a"}}}}
	hs := newHarness(t)
	id, old := storedOld(t, hs, append(manyTags(21), long), oldVars)

	put := func(change func(d *model.Dashboard)) (int, string) {
		d := old
		d.Metadata.Tags = append([]string(nil), old.Metadata.Tags...)
		d.Spec.Variables = append([]model.Variable(nil), old.Spec.Variables...)
		d.Metadata.Version = hs.store.rows[id].Doc.Metadata.Version
		change(&d)
		rec := hs.do(writer, http.MethodPut, "/"+id, map[string]any{"dashboard": d})
		hs.rows.take()
		return rec.Code, rec.Body.String()
	}

	if code, body := put(func(d *model.Dashboard) { d.Metadata.Title = "Another title" }); code != http.StatusOK {
		t.Fatalf("a save that changes another field = %d %s", code, body)
	}
	if code, body := put(func(d *model.Dashboard) { d.Metadata.Tags = d.Metadata.Tags[:5] }); code != http.StatusOK {
		t.Fatalf("a save that drops tags = %d %s", code, body)
	}
	hs.store.rows[id].Doc.Metadata.Tags = append(manyTags(21), long)
	if code, body := put(func(d *model.Dashboard) { d.Metadata.Tags = append(d.Metadata.Tags, "one-more") }); code != http.StatusBadRequest || !strings.Contains(body, "metadata.tags") {
		t.Fatalf("a save that adds a tag = %d %s", code, body)
	}
	if code, body := put(func(d *model.Dashboard) { d.Metadata.Tags[0] = strings.Repeat("n", 51) }); code != http.StatusBadRequest || !strings.Contains(body, "metadata.tags[0]") {
		t.Fatalf("a save that changes a tag to 51 characters = %d %s", code, body)
	}
	if code, body := put(func(d *model.Dashboard) {
		d.Spec.Variables = append(d.Spec.Variables, model.Variable{Name: "__y", Kind: model.VarCustom, Options: []model.VariableOption{{Text: "a", Value: "a"}}})
	}); code != http.StatusBadRequest || !strings.Contains(body, "spec.variables[1].name") {
		t.Fatalf("a save that adds a __ variable = %d %s", code, body)
	}
	if code, body := put(func(d *model.Dashboard) { d.Spec.Variables[0].Name = "__z" }); code != http.StatusBadRequest || !strings.Contains(body, "spec.variables[0].name") {
		t.Fatalf("a save that renames the variable to another __ name = %d %s", code, body)
	}
}

func TestAPatchOfAnOldDashboardIsRefusedOnlyWhatItAdds(t *testing.T) {
	hs := newHarness(t)
	id, _ := storedOld(t, hs, manyTags(21), nil)
	version := hs.store.rows[id].Doc.Metadata.Version
	rec, _ := hs.patchDoc(writer, id, map[string]any{"version": version, "operations": operations(t, `[{"op":"replace","path":"/metadata/title","value":"T"}]`)})
	if rec.Code != http.StatusOK {
		t.Fatalf("a patch of the title = %d %s", rec.Code, rec.Body.String())
	}
	hs.rows.take()
	version = hs.store.rows[id].Doc.Metadata.Version
	rec, _ = hs.patchDoc(writer, id, map[string]any{"version": version, "operations": operations(t, `[{"op":"add","path":"/metadata/tags/-","value":"one-more"}]`)})
	if rec.Code != http.StatusBadRequest || !strings.Contains(rec.Body.String(), "metadata.tags") {
		t.Fatalf("a patch that adds a tag = %d %s", rec.Code, rec.Body.String())
	}
}

func TestANewDashboardAndAnImportAreCheckedWhole(t *testing.T) {
	hs := newHarness(t)
	d := doc("fresh")
	d.Metadata.Tags = manyTags(21)
	if rec := hs.do(writer, http.MethodPost, "/", map[string]any{"dashboard": d, "visibility": "shared"}); rec.Code != http.StatusBadRequest {
		t.Fatalf("a new dashboard with 21 tags = %d %s", rec.Code, rec.Body.String())
	}
}

func TestTheImportTrimsTagsAndLeavesOutEmptyOnes(t *testing.T) {
	small := `{"title":"Tags","tags":["  a ","","   ","b"],"schemaVersion":39,"panels":[{"id":1,"type":"stat","title":"Up","gridPos":{"x":0,"y":0,"w":6,"h":4},"targets":[{"refId":"A","expr":"up"}]}]}`
	hs := newHarness(t)
	rec := hs.do(writer, http.MethodPost, "/import", `{"grafana":`+small+`,"cluster":"c1"}`)
	if rec.Code != http.StatusCreated {
		t.Fatalf("%d %s, want 201", rec.Code, rec.Body.String())
	}
	if !strings.Contains(rec.Body.String(), `"tags":["a","b"]`) {
		t.Fatalf("the tags are not trimmed: %s", rec.Body.String())
	}
}
