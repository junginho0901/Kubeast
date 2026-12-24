package api

import (
	"encoding/json"
	"fmt"
	"net/http"
	"testing"

	"github.com/junginho0901/kubeast/services/pkg/limits"
)

// A copy operation whose path is inside what it copies doubles that value, and nothing bounds the document a patch
// builds: sixteen copies of a 30-byte options object in a body of about 1.5 KiB make a dashboard of about 2 MiB, more
// than a create, an update or an import can send (limits.DefaultMaxBody, MaxImportBytes), and thirty would ask
// jsonpatch.Apply for 2^30 times those bytes in memory before any check runs.
func TestAPatchCannotBuildADashboardLargerThanASaveCanSend(t *testing.T) {
	hs := newHarness(t)
	id := hs.create(writer, doc("web"), "shared").Dashboard.Metadata.ID
	ops := []map[string]any{{"op": "add", "path": "/spec/panels/req-rate/options", "value": map[string]any{"k": "0123456789abcdef"}}}
	for i := 0; i < 16; i++ {
		ops = append(ops, map[string]any{"op": "copy", "from": "/spec/panels/req-rate/options", "path": fmt.Sprintf("/spec/panels/req-rate/options/c%d", i)})
	}
	body, err := json.Marshal(map[string]any{"version": 1, "operations": ops})
	if err != nil {
		t.Fatal(err)
	}
	rec := hs.do(writer, http.MethodPatch, "/"+id, string(body))
	stored, err := json.Marshal(hs.store.rows[id].Doc)
	if err != nil {
		t.Fatal(err)
	}
	if rec.Code == http.StatusOK || len(stored) > limits.DefaultMaxBody {
		t.Fatalf("a patch body of %d bytes was answered %d and the stored dashboard is %d bytes; a save sends at most %d",
			len(body), rec.Code, len(stored), limits.DefaultMaxBody)
	}
}
