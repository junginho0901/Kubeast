package api

import (
	"encoding/json"
	"net/http"
	"testing"

	"github.com/junginho0901/kubeast/services/dashboards-service-go/internal/model"
)

// problemPaths is the paths of a refusal's or a check's problems.
func problemPaths(t *testing.T, body []byte) []string {
	t.Helper()
	var got struct {
		Problems []model.Problem `json:"problems"`
	}
	if err := json.Unmarshal(body, &got); err != nil {
		t.Fatalf("%s: %v", body, err)
	}
	var paths []string
	for _, p := range got.Problems {
		paths = append(paths, p.Path)
	}
	return paths
}

// A text holding U+0000 anywhere a write stores it, the document, the version's message or an import's source, is a
// 400 naming it with the invalid row; the check answers the same problems.
func TestATextHoldingNulIsRefusedWhereverItIsStored(t *testing.T) {
	hs := newHarness(t)
	d := doc("web")
	p := d.Spec.Panels["req-rate"]
	p.Title = "Requests\x00"
	d.Spec.Panels["req-rate"] = p
	body, _ := json.Marshal(d)
	rec := hs.do(reader, http.MethodPost, "/validate", string(body))
	if got := problemPaths(t, rec.Body.Bytes()); len(got) != 1 || got[0] != "spec.panels.req-rate.title" {
		t.Fatalf("the check = %d %s", rec.Code, rec.Body.String())
	}
	rec = hs.do(writer, http.MethodPost, "/", map[string]any{"dashboard": d})
	if got := problemPaths(t, rec.Body.Bytes()); rec.Code != http.StatusBadRequest || len(got) != 1 || got[0] != "spec.panels.req-rate.title" {
		t.Fatalf("the create = %d %s", rec.Code, rec.Body.String())
	}
	if row := one(t, hs.rows.take()); row.Action != ActionCreate || row.Error != errInvalid {
		t.Fatalf("its row = %+v", row)
	}

	rec = hs.do(writer, http.MethodPost, "/", map[string]any{"dashboard": doc("web"), "message": "first\x00"})
	if got := problemPaths(t, rec.Body.Bytes()); rec.Code != http.StatusBadRequest || len(got) != 1 || got[0] != "message" {
		t.Fatalf("a create with such a message = %d %s", rec.Code, rec.Body.String())
	}
	hs.rows.take()
	created := hs.create(writer, doc("web"), "shared")
	rec = hs.do(writer, http.MethodPost, "/"+created.Dashboard.Metadata.ID+"/versions/1/restore", map[string]any{"message": "again\x00"})
	if got := problemPaths(t, rec.Body.Bytes()); rec.Code != http.StatusBadRequest || len(got) != 1 || got[0] != "message" {
		t.Fatalf("a restore with such a message = %d %s", rec.Code, rec.Body.String())
	}
	if row := one(t, hs.rows.take()); row.Action != ActionRestore || row.Error != errInvalid {
		t.Fatalf("its row = %+v", row)
	}

	src := json.RawMessage(`{"title":"Small","schemaVersion":39,"panels":[{"id":1,"type":"stat","title":"Up","gridPos":{"x":0,"y":0,"w":6,"h":4},` +
		`"targets":[{"refId":"A","expr":"up"}],"x-kept":"a\u0000b"}]}`)
	rec, _ = hs.importDoc(writer, map[string]any{"grafana": src, "cluster": "c1"})
	got := problemPaths(t, rec.Body.Bytes())
	if rec.Code != http.StatusBadRequest || len(got) != 2 || got[0] != "source.raw.panels[0].x-kept" || got[1] != "spec.panels.p1.ext.x-kept" {
		t.Fatalf("an import holding one = %d %s", rec.Code, rec.Body.String())
	}
	if row := one(t, hs.rows.take()); row.Action != ActionImport || row.Error != errInvalid {
		t.Fatalf("its row = %+v", row)
	}
}
