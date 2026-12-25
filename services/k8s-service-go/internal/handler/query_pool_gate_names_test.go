package handler

import (
	"context"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/k8s"
	"github.com/junginho0901/kubeast/services/pkg/auth"
)

// nameStore is a metrics store of names metric names, their metadata and exemplars exemplars; asked is told each path.
func nameStore(names, exemplars int, asked func(path string)) http.HandlerFunc {
	name := func(i int) string { return fmt.Sprintf("container_metric_name_of_%06d_total", i) }
	list := `{"status":"success","data":[` + joinedItems(names, func(i int) string { return `"` + name(i) + `"` }) + `]}`
	meta := `{"status":"success","data":{` + joinedItems(names, func(i int) string {
		return fmt.Sprintf(`"%s":[{"type":"counter","help":"%s","unit":""}]`, name(i), strings.Repeat("h", 80))
	}) + `}}`
	points := `{"status":"success","data":[{"seriesLabels":{"pod":"a"},"exemplars":[` + joinedItems(exemplars, func(i int) string {
		return fmt.Sprintf(`{"labels":{"trace_id":"%032x"},"value":"0.5","timestamp":1764140000.%03d}`, i, i%1000)
	}) + `]}]}`
	return func(w http.ResponseWriter, r *http.Request) {
		if asked != nil {
			asked(r.URL.Path)
		}
		w.Header().Set("Content-Type", "application/json")
		switch {
		case strings.HasSuffix(r.URL.Path, "query_exemplars"):
			_, _ = io.WriteString(w, points)
		case strings.HasSuffix(r.URL.Path, "/metadata"):
			_, _ = io.WriteString(w, meta)
		default:
			_, _ = io.WriteString(w, list)
		}
	}
}

// namesHandler is a handler whose metrics come from store: the cluster's Prometheus Service through the API server
// proxy, or an external store at an address.
func namesHandler(t *testing.T, store http.HandlerFunc, proxy bool) *Handler {
	t.Helper()
	server := httptest.NewServer(store)
	t.Cleanup(server.Close)
	t.Setenv("PROMETHEUS_ENABLED", "true")
	t.Setenv("PROMETHEUS_CLUSTER_LABEL", "")
	t.Setenv("PROMETHEUS_NAMESPACE_LABEL", "")
	api := server.URL
	if proxy {
		t.Setenv("PROMETHEUS_URL", "")
		t.Setenv("PROMETHEUS_SERVICE", "monitoring/prometheus:9090")
	} else {
		t.Setenv("PROMETHEUS_URL", server.URL)
		t.Setenv("PROMETHEUS_SERVICE", "")
		other := httptest.NewServer(http.NotFoundHandler())
		t.Cleanup(other.Close)
		api = other.URL
	}
	blob := "apiVersion: v1\nkind: Config\nclusters:\n- name: test\n  cluster:\n    server: " + api + "\ncontexts:\n- name: test\n  context:\n    cluster: test\n    user: test\ncurrent-context: test\nusers:\n- name: test\n  user:\n    token: fake-token\n"
	svc, err := k8s.NewService(context.Background(), metricsRegistry{blob: blob}, false, nil, k8s.ServiceOptions{QueryCacheTTL: time.Minute})
	if err != nil {
		t.Fatal(err)
	}
	return &Handler{svc: svc}
}

// namesRoutes is the name and exemplar reads as the pool serves them, behind g.
func namesRoutes(h *Handler, g *byteGate, wait time.Duration) http.Handler {
	return g.middleware(wait, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch {
		case strings.HasSuffix(r.URL.Path, "/labels"):
			h.prometheusLabels(w, r)
		case strings.HasSuffix(r.URL.Path, "/metrics"):
			h.prometheusMetrics(w, r)
		default:
			if _, err := h.svc.PrometheusQueryExemplars(r.Context(), r.URL.Query().Get("query"), time.Unix(1764140000, 0), time.Unix(1764143600, 0)); err != nil {
				h.handleError(w, err)
			}
		}
	}))
}

func namesGet(serve http.Handler, url, person string) (int, string) {
	w := httptest.NewRecorder()
	serve.ServeHTTP(w, logSearchRequestAs(url, "c1", "", auth.TokenPayload{UserID: person, Perms: auth.PermissionMatrix{"*": {"*"}}}))
	return w.Code, w.Body.String()
}

const (
	namesURL     = "/api/v1/prometheus/metrics?limit=200"
	exemplarsURL = "/api/v1/prometheus/query_exemplars?query=up"
)

