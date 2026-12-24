package api

import (
	"encoding/json"
	"net/http"
	"testing"
)

func sameJSONText(a, b []byte) bool {
	var x, y any
	if json.Unmarshal(a, &x) != nil || json.Unmarshal(b, &y) != nil {
		return false
	}
	ax, _ := json.Marshal(x)
	by, _ := json.Marshal(y)
	return string(ax) == string(by)
}

// The export refuses a grant limited to namespaces ("the copy would run in a Grafana without the query pool's
// namespaces", docs: "Export ... refused to a grant limited to namespaces"). Since V9 the same grant reads the
// dashboard; its read and the read of a version leave out source.raw, the Grafana JSON it was imported from, which the
// export would give. A grant of the whole cluster reads it.
func TestAGrantLimitedToNamespacesGetsNoGrafanaJSONTheExportRefusesIt(t *testing.T) {
	hs := newHarness(t)
	raw := readFixture(t, "corpus/kube-prometheus/apiserver.json")
	rec, got := hs.importDoc(writer, map[string]any{"grafana": json.RawMessage(raw), "cluster": "c1", "visibility": "shared"})
	if rec.Code != http.StatusCreated {
		t.Fatalf("import = %d", rec.Code)
	}
	hs.rows.take()
	id := got.Dashboard.Metadata.ID
	if exp, _ := hs.export(limited, id, "classic"); exp.Code != http.StatusForbidden {
		t.Fatalf("the limited grant's export = %d, want the documented 403", exp.Code)
	}
	for _, path := range []string{"/" + id, "/" + id + "/versions/1"} {
		read := hs.do(limited, http.MethodGet, path, nil)
		if read.Code != http.StatusOK {
			t.Fatalf("the limited grant's GET %s = %d", path, read.Code)
		}
		e := readEnvelope(t, read.Body.Bytes())
		if e.Dashboard.Source == nil || e.Dashboard.Source.Kind == "" {
			t.Errorf("GET %s: the limited grant reads no source kind: %+v", path, e.Dashboard.Source)
		} else if len(e.Dashboard.Source.Raw) > 0 {
			t.Errorf("GET %s: a grant limited to namespaces, refused the export, reads the Grafana JSON (%d bytes) in source.raw", path, len(e.Dashboard.Source.Raw))
		}
		whole := readEnvelope(t, hs.do(reader, http.MethodGet, path, nil).Body.Bytes())
		if whole.Dashboard.Source == nil || !sameJSONText(whole.Dashboard.Source.Raw, raw) {
			t.Errorf("GET %s: a grant of the whole cluster does not read the Grafana JSON it was imported from", path)
		}
	}
}
