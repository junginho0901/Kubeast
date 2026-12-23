package grafana

import (
	"encoding/json"
	"strings"
	"testing"
)

// Every id of the console's engine (frontend transforms/index.ts RUN_TRANSFORMS) is reported as run.
func TestImport_EveryRunTransformIsReportedAsRun(t *testing.T) {
	for _, id := range []string{"smoothing", "groupToNestedTable", "heatmap", "configFromData", "fieldLookup", "spatial"} {
		src := `{"title":"t","panels":[{"id":1,"type":"table","title":"p","transformations":[{"id":"` + id + `","options":{}}]}]}`
		_, rep, err := Import([]byte(src))
		if err != nil {
			t.Fatalf("%s: %v", id, err)
		}
		out, _ := json.Marshal(rep.Unsupported)
		if strings.Contains(string(out), "transformation") {
			t.Errorf("%s is reported as not run: %s", id, out)
		}
	}
}
