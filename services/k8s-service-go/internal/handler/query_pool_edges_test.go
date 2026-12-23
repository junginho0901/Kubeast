package handler

import (
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"sync"
	"testing"
	"time"
)

// A store that keeps its word: it stops a query when the timeout it was sent runs out and says so with a 503 timeout. The
// pool sent the timeout it was set to, the answer came about then and was a 422 in words that say what to change.
func TestAStoreThatStopsAtTheTimeItWasSentIsAnswered422WhenItDoes(t *testing.T) {
	var mu sync.Mutex
	var sent []string
	store := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		q := r.URL.Query()
		if q.Get("query") == "" || q.Get("query") == "1" {
			_, _ = w.Write([]byte(`{"status":"success","data":{"resultType":"vector","result":[]}}`))
			return
		}
		mu.Lock()
		sent = append(sent, q.Get("timeout"))
		mu.Unlock()
		d, err := time.ParseDuration(q.Get("timeout"))
		if err != nil {
			t.Errorf("the store was sent timeout %q", q.Get("timeout"))
			d = time.Second
		}
		time.Sleep(d - 100*time.Millisecond)
		w.WriteHeader(http.StatusServiceUnavailable)
		_, _ = w.Write([]byte(`{"status":"error","errorType":"timeout","error":"query timed out in expression evaluation"}`))
	}))
	t.Cleanup(store.Close)
	t.Setenv("PROMETHEUS_ENABLED", "true")
	t.Setenv("PROMETHEUS_URL", store.URL)
	t.Setenv("PROMETHEUS_SERVICE", "")
	t.Setenv("PROMETHEUS_CLUSTER_LABEL", "")
	t.Setenv("QUERY_POOL_STORE_TIMEOUT_SECONDS", "1")
	api := httptest.NewServer(http.NotFoundHandler())
	t.Cleanup(api.Close)
	h := metricsHandler(t, api.URL)

	began := time.Now()
	w := poolGet(h, (*Handler).PoolPrometheusQueryRange, limitRange+url.QueryEscape(`count({__name__=~".+"})`))
	took := time.Since(began)
	if w.Code != http.StatusUnprocessableEntity || !strings.Contains(w.Body.String(), "time limit") {
		t.Fatalf("%d %s", w.Code, w.Body.String())
	}
	if took < 800*time.Millisecond || took > 5*time.Second {
		t.Fatalf("the answer came after %v, want about the 1 s the store was sent", took)
	}
	mu.Lock()
	defer mu.Unlock()
	if len(sent) != 1 || sent[0] != "1s" {
		t.Fatalf("the store was sent timeout %v, want [1s]", sent)
	}
}

// Of an answer that is not a store's limit, only a 503 whose errorType is timeout is one for time: a 503 of another type
// (the store busy, a read cancelled) and a 400 or 500 that carries the word timeout are the store failing, not a query
// too heavy, and no answer says "narrower selector".
func TestOnlyA503TimeoutIsTheStoresTimeLimit(t *testing.T) {
	cases := []struct {
		name   string
		status int
		body   string
	}{
		{"503 unavailable", http.StatusServiceUnavailable, `{"status":"error","errorType":"unavailable","error":"query timed out in expression evaluation"}`},
		{"503 canceled", http.StatusServiceUnavailable, `{"status":"error","errorType":"canceled","error":"query timed out in expression evaluation"}`},
		{"400 timeout", http.StatusBadRequest, `{"status":"error","errorType":"timeout","error":"query timed out in expression evaluation"}`},
		{"500 timeout", http.StatusInternalServerError, `{"status":"error","errorType":"timeout","error":"query timed out in expression evaluation"}`},
	}
	paths := map[string]func(*testing.T, int, string) *Handler{
		"through the API server proxy": func(t *testing.T, status int, body string) *Handler { h, _ := newLimitAPI(t, status, body); return h },
		"external store":               newExternalLimitHandler,
	}
	reads := map[string]struct {
		serve func(*Handler, http.ResponseWriter, *http.Request)
		url   string
	}{
		"range":   {(*Handler).PoolPrometheusQueryRange, limitRange + url.QueryEscape(`up`)},
		"instant": {(*Handler).PoolPrometheusQuery, "/api/v1/prometheus/query?query=" + url.QueryEscape(`up`)},
	}
	for pname, make := range paths {
		for rname, r := range reads {
			for _, c := range cases {
				t.Run(pname+"/"+rname+"/"+c.name, func(t *testing.T) {
					h := make(t, c.status, c.body)
					w := poolGet(h, r.serve, r.url)
					if w.Code == http.StatusUnprocessableEntity || strings.Contains(w.Body.String(), "narrower selector") {
						t.Fatalf("taken for a limit: %d %s", w.Code, w.Body.String())
					}
				})
			}
		}
	}
}

// A slow read that ended on the store's own timeout in words other than a 503 timeout, or on a store that failed, says
// how: outcome timeout or error, and the samples it never learned are -1.
func TestASlowPoolReadSaysTimeoutOrErrorAndNoSamples(t *testing.T) {
	for _, c := range []struct {
		name    string
		status  int
		body    string
		outcome string
		make    func(*testing.T, int, string) *Handler
	}{
		// the external store's own words reach the error, so a 504 that says it timed out is a timeout
		{"timeout", http.StatusGatewayTimeout, `upstream request timed out`, "outcome=timeout", newExternalLimitHandler},
		{"error", http.StatusInternalServerError, `{"status":"error","errorType":"internal","error":"the disk failed"}`, "outcome=error", func(t *testing.T, status int, body string) *Handler { h, _ := newLimitAPI(t, status, body); return h }},
	} {
		t.Run(c.name, func(t *testing.T) {
			h := c.make(t, c.status, c.body)
			slowClock(t, 7*time.Second)
			logs := captureLog(t)
			w := poolGet(h, (*Handler).PoolPrometheusQueryRange, limitRange+url.QueryEscape(`up`))
			if w.Code == http.StatusUnprocessableEntity {
				t.Fatalf("taken for a limit: %d %s", w.Code, w.Body.String())
			}
			out := logs.String()
			if n := strings.Count(out, "query pool: slow store read"); n != 1 || !strings.Contains(out, c.outcome) || !strings.Contains(out, "took_ms=7000") || !strings.Contains(out, "samples=-1") {
				t.Fatalf("want one line with %s, took_ms=7000 and samples=-1, got:\n%s", c.outcome, out)
			}
		})
	}
}
