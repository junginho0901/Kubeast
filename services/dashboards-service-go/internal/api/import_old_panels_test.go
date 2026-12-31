package api

import (
	"fmt"
	"net/http"
	"strings"
	"testing"
	"time"
)

// An old table whose column styles would make the dashboard too large once written the new way comes in with them left
// as they were, and says so.
func TestAnOldPanelTooLargeToMoveStillImports(t *testing.T) {
	hs := newHarness(t)
	for _, n := range []int{4000} {
		styles := make([]any, n)
		for i := range styles {
			styles[i] = map[string]any{"pattern": fmt.Sprintf("column %d", i), "type": "number", "unit": "bytes", "alias": strings.Repeat("a", 40)}
		}
		file := map[string]any{"title": "x", "schemaVersion": 39, "panels": []any{map[string]any{"type": "table-old", "id": 1, "title": "t", "styles": styles}}}
		start := time.Now()
		rec := hs.do(reader, http.MethodPost, "/import/preview", map[string]any{"grafana": file, "cluster": "c1"})
		t.Logf("%d column styles: preview %v", n, time.Since(start))
		if rec.Code != http.StatusOK || !strings.Contains(rec.Body.String(), `"valid":true`) || !strings.Contains(rec.Body.String(), "too large to store") {
			t.Fatalf("%d styles: %d %.600s", n, rec.Code, rec.Body.String())
		}
	}
}
