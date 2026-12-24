package handler

import (
	"io"
	"net/http"
	"net/http/httptest"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/logsearch"
	"github.com/junginho0901/kubeast/services/pkg/response"
)

// lokiAnswer is a range query answer of about size bytes of 200 byte lines.
func lokiAnswer(size int) string {
	var b strings.Builder
	b.WriteString(`{"status":"success","data":{"resultType":"streams","result":[{"stream":{"namespace":"ns","pod":"p","container":"c"},"values":[`)
	line := strings.Repeat("x", 170)
	for i := 0; b.Len() < size; i++ {
		if i > 0 {
			b.WriteByte(',')
		}
		b.WriteString(`["` + strconv.Itoa(1764140000000000000+i) + `","` + line + `"]`)
	}
	b.WriteString(`]}]}}`)
	return b.String()
}

// Ten log store answers of 28 MiB read at once: without the gate the heap holds all of them, with it the reads take
// turns and the heap stays under the default pod's memory limit.
func TestLogReadsAtOnceStayInMemory(t *testing.T) {
	body := lokiAnswer(28 << 20)
	store := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		_, _ = io.WriteString(w, body)
	}))
	defer store.Close()
	l, err := logsearch.New(logsearch.Config{
		Enabled: true, Backend: "loki", URL: store.URL,
		Labels:       logsearch.Labels{Cluster: "cluster", Namespace: "namespace", Pod: "pod", Container: "container"},
		Clusters:     map[string]string{"c1": "c1"},
		DefaultRange: time.Hour, MaxRange: 24 * time.Hour, MaxLines: 5000, Timeout: time.Minute, PerUserPerMinute: 100,
	})
	if err != nil {
		t.Fatal(err)
	}
	read := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		res, err := l.Query(r.Context(), logsearch.QueryRequest{Cluster: "c1", Namespace: "ns", Query: `{pod="p"}`,
			Start: time.Unix(1764140000, 0), End: time.Unix(1764143600, 0), Limit: 5000})
		if err != nil {
			(&Handler{}).handleError(w, err)
			return
		}
		response.JSON(w, http.StatusOK, res)
	})
	for _, c := range []struct {
		name  string
		serve func(*byteGate) http.Handler
		gated bool
	}{
		{"without the gate", func(*byteGate) http.Handler { return read }, false},
		{"with the gate", func(g *byteGate) http.Handler { return g.middleware(queryPoolGateWait, read) }, true},
	} {
		g := newByteGate(defaultPodBudget)
		serve := c.serve(g)
		var ok, busy atomic.Int64
		peak := peakHeap(func() {
			var wg sync.WaitGroup
			for range 10 {
				wg.Add(1)
				go func() {
					defer wg.Done()
					w := &discard{header: http.Header{}, code: http.StatusOK}
					serve.ServeHTTP(w, httptest.NewRequest(http.MethodGet, "/api/v1/logsearch/logql", nil))
					switch w.code {
					case http.StatusOK:
						ok.Add(1)
					case http.StatusServiceUnavailable:
						busy.Add(1)
					}
				}()
			}
			wg.Wait()
		})
		t.Logf("10 log reads of %d MiB %s: %d answered, %d busy, peak heap %.1f MiB", len(body)>>20, c.name, ok.Load(), busy.Load(), float64(peak)/(1<<20))
		// without the gate the peak is only logged: on a busy machine a read may run out of the store's time
		if c.gated && (ok.Load()+busy.Load() != 10 || ok.Load() == 0) {
			t.Fatalf("%d answered, %d busy of 10", ok.Load(), busy.Load())
		}
		if c.gated && peak > 435<<20 {
			t.Errorf("peak heap %d MiB, over the pod's memory limit", peak>>20)
		}
		if c.gated && (g.used != 0 || len(g.growing) != 0 || g.over != nil) {
			t.Fatalf("left in the gate: %d bytes, %d growing", g.used, len(g.growing))
		}
	}
}
