package handler

import (
	"context"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"os/exec"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/k8s"
	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/logsearch"
	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/profiles"
	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/traces"
	"github.com/junginho0901/kubeast/services/pkg/storeurl"
)

// joined is n items of item, comma separated.
func joinedItems(n int, item func(i int) string) string {
	var b strings.Builder
	for i := range n {
		if i > 0 {
			b.WriteByte(',')
		}
		b.WriteString(item(i))
	}
	return b.String()
}

func promAnswerOf(kind, rows string) string {
	return `{"status":"success","data":{"resultType":"` + kind + `","result":[` + rows + `]}}`
}

// histogramRows is series rows of points native histogram samples of buckets buckets each.
func histogramRows(series, points, buckets int) string {
	one := joinedItems(buckets, func(b int) string {
		return fmt.Sprintf(`[0,"%d.5","%d.5","%d"]`, b, b+1, b+3)
	})
	return joinedItems(series, func(s int) string {
		return fmt.Sprintf(`{"metric":{"pod":"api-%05d"},"histograms":[%s]}`, s, joinedItems(points, func(p int) string {
			return fmt.Sprintf(`[%d,{"count":"%d","sum":"1.25","buckets":[%s]}]`, 1764140000+p, p+1, one)
		}))
	})
}

func instantHistogramRows(series, buckets int) string {
	one := joinedItems(buckets, func(b int) string { return fmt.Sprintf(`[0,"%d.5","%d.5","%d"]`, b, b+1, b+3) })
	return joinedItems(series, func(s int) string {
		return fmt.Sprintf(`{"metric":{"pod":"api-%05d"},"histogram":[1764140000,{"count":"9","sum":"1.25","buckets":[%s]}]}`, s, one)
	})
}

// answerKind is one kind of answer that passes the pool's gate: what its store answers, the screen's request and the
// handler of it.
type answerKind struct {
	name  string
	store string // the store's answer to any path of this kind
	url   string
	serve func(*QueryPool) http.HandlerFunc
}

const profileQuery = "type=process_cpu%3Acpu%3Ananoseconds%3Acpu%3Ananoseconds&service=api"

