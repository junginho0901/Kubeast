package api

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/junginho0901/kubeast/services/dashboards-service-go/internal/model"
	"github.com/junginho0901/kubeast/services/pkg/audit"
	"github.com/junginho0901/kubeast/services/pkg/auth"
)

func (hs *harness) patchDoc(p auth.TokenPayload, id string, body any) (*httptest.ResponseRecorder, envelope) {
	hs.t.Helper()
	rec := hs.do(p, http.MethodPatch, "/"+id, body)
	var got envelope
	if rec.Code == http.StatusOK {
		if err := json.Unmarshal(rec.Body.Bytes(), &got); err != nil {
			hs.t.Fatalf("patch answer: %v", err)
		}
	}
	return rec, got
}

func operations(t *testing.T, raw string) []map[string]any {
	t.Helper()
	var out []map[string]any
	if err := json.Unmarshal([]byte(raw), &out); err != nil {
		t.Fatal(err)
	}
	return out
}

func TestAPatchChangesWhatItsOperationsNameAndNothingElse(t *testing.T) {
	hs := newHarness(t)
	created := hs.create(writer, doc("web"), "shared")
	id := created.Dashboard.Metadata.ID
	ops := operations(t, `[
		{"op":"replace","path":"/metadata/title","value":"Web, requests and errors"},
		{"op":"add","path":"/spec/panels/errors","value":{"title":"Errors","kind":"stat","queries":[{"refId":"A","store":"prometheus","expr":"sum(rate(http_errors_total[5m]))"}]}},
		{"op":"add","path":"/spec/layout/items/-","value":{"panel":"errors","x":12,"y":0,"w":12,"h":8}},
		{"op":"test","path":"/metadata/version","value":1}
	]`)
	rec, got := hs.patchDoc(writer, id, map[string]any{"version": 1, "operations": ops, "message": "Add the errors"})
	if rec.Code != http.StatusOK {
		t.Fatalf("patch = %d %s", rec.Code, rec.Body.String())
	}
	m := got.Dashboard.Metadata
	if m.ID != id || m.Version != 2 || m.Title != "Web, requests and errors" || got.Visibility != "shared" {
		t.Fatalf("patched metadata %+v visibility %q", m, got.Visibility)
	}
	if len(got.Dashboard.Spec.Panels) != 2 || got.Dashboard.Spec.Panels["errors"].Kind != "stat" || len(got.Dashboard.Spec.Layout.Items) != 2 {
		t.Fatalf("patched spec %+v", got.Dashboard.Spec)
	}
	want := created.Dashboard
	want.Metadata.Title, want.Metadata.Version = m.Title, 2
	want.Spec.Panels = map[string]model.Panel{"req-rate": want.Spec.Panels["req-rate"], "errors": got.Dashboard.Spec.Panels["errors"]}
	want.Spec.Layout.Items = append(append([]model.LayoutItem{}, want.Spec.Layout.Items...), got.Dashboard.Spec.Layout.Items[1])
	if d := differ(t, value(t, got.Dashboard), value(t, want)); len(d) > 0 {
		t.Fatalf("the patch changed more than its operations: %v", d)
	}
	row := one(t, hs.rows.take())
	if row.Action != ActionUpdate || row.Result != audit.ResultSuccess || row.TargetID != id || row.Cluster != "c1" {
		t.Fatalf("row = %+v", row)
	}
	if field(t, row.Before, "version") != float64(1) || field(t, row.After, "version") != float64(2) || field(t, row.After, "operations") != float64(4) {
		t.Fatalf("row before %s after %s", row.Before, row.After)
	}
	if strings.Contains(string(row.After), "http_errors_total") || strings.Contains(string(row.After), "Errors") {
		t.Fatalf("the row holds the dashboard's text: %s", row.After)
	}
}

