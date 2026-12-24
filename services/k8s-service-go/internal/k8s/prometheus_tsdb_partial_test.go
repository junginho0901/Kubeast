package k8s

import (
	"sync/atomic"
	"testing"
)

// A status made from part of the store says so and is not kept: the next press reads the store again.
func TestAPartialTSDBStatusIsSaidAndNotKept(t *testing.T) {
	var asked, partial atomic.Int32
	partial.Store(1)
	s := proxyAnswering(t, func() (int, string) {
		asked.Add(1)
		mark := `"isPartial":false,`
		if partial.Load() == 1 {
			mark = `"isPartial":true,`
		}
		return 200, `{"status":"success",` + mark + `"data":` + tsdbBody + `}`
	})
	forgetTSDB()
	read := func() *PromTSDBStatus {
		t.Helper()
		status, _, err := s.PrometheusTSDBStatus(metricsReader("a"))
		if err != nil || status == nil {
			t.Fatal(status, err)
		}
		return status
	}
	if !read().Partial || !read().Partial || asked.Load() != 2 {
		t.Errorf("a partial status: asked %d times for two reads", asked.Load())
	}
	partial.Store(0)
	if read().Partial || read().Partial || asked.Load() != 3 {
		t.Errorf("a whole status: asked %d times in all", asked.Load())
	}
}