func answerKinds(t *testing.T) []answerKind {
	t.Helper()
	stamp := func(i int) string { return strconv.Itoa(1764140000000000000 + i) }
	line := strings.Repeat("x", 170)
	render := `{"flamebearer":{"names":[` + joinedItems(40000, func(i int) string { return fmt.Sprintf(`"pkg/path/to.function%06d"`, i) }) +
		`],"levels":[[0,4000000,0,0],[` + joinedItems(40000, func(i int) string { return fmt.Sprintf(`0,100,100,%d`, i) }) +
		`]],"numTicks":4000000},"metadata":{"units":"samples"}}`
	keyValues := `[{"key":"http.method","value":{"stringValue":"GET"}},{"key":"http.route","value":{"stringValue":"/api/v1/orders/{id}"}}]`
	resource := `{"attributes":[{"key":"k8s.cluster.name","value":{"stringValue":"c1"}},{"key":"service.name","value":{"stringValue":"api"}}]}`
	trace := `{"trace":{"resourceSpans":[{"resource":` + resource + `,"scopeSpans":[{"spans":[` + joinedItems(12000, func(i int) string {
		return fmt.Sprintf(`{"traceId":"0bf92f3577b34da6a3ce929d0e0e4736","spanId":"%016x","name":"GET /orders","startTimeUnixNano":"%s","endTimeUnixNano":"%s","attributes":%s}`,
			i+1, stamp(i), stamp(i+1000), keyValues)
	}) + `]}]}]}}`
	search := `{"traces":[` + joinedItems(3000, func(i int) string {
		return fmt.Sprintf(`{"traceID":"%032x","spanSets":[{"matched":3,"spans":[%s]}]}`, i+1, joinedItems(3, func(j int) string {
			return fmt.Sprintf(`{"spanID":"%016x","name":"GET /orders","startTimeUnixNano":"%s","durationNanos":"1000000","attributes":%s}`, j+1, stamp(j), keyValues)
		}))
	}) + `]}`
	traceMetrics := `{"series":[` + joinedItems(50, func(s int) string {
		return fmt.Sprintf(`{"labels":[{"key":"service","value":{"stringValue":"api-%d"}}],"samples":[%s]}`, s,
			joinedItems(1500, func(p int) string { return fmt.Sprintf(`{"timestampMs":"%d","value":%d.5}`, 1764140000000+p*1000, p) }))
	}) + `]}`
	seriesAnswer := `{"series":[` + joinedItems(200, func(s int) string {
		return fmt.Sprintf(`{"labels":[{"name":"pod","value":"api-%05d"}],"points":[%s]}`, s,
			joinedItems(500, func(p int) string { return fmt.Sprintf(`{"value":%d.5,"timestamp":"%d"}`, p, 1764140000000+p*1000) }))
	}) + `]}`
	lokiLines := `{"status":"success","data":{"resultType":"streams","result":[{"stream":{"namespace":"ns","pod":"p","container":"c"},"values":[` +
		joinedItems(20000, func(i int) string { return `["` + stamp(i) + `","` + line + `"]` }) + `]}]}}`
	lokiMatrix := promAnswerOf("matrix", joinedItems(200, func(s int) string {
		return fmt.Sprintf(`{"metric":{"pod":"api-%05d"},"values":[%s]}`, s,
			joinedItems(400, func(p int) string { return fmt.Sprintf(`[%d,"%d"]`, 1764140000+p, p) }))
	}))
	promRange := func(points int) string {
		return fmt.Sprintf("/api/v1/prometheus/query_range?query=up&start=1764140000&end=%d&step=1", 1764140000+points-1)
	}
	span := "&start=2025-11-26T06%3A53%3A20Z&end=2025-11-26T07%3A53%3A20Z"
	logs := "/api/v1/logsearch/logql?namespace=ns&limit=5000&q="
	vlogs := joinedItems(20000, func(i int) string {
		return `{"_time":"2025-11-26T06:53:20.` + fmt.Sprintf("%09d", i) + `Z","_msg":"` + line + `","namespace":"ns","pod":"p","container":"c","cluster":"c1"}`
	})
	vlogs = strings.ReplaceAll(vlogs, "},{", "}\n{")
	// a logs panel's read (sources=true) at its worst for the heap: every line at the 60 names it may keep, three of them
	// its stream's, each short
	fieldPairs := joinedItems(57, func(i int) string { return fmt.Sprintf(`"f%03d":"v%03d"`, i, i) })
	lokiFields := `{"status":"success","data":{"resultType":"streams","encodingFlags":["categorize-labels"],"result":[{"stream":{"namespace":"ns","pod":"p","container":"c"},"values":[` +
		joinedItems(5000, func(i int) string {
			return `["` + stamp(i) + `","x",{"structuredMetadata":{` + fieldPairs + `}}]`
		}) + `]}]}}`
	vlogsFields := strings.ReplaceAll(joinedItems(5000, func(i int) string {
		return `{"_time":"2025-11-26T06:53:20.` + fmt.Sprintf("%09d", i) + `Z","_msg":"x","_stream":"{namespace=\"ns\",pod=\"p\",container=\"c\"}","namespace":"ns","pod":"p","container":"c",` + fieldPairs + `}`
	}), "},{", "}\n{")
	panelLogs := "/api/v1/logsearch/query?namespace=ns&limit=5000&sources=true&q="
	jaegerTrace := `{"result":` + strings.TrimSuffix(strings.TrimPrefix(trace, `{"trace":`), `}`) + `}`
	kinds := []answerKind{
		{"numbers, range", largeMatrix(100, 2000), promRange(2000), func(p *QueryPool) http.HandlerFunc { return p.PrometheusQueryRange }},
		{"numbers, instant", promAnswerOf("vector", joinedItems(20000, func(i int) string {
			return fmt.Sprintf(`{"metric":{"pod":"api-%05d","namespace":"payments"},"value":[1764140000,"%d.25"]}`, i, i)
		})), "/api/v1/prometheus/query?query=up&time=1764140000", func(p *QueryPool) http.HandlerFunc { return p.PrometheusQuery }},
		{"histogram, range", promAnswerOf("matrix", histogramRows(10, 120, 100)), promRange(120), func(p *QueryPool) http.HandlerFunc { return p.PrometheusQueryRange }},
		{"histogram, 1 bucket", promAnswerOf("matrix", histogramRows(50, 500, 1)), promRange(500), func(p *QueryPool) http.HandlerFunc { return p.PrometheusQueryRange }},
		{"histogram, instant", promAnswerOf("vector", instantHistogramRows(1000, 100)), "/api/v1/prometheus/query?query=up&time=1764140000",
			func(p *QueryPool) http.HandlerFunc { return p.PrometheusQuery }},
		{"log lines", lokiLines, logs + url.QueryEscape(`{pod="p"}`) + span, func(p *QueryPool) http.HandlerFunc { return p.LogQLSearch }},
		{"log lines with sources", lokiFields, panelLogs + url.QueryEscape(`{pod="p"}`) + span, func(p *QueryPool) http.HandlerFunc { return p.LogQL }},
		{"log metric", lokiMatrix, "/api/v1/logsearch/logql?step=60&q=" + url.QueryEscape(`sum by (pod) (count_over_time({pod="p"}[1m]))`) + span,
			func(p *QueryPool) http.HandlerFunc { return p.LogQLSearch }},
		{"log labels", `{"status":"success","data":[` + joinedItems(200000, func(i int) string { return fmt.Sprintf(`"api-%07d"`, i) }) + `]}`,
			"/api/v1/logsearch/labels?namespace=ns&label=pod" + span, func(p *QueryPool) http.HandlerFunc { return p.LogLabels }},
		{"trace search", search, "/api/v1/traces/search?q=%7B%7D&limit=100" + span, func(p *QueryPool) http.HandlerFunc { return p.TraceSearch }},
		{"one trace", trace, "/api/v1/traces/trace?id=0bf92f3577b34da6a3ce929d0e0e4736", func(p *QueryPool) http.HandlerFunc { return p.TraceByID }},
		{"trace metrics", traceMetrics, "/api/v1/traces/metrics?q=%7B%7D%7Crate()" + span, func(p *QueryPool) http.HandlerFunc { return p.TraceMetrics }},
		{"flame graph", render, "/api/v1/profiles/render?" + profileQuery + span, func(p *QueryPool) http.HandlerFunc { return p.ProfileRender }},
		{"profile top", render, "/api/v1/profiles/top?" + profileQuery + span, func(p *QueryPool) http.HandlerFunc { return p.ProfileTop }},
		{"profile series", seriesAnswer, "/api/v1/profiles/series?by=pod&" + profileQuery + span, func(p *QueryPool) http.HandlerFunc { return p.ProfileSeries }},
	}
	// the kinds of another backend are named after it (answerHandler)
	return append(kinds,
		answerKind{"log lines, VictoriaLogs", vlogs, logs + url.QueryEscape(`{pod="p"}`) + span,
			func(p *QueryPool) http.HandlerFunc { return p.LogQLSearch }},
		answerKind{"log lines with sources, VictoriaLogs", vlogsFields, panelLogs + url.QueryEscape(`{pod="p"}`) + span,
			func(p *QueryPool) http.HandlerFunc { return p.LogQL }},
		answerKind{"one trace, Jaeger", jaegerTrace, "/api/v1/traces/trace?id=0bf92f3577b34da6a3ce929d0e0e4736",
			func(p *QueryPool) http.HandlerFunc { return p.TraceByID }},
		answerKind{"flame chart, Parca", parcaFlameAnswer(t, 530_000, false), flameChartTarget,
			func(p *QueryPool) http.HandlerFunc { return p.ProfileFlameChart }},
		answerKind{"flame chart lanes, Parca", parcaFlameAnswer(t, 99_000, true), flameChartTarget,
			func(p *QueryPool) http.HandlerFunc { return p.ProfileFlameChart }})
}