// A request that reads names and then metadata holds no room between the two, so it never waits for room, or for
// another's read, while it holds some: in a gate smaller than one answer everyone is still answered.
func TestNameReadsNeverHoldRoomWhileTheyWaitForMore(t *testing.T) {
	for _, proxy := range []bool{true, false} {
		g := newByteGate(4 << 20)
		var held atomic.Int64
		held.Store(-1)
		h := namesHandler(t, nameStore(20000, 10, func(path string) {
			if strings.HasSuffix(path, "/metadata") {
				g.mu.Lock()
				held.Store(g.used)
				g.mu.Unlock()
			}
		}), proxy)
		serve := namesRoutes(h, g, queryPoolGateWait)
		if code, body := namesGet(serve, namesURL, "u0"); code != http.StatusOK || !strings.Contains(body, `"total":20000`) || !strings.Contains(body, `"type":"counter"`) {
			t.Fatalf("proxy %v: %d %.300s", proxy, code, body)
		}
		if got := held.Load(); got != 0 {
			t.Fatalf("proxy %v: %d bytes held while the metadata was read, want 0", proxy, got)
		}

		h = namesHandler(t, nameStore(20000, 10, func(string) { time.Sleep(50 * time.Millisecond) }), proxy)
		// a wait far past what the reads take by themselves, even under -race: one that waits for held room uses it up
		const wait = time.Minute
		serve = namesRoutes(h, g, wait)
		began := time.Now()
		var wg sync.WaitGroup
		for i := range 30 {
			wg.Add(1)
			go func() {
				defer wg.Done()
				url := namesURL
				if i%2 == 1 {
					url = fmt.Sprintf("/api/v1/prometheus/labels?label=l%d", i%5)
				}
				if code, body := namesGet(serve, url, fmt.Sprintf("u%d", i%3)); code != http.StatusOK {
					t.Errorf("proxy %v, %s: %d %.300s", proxy, url, code, body)
				}
			}()
		}
		wg.Wait()
		if took := time.Since(began); took > wait/2 {
			t.Errorf("proxy %v: the reads took %v: one waited for room another held", proxy, took)
		}
		if g.used != 0 || len(g.held) != 0 || len(g.waiting) != 0 || len(g.growing) != 0 || g.over != nil {
			t.Fatalf("left in the gate: %d bytes, %d waiting, %d growing", g.used, len(g.waiting), len(g.growing))
		}
	}
}

// startOfNamesSlot leaves the test at least five seconds before the 30 s slot of the names' window ends (k8s
// exploreEnd): a kept answer is found under its slot's path only.
func startOfNamesSlot() {
	const slot = 30 * time.Second
	if left := time.Until(time.Now().Truncate(slot).Add(slot)); left < 5*time.Second {
		time.Sleep(left)
	}
}

// With the gate full, a large store read of names or exemplars is refused, a kept answer and a small one are not.
func TestKeptAndSmallNameReadsPassAFullGate(t *testing.T) {
	for _, proxy := range []bool{true, false} {
		g := newByteGate(64 << 20)
		large := namesHandler(t, nameStore(20000, 20000, nil), proxy)
		serve := namesRoutes(large, g, 100*time.Millisecond)
		startOfNamesSlot()
		if code, body := namesGet(serve, namesURL, "u0"); code != http.StatusOK {
			t.Fatalf("%d %.300s", code, body)
		}
		// two others hold the whole gate, and pass it as the one read that may
		var release []func()
		for _, person := range []string{"a", "b"} {
			r, err := g.reserve(context.Background(), person, g.budget/2)
			if err != nil {
				t.Fatal(err)
			}
			release = append(release, r.release)
		}
		other := &reservation{g: g, person: "c"}
		g.mu.Lock()
		g.over = other
		g.mu.Unlock()
		if code, body := namesGet(serve, namesURL, "u0"); code != http.StatusOK || !strings.Contains(body, `"type":"counter"`) {
			t.Errorf("proxy %v: a kept answer: %d %.300s", proxy, code, body)
		}
		for _, url := range []string{"/api/v1/prometheus/labels?label=job", exemplarsURL} {
			if code, body := namesGet(serve, url, "u0"); code != http.StatusServiceUnavailable {
				t.Errorf("proxy %v, %s, not kept: %d %.300s, want 503", proxy, url, code, body)
			}
		}
		// names small enough to be read without room, their metadata not: the names come, without their types
		middle := namesRoutes(namesHandler(t, nameStore(2000, 100, nil), proxy), g, 100*time.Millisecond)
		if code, body := namesGet(middle, namesURL, "u0"); code != http.StatusOK || !strings.Contains(body, `"total":2000`) || strings.Contains(body, `"type"`) {
			t.Errorf("proxy %v, names without room for their metadata: %d %.300s", proxy, code, body)
		}
		small := namesRoutes(namesHandler(t, nameStore(500, 100, nil), proxy), g, 100*time.Millisecond)
		for _, url := range []string{namesURL, "/api/v1/prometheus/labels?label=job", exemplarsURL} {
			if code, body := namesGet(small, url, "u0"); code != http.StatusOK {
				t.Errorf("proxy %v, %s of an ordinary store: %d %.300s", proxy, url, code, body)
			}
		}
		for _, f := range release {
			f()
		}
		other.release()
	}
}

