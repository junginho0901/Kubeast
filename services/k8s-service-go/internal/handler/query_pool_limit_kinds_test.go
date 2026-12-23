package handler

import (
	"net/http"
	"net/url"
	"strings"
	"testing"

	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/k8s"
)

// Two limits answer 422 and the panel shows the server's words, so the words must tell them apart: the metrics store that
// stopped a query is not the pool refusing an answer of more than 500,000 samples.
func TestTheTwoQueryLimitsAnswer422InDifferentWords(t *testing.T) {
	// the store's words are the ones the pool answers when a real store says 503 timeout, read through the pool's own path
	h, _ := newLimitAPI(t, http.StatusServiceUnavailable, `{"status":"error","errorType":"timeout","error":"query timed out in expression evaluation"}`)
	w := poolGet(h, (*Handler).PoolPrometheusQueryRange, limitRange+url.QueryEscape(`up`))
	if w.Code != http.StatusUnprocessableEntity {
		t.Fatalf("store: status %d, want 422: %s", w.Code, w.Body.String())
	}
	storeBody := w.Body.String()
	if !strings.Contains(storeBody, "the metrics store stopped this query") || strings.Contains(storeBody, "500,000") {
		t.Errorf("the store's words: %q", storeBody)
	}
	pool := k8s.ErrTooManySamples
	if got := statusForError(pool); got != http.StatusUnprocessableEntity {
		t.Errorf("pool: status %d, want 422", got)
	}
	if !strings.Contains(pool.Error(), "500,000 samples") || strings.Contains(pool.Error(), "metrics store") {
		t.Errorf("the pool's words: %q", pool.Error())
	}
}