// answerHandler is a handler whose every store is one fake server answering body.
func answerHandler(t *testing.T, name, body string, ttl time.Duration) *Handler {
	t.Helper()
	logBackend, traceBackend := "loki", ""
	if strings.HasSuffix(name, "VictoriaLogs") {
		logBackend = "victorialogs"
	}
	if strings.HasSuffix(name, "Jaeger") {
		traceBackend = traces.BackendJaeger
	}
	t.Setenv("PROMETHEUS_ENABLED", "true")
	t.Setenv("PROMETHEUS_SERVICE", "monitoring/prometheus:9090")
	t.Setenv("PROMETHEUS_CLUSTER_LABEL", "")
	api := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		if strings.HasSuffix(r.URL.Path, "/selfsubjectaccessreviews") {
			_, _ = io.WriteString(w, `{"apiVersion":"authorization.k8s.io/v1","kind":"SelfSubjectAccessReview","status":{"allowed":true}}`)
			return
		}
		_, _ = io.WriteString(w, body)
	}))
	t.Cleanup(api.Close)
	svc, err := k8s.NewService(context.Background(), metricsRegistry{blob: kubeconfigOf(api.URL)}, false, nil, k8s.ServiceOptions{QueryCacheTTL: ttl})
	if err != nil {
		t.Fatal(err)
	}
	h := &Handler{svc: svc}
	logStore, err := logsearch.New(logsearch.Config{
		Enabled: true, Backend: logBackend, URL: api.URL, LogQLEnabled: true,
		Labels:       logsearch.Labels{Cluster: "cluster", Namespace: "namespace", Pod: "pod", Container: "container"},
		Clusters:     map[string]string{"c1": "c1"},
		DefaultRange: time.Hour, MaxRange: 24 * time.Hour, MaxLines: 5000, Timeout: time.Minute, PerUserPerMinute: 10000,
	})
	if err != nil {
		t.Fatal(err)
	}
	h.SetLogSearch(logStore)
	traceStore, err := traces.New(traces.Config{
		Enabled: true, Backend: traceBackend, URL: api.URL, ClusterAttribute: "k8s.cluster.name", NamespaceAttribute: "k8s.namespace.name",
		Clusters:     map[string]string{"c1": "c1"},
		DefaultRange: time.Hour, MaxRange: 24 * time.Hour, MaxTraces: 100, Timeout: time.Minute, PerUserPerMinute: 10000,
	})
	if err != nil {
		t.Fatal(err)
	}
	h.SetTraceStore(traceStore)
	profileStore, err := profiles.New(profiles.Config{
		Enabled: true, URL: api.URL, ClusterLabel: "cluster", NamespaceLabel: "namespace", ServiceLabel: "service_name",
		Clusters:     map[string]string{"c1": "c1"},
		DefaultRange: time.Hour, MaxRange: 24 * time.Hour, MaxNodes: 16384, Timeout: time.Minute, PerUserPerMinute: 10000,
	})
	if err != nil {
		t.Fatal(err)
	}
	h.SetProfileStore(profileStore)
	if strings.HasSuffix(name, "Parca") {
		t.Setenv(storeurl.AllowedHostsEnv, "127.0.0.1") // a registered URL is read under storeurl's address rule
		profileStore.OwnStores = func(context.Context, string) []profiles.NamedPlace {
			return []profiles.NamedPlace{{Name: "parca", Default: true, Place: profiles.Place{Kind: profiles.KindParca, URL: api.URL, ClusterValue: "c1"}}}
		}
	}
	return h
}