// A person who may write a cluster's dashboards but not read them gets nothing of one back from an update or a patch:
// no document, no version, no document error, and nothing stored.
func TestAWriterWhoCannotReadTheClusterPatchesOrUpdatesNothing(t *testing.T) {
	writesNoRead := auth.TokenPayload{UserID: "u-wn", Perms: auth.PermissionMatrix{"c1": {"resource.dashboard.write"}}}
	title := `[{"op":"replace","path":"/metadata/title","value":"T"}]`
	for _, c := range []struct {
		name   string
		method string
		body   func(d model.Dashboard) any
	}{
		{"patch at another version", http.MethodPatch, func(model.Dashboard) any {
			return map[string]any{"version": 99, "operations": operations(t, title)}
		}},
		{"patch at the version", http.MethodPatch, func(model.Dashboard) any {
			return map[string]any{"version": 1, "operations": operations(t, title)}
		}},
		{"patch of a bad operation", http.MethodPatch, func(model.Dashboard) any {
			return map[string]any{"version": 1, "operations": operations(t, `[{"op":"remove","path":"/spec/nothing"}]`)}
		}},
		{"update", http.MethodPut, func(d model.Dashboard) any {
			d.Metadata.Title = "T"
			return map[string]any{"dashboard": d}
		}},
	} {
		t.Run(c.name, func(t *testing.T) {
			hs := newHarness(t)
			created := hs.create(writer, doc("web"), "shared").Dashboard
			hs.rows.take()
			rec := hs.do(writesNoRead, c.method, "/"+created.Metadata.ID, c.body(created))
			out := rec.Body.String()
			if rec.Code != http.StatusForbidden || strings.Contains(out, "c1") || strings.Contains(out, "spec") || strings.Contains(out, "version") {
				t.Fatalf("%s = %d %s", c.method, rec.Code, out)
			}
			row := one(t, hs.rows.take())
			if row.Action != ActionUpdate || row.Result != audit.ResultFailure || row.Error != errPermission ||
				field(t, row.After, "permission") != PermRead || row.TargetID != created.Metadata.ID {
				t.Fatalf("row = %+v after %s", row, row.After)
			}
			if hs.store.rows[created.Metadata.ID].Doc.Metadata.Version != 1 {
				t.Fatal("a refused write was stored")
			}
		})
	}
}

func TestAPatchKeepsTheIdTheVersionAndTheVisibility(t *testing.T) {
	hs := newHarness(t)
	id := hs.create(writer, doc("web"), "private").Dashboard.Metadata.ID
	ops := operations(t, `[{"op":"replace","path":"/metadata/id","value":"00000000-0000-4000-8000-999999999999"},{"op":"replace","path":"/metadata/version","value":99}]`)
	rec, got := hs.patchDoc(writer, id, map[string]any{"version": 1, "operations": ops})
	if rec.Code != http.StatusOK || got.Dashboard.Metadata.ID != id || got.Dashboard.Metadata.Version != 2 || got.Visibility != "private" {
		t.Fatalf("patch = %d %s", rec.Code, rec.Body.String())
	}
	if len(hs.store.rows) != 1 {
		t.Fatalf("%d dashboards stored, want 1", len(hs.store.rows))
	}
}

// The permission table of an update, for a patch: the same people get the same answers and rows.
func TestAPatchAsksWhatAnUpdateAsks(t *testing.T) {
	for _, c := range []struct {
		name   string
		who    auth.TokenPayload
		ops    string
		status int
		code   string
	}{
		{"the owner", writer, `[{"op":"replace","path":"/metadata/title","value":"T"}]`, http.StatusOK, ""},
		{"another writer of the cluster", otherWriter, `[{"op":"replace","path":"/metadata/title","value":"T"}]`, http.StatusOK, ""},
		{"read only", reader, `[{"op":"replace","path":"/metadata/title","value":"T"}]`, http.StatusForbidden, errPermission},
		{"no dashboard permission", nobody, `[{"op":"replace","path":"/metadata/title","value":"T"}]`, http.StatusNotFound, errNotFound},
		{"a writer of another cluster", elsewhere, `[{"op":"replace","path":"/metadata/title","value":"T"}]`, http.StatusNotFound, errNotFound},
		{"a grant limited to namespaces", limited, `[{"op":"replace","path":"/metadata/title","value":"T"}]`, http.StatusForbidden, errNamespaceLimited},
		{"an admin", admin, `[{"op":"replace","path":"/metadata/title","value":"T"}]`, http.StatusOK, ""},
	} {
		t.Run(c.name, func(t *testing.T) {
			hs := newHarness(t)
			id := hs.create(writer, doc("web"), "shared").Dashboard.Metadata.ID
			rec, _ := hs.patchDoc(c.who, id, map[string]any{"version": 1, "operations": operations(t, c.ops)})
			if rec.Code != c.status {
				t.Fatalf("patch = %d %s, want %d", rec.Code, rec.Body.String(), c.status)
			}
			row := one(t, hs.rows.take())
			if row.Action != ActionUpdate || row.Error != c.code || row.TargetID != id || row.ActorUserID != c.who.UserID {
				t.Fatalf("row = %+v, want error %q", row, c.code)
			}
			if c.status != http.StatusOK && hs.store.rows[id].Doc.Metadata.Version != 1 {
				t.Fatal("a refused patch was stored")
			}
		})
	}
	t.Run("another's private dashboard is not there", func(t *testing.T) {
		hs := newHarness(t)
		id := hs.create(writer, doc("web"), "private").Dashboard.Metadata.ID
		rec, _ := hs.patchDoc(otherWriter, id, map[string]any{"version": 1, "operations": operations(t, `[{"op":"remove","path":"/metadata/tags"}]`)})
		if rec.Code != http.StatusNotFound || one(t, hs.rows.take()).Error != errNotFound {
			t.Fatalf("patch = %d %s", rec.Code, rec.Body.String())
		}
	})
}