// What the gate counts for a byte of the store's names and exemplars covers what the read takes, and many callers of
// one large store's names at once stay well inside the default pod.
func TestTheMemoryOfNameAndExemplarReads(t *testing.T) {
	const names, exemplars = 100000, 50000
	sizes := map[string]int{}
	store := nameStore(names, exemplars, nil)
	for _, path := range []string{"/label/x/values", "/metadata", "/query_exemplars"} {
		w := httptest.NewRecorder()
		store(w, httptest.NewRequest(http.MethodGet, path, nil))
		sizes[path] = w.Body.Len()
	}
	g := newByteGate(1 << 30)
	serve := namesRoutes(namesHandler(t, store, true), g, queryPoolGateWait)
	for _, c := range []struct {
		url     string
		bytes   int
		perByte uint64
	}{
		{"/api/v1/prometheus/labels?label=job", sizes["/label/x/values"], queryPoolHeapPerNameByte},
		{exemplarsURL, sizes["/query_exemplars"], queryPoolHeapPerExemplarByte},
	} {
		peak := peakHeap(func() {
			if code, body := namesGet(serve, c.url, "u0"); code != http.StatusOK {
				t.Fatalf("%d %.300s", code, body)
			}
		})
		t.Logf("%s: %d bytes of the store took %d MiB, %.1f a byte", c.url, c.bytes, peak>>20, float64(peak)/float64(c.bytes))
		// the recorder keeps the answer it is written, which a connection does not
		if peak > (c.perByte+1)*uint64(c.bytes) {
			t.Errorf("%s took %.1f a byte, the gate counts %d", c.url, float64(peak)/float64(c.bytes), c.perByte)
		}
	}
	if code, body := namesGet(serve, namesURL, "u0"); code != http.StatusOK {
		t.Fatalf("%d %.300s", code, body)
	}
	peak := peakHeap(func() {
		var wg sync.WaitGroup
		for i := range 100 {
			wg.Add(1)
			go func() {
				defer wg.Done()
				w := &discard{header: http.Header{}, code: http.StatusOK}
				serve.ServeHTTP(w, logSearchRequestAs(namesURL, "c1", "", auth.TokenPayload{UserID: fmt.Sprintf("u%d", i%5), Perms: auth.PermissionMatrix{"*": {"*"}}}))
				if w.code != http.StatusOK {
					t.Errorf("%d", w.code)
				}
			}()
		}
		wg.Wait()
	})
	t.Logf("100 callers of %d names at once: %d MiB", names, peak>>20)
	if peak > 200<<20 {
		t.Errorf("100 callers of the kept names took %d MiB", peak>>20)
	}
}

// With the gate full, a large list of a log store's label values is refused and an ordinary one is not.
func TestSmallLogLabelListsPassAFullGate(t *testing.T) {
	g := newByteGate(64 << 20)
	for _, person := range []string{"a", "b"} {
		r, err := g.reserve(context.Background(), person, g.budget/2)
		if err != nil {
			t.Fatal(err)
		}
		defer r.release()
	}
	g.mu.Lock()
	g.over = &reservation{g: g, person: "c"}
	g.mu.Unlock()
	for _, c := range []struct{ values, want int }{{500, http.StatusOK}, {100000, http.StatusServiceUnavailable}} {
		body := `{"status":"success","data":[` + joinedItems(c.values, func(i int) string { return fmt.Sprintf(`"api-%07d"`, i) }) + `]}`
		pool := NewQueryPool(answerHandler(t, "log labels", body, 0), QueryPoolOptions{})
		code, got := namesGet(g.middleware(100*time.Millisecond, http.HandlerFunc(pool.LogLabels)), "/api/v1/logsearch/labels?namespace=ns&label=pod", "u0")
		if code != c.want {
			t.Errorf("%d values: %d %.300s, want %d", c.values, code, got, c.want)
		}
	}
}
