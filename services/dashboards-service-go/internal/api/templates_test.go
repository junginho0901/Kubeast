package api

import (
	"encoding/json"
	"net/http"
	"testing"

	"github.com/junginho0901/kubeast/services/dashboards-service-go/internal/model"
	"github.com/junginho0901/kubeast/services/dashboards-service-go/internal/templates"
)

type templateAnswer struct {
	Items     []templates.Template `json:"items"`
	TagPrefix string               `json:"tag_prefix"`
}

func TestTemplatesAreListedForAnyoneWhoReadsDashboardsAndForNoOneElse(t *testing.T) {
	hs := newHarness(t)
	rec := hs.do(reader, http.MethodGet, "/templates", nil)
	if rec.Code != http.StatusOK {
		t.Fatalf("reader: %d %s", rec.Code, rec.Body.String())
	}
	var got templateAnswer
	if err := json.Unmarshal(rec.Body.Bytes(), &got); err != nil {
		t.Fatal(err)
	}
	if len(got.Items) != len(templates.All()) || got.TagPrefix != templates.TagPrefix {
		t.Fatalf("answer = %d items, prefix %q", len(got.Items), got.TagPrefix)
	}
	for _, it := range got.Items {
		if len(it.Requires) == 0 || it.Panels == 0 || it.Dashboard.Metadata.Name != it.ID {
			t.Errorf("%s: requires %v, panels %d", it.ID, it.Requires, it.Panels)
		}
	}
	if rec := hs.do(nobody, http.MethodGet, "/templates", nil); rec.Code != http.StatusForbidden {
		t.Errorf("nobody: %d, want 403", rec.Code)
	}
	if rec := hs.do(reader, http.MethodPost, "/templates", nil); rec.Code == http.StatusOK || rec.Code == http.StatusCreated {
		t.Errorf("a write on /templates answered %d", rec.Code)
	}
}

// The route reads and stores nothing: no row in the audit log, no dashboard made.
func TestTemplateListWritesNothingAndATemplateIsAnOrdinaryCreate(t *testing.T) {
	hs := newHarness(t)
	hs.do(reader, http.MethodGet, "/templates", nil)
	if n := len(hs.rows.take()); n != 0 {
		t.Fatalf("%d audit rows for a read", n)
	}
	tpl := templates.All()[0]
	e := hs.create(admin, tpl.Dashboard, "private")
	if e.Dashboard.Metadata.Name != tpl.ID || !hasTag(e.Dashboard, templates.TagPrefix+tpl.ID) {
		t.Fatalf("created %+v", e.Dashboard.Metadata)
	}
	// the same template twice is a name clash the screen answers with a new name
	if rec := hs.do(admin, http.MethodPost, "/", map[string]any{"dashboard": tpl.Dashboard}); rec.Code != http.StatusConflict {
		t.Errorf("second create = %d, want 409", rec.Code)
	}
}

func hasTag(d model.Dashboard, tag string) bool {
	for _, x := range d.Metadata.Tags {
		if x == tag {
			return true
		}
	}
	return false
}