func TestAPatchOfAnOlderVersionIsAConflict(t *testing.T) {
	hs := newHarness(t)
	id := hs.create(writer, doc("web"), "shared").Dashboard.Metadata.ID
	if rec, _ := hs.patchDoc(writer, id, map[string]any{"version": 1, "operations": operations(t, `[{"op":"replace","path":"/metadata/title","value":"Two"}]`)}); rec.Code != http.StatusOK {
		t.Fatalf("first patch = %d", rec.Code)
	}
	hs.rows.take()
	rec, _ := hs.patchDoc(otherWriter, id, map[string]any{"version": 1, "operations": operations(t, `[{"op":"replace","path":"/metadata/title","value":"Three"}]`)})
	if rec.Code != http.StatusConflict || !strings.Contains(detail(t, rec), "at version 2, not 1") {
		t.Fatalf("patch of version 1 = %d %s", rec.Code, rec.Body.String())
	}
	row := one(t, hs.rows.take())
	if row.Error != errVersionConflict || field(t, row.After, "asked") != float64(1) || field(t, row.After, "current") != float64(2) {
		t.Fatalf("row = %+v after %s", row, row.After)
	}
	if hs.store.rows[id].Doc.Metadata.Title != "Two" {
		t.Fatal("the conflicting patch was stored")
	}
}

func TestAPatchThatCannotApplyOrMakesNoDashboardIsRefusedWithWhy(t *testing.T) {
	for _, c := range []struct {
		name, body, path, says string
	}{
		{"no version", `{"operations":[{"op":"remove","path":"/metadata/tags"}]}`, "version", "is required"},
		{"no operations", `{"version":1,"operations":[]}`, "operations", "is required"},
		{"an operation that fails", `{"version":1,"operations":[{"op":"remove","path":"/spec/panels/nope"}]}`, "operations", `operation 0: nothing is at "/spec/panels/nope"`},
		{"a test that fails", `{"version":1,"operations":[{"op":"test","path":"/metadata/title","value":"Other"}]}`, "operations", "test failed"},
		{"a field no dashboard has", `{"version":1,"operations":[{"op":"add","path":"/spec/script","value":"x"}]}`, "operations", "is not a dashboard"},
		{"a document the check refuses", `{"version":1,"operations":[{"op":"replace","path":"/metadata/name","value":"Not A Name!"}]}`, "metadata.name", ""},
		{"a field the body has not", `{"version":1,"operations":[{"op":"remove","path":"/metadata/tags"}],"dashboard":{}}`, "", "is not a JSON body"},
		{"a long message", `{"version":1,"operations":[{"op":"remove","path":"/metadata/tags"}],"message":"` + strings.Repeat("m", maxMessage+1) + `"}`, "message", "at most"},
	} {
		t.Run(c.name, func(t *testing.T) {
			hs := newHarness(t)
			id := hs.create(writer, doc("web"), "shared").Dashboard.Metadata.ID
			rec := hs.do(writer, http.MethodPatch, "/"+id, c.body)
			if rec.Code != http.StatusBadRequest {
				t.Fatalf("patch = %d %s", rec.Code, rec.Body.String())
			}
			var answer struct {
				Problems []model.Problem `json:"problems"`
			}
			if err := json.Unmarshal(rec.Body.Bytes(), &answer); err != nil {
				t.Fatal(err)
			}
			found := false
			for _, p := range answer.Problems {
				found = found || (p.Path == c.path && strings.Contains(p.Message, c.says))
			}
			if !found {
				t.Fatalf("problems %+v, want one at %q saying %q", answer.Problems, c.path, c.says)
			}
			row := one(t, hs.rows.take())
			if row.Action != ActionUpdate || row.Error != errInvalid {
				t.Fatalf("row = %+v", row)
			}
			if hs.store.rows[id].Doc.Metadata.Version != 1 {
				t.Fatal("a refused patch was stored")
			}
		})
	}
}

