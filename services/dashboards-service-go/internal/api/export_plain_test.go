package api

import (
	"net/http"
	"runtime/debug"
	"strings"
	"testing"

	"github.com/junginho0901/kubeast/services/dashboards-service-go/internal/model"
)

// An export of a dashboard stored at the cap whose text is all < is written without HTML escapes from the start: the
// Grafana writer used to escape each < in six bytes before the answer turned them back, a read holding about 100 MiB of
// the pod's 256 MiB. Now the heap objects of one export stay within what a plain text takes, and the answer holds no
// escape the writer made.
func TestAnExportOfADashboardFullOfLessThanSignsHoldsNoMoreThanAPlainOne(t *testing.T) {
	hs := newHarness(t)
	old := debug.SetMemoryLimit(230 << 20)
	defer debug.SetMemoryLimit(old)
	const id = "00000000-0000-4000-8000-000000000906"
	storeAtTheCap(t, hs, id, "<")
	for _, format := range []string{"classic", "v2"} {
		path := "/" + id + "/export?format=" + format
		p := heapPeak(t, hs, 1, path)
		t.Logf("one GET %s of a dashboard of %d bytes of <: heap objects peaked %d MiB above the start", path, model.MaxStoredBytes, p>>20)
		if limit := uint64(64 << 20); p > limit {
			t.Errorf("one GET %s of a dashboard of < at the stored cap peaked at %d MiB of heap objects, past %d MiB", path, p>>20, limit>>20)
		}
		rec := hs.do(reader, http.MethodGet, path, nil)
		if rec.Code != http.StatusOK {
			t.Fatalf("GET %s = %d", path, rec.Code)
		}
		if n := rec.Body.Len(); n > model.MaxStoredBytes+answerMargin {
			t.Errorf("GET %s answers %d bytes, past the cap and %d", path, n, answerMargin)
		}
		if strings.Contains(strings.ToLower(rec.Body.String()), "\\"+"u003c") {
			t.Errorf("GET %s answers an escaped <", path)
		}
	}
}
