package api

import (
	"encoding/json"
	"net/http"
	"strings"
	"testing"
)

const sharedWithConstant = `{"title":"Shared","schemaVersion":39,
 "__inputs":[{"name":"VAR_ENV","type":"constant","label":"Environment","description":"which one","value":"prod"}],
 "templating":{"list":[{"name":"env","type":"constant","query":"${VAR_ENV}"}]},
 "panels":[{"id":1,"type":"stat","title":"Up","gridPos":{"x":0,"y":0,"w":6,"h":4},"targets":[{"refId":"A","expr":"up{env=\"${VAR_ENV}\"}"}]}]}`

// A constant a shared file leaves out takes the value sent, else the file's default, in the preview and in the import;
// a name the file does not ask for is refused.
func TestAnImportFillsTheConstantsOfASharedFile(t *testing.T) {
	hs := newHarness(t)
	rec := hs.do(reader, http.MethodPost, "/import/preview", map[string]any{"grafana": json.RawMessage(sharedWithConstant), "cluster": "c1"})
	var pv previewAnswer
	if err := json.Unmarshal(rec.Body.Bytes(), &pv); err != nil || !pv.Valid || pv.Report == nil || len(pv.Report.Inputs) != 1 {
		t.Fatalf("preview = %d %s", rec.Code, rec.Body.String())
	}
	if in := pv.Report.Inputs[0]; in.Name != "VAR_ENV" || in.Value != "prod" || !in.Used || in.Label != "Environment" {
		t.Fatalf("input: %+v", in)
	}
	rec, got := hs.importDoc(writer, map[string]any{"grafana": json.RawMessage(sharedWithConstant), "cluster": "c1", "inputs": map[string]string{"VAR_ENV": "stage"}})
	if rec.Code != http.StatusCreated {
		t.Fatalf("import = %d %s", rec.Code, rec.Body.String())
	}
	body, _ := json.Marshal(got.Dashboard.Spec)
	if strings.Contains(string(body), "${VAR_ENV}") || !strings.Contains(string(body), `up{env=\"stage\"}`) {
		t.Fatalf("not filled: %s", body)
	}
	if len(got.Report.Inputs) != 1 || got.Report.Inputs[0].Value != "stage" {
		t.Fatalf("report inputs: %+v", got.Report.Inputs)
	}
	rec = hs.do(writer, http.MethodPost, "/import", map[string]any{"grafana": json.RawMessage(sharedWithConstant), "cluster": "c1", "inputs": map[string]string{"VAR_NOPE": "x"}})
	if rec.Code != http.StatusBadRequest || !strings.Contains(rec.Body.String(), "inputs.VAR_NOPE") {
		t.Fatalf("an unknown name = %d %s", rec.Code, rec.Body.String())
	}
}