func TestThePreviewIsTheImportWithoutTheWrite(t *testing.T) {
	classic := readFixture(t, "corpus/kube-prometheus/apiserver.json")
	body := map[string]any{"grafana": json.RawMessage(classic), "folder": "team-a", "cluster": "c1", "visibility": "shared"}
	hs := newHarness(t)
	rec := hs.do(reader, http.MethodPost, "/import/preview", body)
	if rec.Code != http.StatusOK {
		t.Fatalf("preview = %d %.300s", rec.Code, rec.Body.String())
	}
	var preview previewAnswer
	if err := json.Unmarshal(rec.Body.Bytes(), &preview); err != nil {
		t.Fatal(err)
	}
	if !preview.Valid || len(preview.Problems) != 0 || preview.Dashboard == nil || preview.Report == nil || preview.Visibility != "shared" {
		t.Fatalf("preview = %+v", preview)
	}
	if preview.Dashboard.Metadata.ID != "" || preview.Dashboard.Metadata.Version != 0 {
		t.Fatalf("a preview has an id or a version: %+v", preview.Dashboard.Metadata)
	}
	if len(hs.store.rows) != 0 || len(hs.rows.take()) != 0 {
		t.Fatal("the preview stored a dashboard or wrote a row")
	}
	irec, imported := hs.importDoc(writer, body)
	if irec.Code != http.StatusCreated {
		t.Fatalf("import = %d", irec.Code)
	}
	stored := imported.Dashboard
	stored.Metadata.ID, stored.Metadata.Version = "", 0
	if d := differ(t, value(t, stored), value(t, *preview.Dashboard)); len(d) > 0 {
		t.Fatalf("the preview is not what the import stored: %v", d)
	}
	if d := differ(t, value(t, imported.Report), value(t, *preview.Report)); len(d) > 0 {
		t.Fatalf("the preview's report is not the import's: %v", d)
	}
}

func TestThePreviewAnswersTheImportsProblemsAndAsksRead(t *testing.T) {
	hs := newHarness(t)
	if rec := hs.do(nobody, http.MethodPost, "/import/preview", map[string]any{"grafana": map[string]any{}}); rec.Code != http.StatusForbidden {
		t.Fatalf("no read = %d", rec.Code)
	}
	for _, c := range []struct{ name, body, path string }{
		{"no grafana", `{"cluster":"c1"}`, "grafana"},
		{"not a dashboard", `{"grafana":{"foo":1}}`, "grafana"},
		{"a visibility that is none", `{"grafana":{"title":"Small","schemaVersion":39,"panels":[]},"visibility":"public"}`, "visibility"},
		{"not this route's body", `{"grafana":{},"extra":1}`, ""},
	} {
		rec := hs.do(reader, http.MethodPost, "/import/preview", c.body)
		var preview previewAnswer
		if rec.Code != http.StatusOK || json.Unmarshal(rec.Body.Bytes(), &preview) != nil || preview.Valid {
			t.Fatalf("%s: preview = %d %s", c.name, rec.Code, rec.Body.String())
		}
		found := false
		for _, p := range preview.Problems {
			found = found || p.Path == c.path
		}
		if !found {
			t.Fatalf("%s: problems %+v, want one at %q", c.name, preview.Problems, c.path)
		}
	}
	if rec := hs.do(reader, http.MethodPost, "/import/preview", padded(t, MaxImportBytes+1)); rec.Code != http.StatusRequestEntityTooLarge {
		t.Fatalf("a body past 1 MiB = %d", rec.Code)
	}
	if len(hs.store.rows) != 0 || len(hs.rows.take()) != 0 {
		t.Fatal("a preview stored a dashboard or wrote a row")
	}
}
