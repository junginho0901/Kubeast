package api

import (
	"net/http"
	"strings"
	"testing"

	"github.com/junginho0901/kubeast/services/dashboards-service-go/internal/jsonpatch"
)

// The route takes at most jsonpatch.MaxOperations (100) operations, which ai-service's builder check holds a patch to
// before its card (dashboard_builder.MAX_OPERATIONS, tests/test_dashboard_builder_refusals.py reads this constant).
func TestAPatchOfMoreThanAHundredOperationsIsRefusedByTheRoute(t *testing.T) {
	hs := newHarness(t)
	created := hs.create(writer, doc("web"), "shared")
	id := created.Dashboard.Metadata.ID
	ops := make([]map[string]any, 0, jsonpatch.MaxOperations+1)
	for i := 0; i <= jsonpatch.MaxOperations; i++ {
		ops = append(ops, map[string]any{"op": "replace", "path": "/metadata/title", "value": "Web " + strings.Repeat("x", i%5)})
	}
	rec := hs.do(writer, http.MethodPatch, "/"+id, map[string]any{"version": 1, "operations": ops})
	hs.rows.take()
	if rec.Code != http.StatusBadRequest {
		t.Fatalf("a patch of %d operations = %d, want 400", len(ops), rec.Code)
	}
	rec = hs.do(writer, http.MethodPatch, "/"+id, map[string]any{"version": 1, "operations": ops[:jsonpatch.MaxOperations]})
	hs.rows.take()
	if rec.Code != http.StatusOK {
		t.Fatalf("a patch of %d operations = %d %s, want 200", jsonpatch.MaxOperations, rec.Code, rec.Body.String())
	}
}
