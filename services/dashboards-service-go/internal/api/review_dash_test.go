package api

import (
	"encoding/json"
	"net/http"
	"strings"
	"testing"

	"github.com/junginho0901/kubeast/services/dashboards-service-go/internal/model"
)

// secretLibrary is a dashboard of writer's, shared, that links a library panel writer then made private.
func secretLibrary(t *testing.T) (*harness, string, libraryEnvelope) {
	t.Helper()
	hs := newHarness(t)
	l := hs.createLibrary(writer, "payroll-cpu", "shared", libPanel("payroll_metric"))
	id := hs.create(writer, linkedDoc("web", l.ID, "lp"), "shared").Dashboard.Metadata.ID
	rec := hs.do(writer, http.MethodPut, "/library-panels/"+l.ID, map[string]any{"name": "payroll-cpu", "cluster": "c1", "visibility": "private",
		"panel": libPanel("payroll_metric"), "version": l.Version})
	if rec.Code != http.StatusOK {
		t.Fatalf("make private = %d %s", rec.Code, rec.Body.String())
	}
	hs.rows.take()
	return hs, id, l
}

// Whoever may not read a library panel learns neither its name, its use count nor whether what they send is what it
// holds; an ordinary save of theirs keeps the link.
func TestAnUnreadableLibraryPanelIsNeitherNamedNorGuessed(t *testing.T) {
	hs, id, l := secretLibrary(t)
	d := hs.get(otherWriter, id).Dashboard
	rec := hs.do(otherWriter, http.MethodPut, "/"+id, map[string]any{"dashboard": d})
	if rec.Code != http.StatusOK {
		t.Fatalf("an ordinary save = %d %s", rec.Code, rec.Body.String())
	}
	d = hs.get(otherWriter, id).Dashboard
	answers := map[string]string{}
	for name, content := range map[string]model.Panel{"a wrong guess": libPanel("other"), "the right one": libPanel("payroll_metric")} {
		sent := d
		sent.Spec.Panels = map[string]model.Panel{}
		for k, p := range d.Spec.Panels {
			sent.Spec.Panels[k] = p
		}
		content.Library = &model.LibraryRef{ID: l.ID}
		sent.Spec.Panels["lp"] = content
		rec := hs.do(otherWriter, http.MethodPut, "/"+id, map[string]any{"dashboard": sent})
		out := rec.Body.String()
		if rec.Code != http.StatusBadRequest || strings.Contains(out, "payroll-cpu") || strings.Contains(out, "dashboards use") || strings.Contains(out, "payroll_metric") {
			t.Fatalf("%s = %d %s", name, rec.Code, out)
		}
		answers[name] = out
	}
	if answers["a wrong guess"] != answers["the right one"] {
		t.Fatalf("the answers differ: %v", answers)
	}
	if got := hs.store.rows[id].Doc.Spec.Panels["lp"].Library; got == nil || got.ID != l.ID {
		t.Fatalf("the link is gone: %+v", got)
	}
}

// An export by someone who cannot read the library panel says the panel is written empty, not with its content.
func TestAnExportOfAnUnreadableLibraryPanelSaysItIsEmpty(t *testing.T) {
	hs, id, _ := secretLibrary(t)
	rec := hs.do(otherWriter, http.MethodGet, "/"+id+"/export", nil)
	out := rec.Body.String()
	if rec.Code != http.StatusOK || strings.Contains(out, "content as of now") || !strings.Contains(out, "written as an empty panel") || strings.Contains(out, "payroll_metric") {
		t.Fatalf("export = %d %s", rec.Code, out)
	}
}

// A patch of the title alone is taken for a linked panel whose options' keys are not in the order a patch writes them.
func TestAPatchTakesALinkedPanelWhateverTheOrderOfItsKeys(t *testing.T) {
	hs := newHarness(t)
	panel := libPanel("up")
	panel.Options = json.RawMessage(`{"legend":{"showLegend":true,"placement":"bottom","displayMode":"list","calcs":["max"]},"n":12345678901234567890}`)
	l := hs.createLibrary(writer, "cpu", "shared", panel)
	id := hs.create(writer, linkedDoc("web", l.ID, "lp"), "shared").Dashboard.Metadata.ID
	rec := hs.do(writer, http.MethodPatch, "/"+id, map[string]any{"version": 1,
		"operations": operations(t, `[{"op":"replace","path":"/metadata/title","value":"T"}]`)})
	if rec.Code != http.StatusOK {
		t.Fatalf("patch = %d %s", rec.Code, rec.Body.String())
	}
}