// answerCost serves n reads of kind at once behind a gate with room for all and returns what the gate counted for them,
// what the heap took, and how many were answered.
func answerCost(t *testing.T, h *Handler, kind answerKind, n int) (counted int64, heap uint64, answered int) {
	t.Helper()
	pool := NewQueryPool(h, QueryPoolOptions{})
	var sum, ok atomic.Int64
	next := kind.serve(pool)
	serve := newByteGate(1<<40).middleware(time.Minute, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		next(w, r)
		room := k8s.ReadRoomOf(r.Context()).(*gateRoom)
		room.r.g.mu.Lock()
		sum.Add(room.r.n)
		room.r.g.mu.Unlock()
	}))
	heap = peakHeap(func() {
		var wg sync.WaitGroup
		for range n {
			wg.Add(1)
			go func() {
				defer wg.Done()
				w := &discard{header: http.Header{}, code: http.StatusOK}
				serve.ServeHTTP(w, logSearchRequestAs(kind.url, "c1", "", poolReader))
				if w.code == http.StatusOK && w.n > 100 {
					ok.Add(1)
				}
			}()
		}
		wg.Wait()
	})
	return sum.Load(), heap, int(ok.Load())
}

// Every kind of answer behind the gate, read fresh and, for the metrics, from the kept answer: the gate counts at least
// half of what the heap takes for it.
func TestWhatEachAnswerCostsAgainstWhatTheGateCounts(t *testing.T) {
	if testing.Short() {
		t.Skip("allocates tens of MiB")
	}
	// measured in a process of its own: the heap of what earlier tests leave behind would count as the reads'
	if os.Getenv("ANSWER_COST_ALONE") == "" {
		cmd := exec.Command(os.Args[0], "-test.run=^"+t.Name()+"$", "-test.v")
		cmd.Env = append(os.Environ(), "ANSWER_COST_ALONE=1")
		out, err := cmd.CombinedOutput()
		t.Logf("%s", out)
		if err != nil || !strings.Contains(string(out), "--- PASS: "+t.Name()) {
			t.Errorf("measured alone: %v", err)
		}
		return
	}
	const n = 8
	for _, kind := range answerKinds(t) {
		ttls := []time.Duration{0}
		if strings.HasPrefix(kind.url, "/api/v1/prometheus/") {
			ttls = append(ttls, time.Minute)
		}
		for _, ttl := range ttls {
			name, h := kind.name, answerHandler(t, kind.name, kind.store, ttl)
			if ttl > 0 {
				name += ", kept"
				answerCost(t, h, kind, 1)
			}
			counted, heap, answered := answerCost(t, h, kind, n)
			ratio := float64(counted) / float64(heap)
			t.Logf("| %s | %.1f MiB | %.1f | %.1f | %.2f |", name, float64(len(kind.store))/(1<<20), float64(counted)/n/(1<<20), float64(heap)/n/(1<<20), ratio)
			if answered != n {
				t.Errorf("%s: %d of %d answered", name, answered, n)
			}
			// under 1.5 MiB an answer the heap measured is mostly the measure's noise
			if ratio < 0.5 && heap >= n*3<<19 {
				t.Errorf("%s: the gate counts %.2f of what the heap takes", name, ratio)
			}
		}
	}
}
