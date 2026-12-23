package handler

import (
	"bufio"
	"encoding/json"
	"fmt"
	"math/rand"
	"net/http"
	"net/http/httptest"
	"net/url"
	"runtime"
	"sort"
	"strconv"
	"strings"
	"sync"
	"testing"

	"github.com/junginho0901/kubeast/services/pkg/auth"
)

const (
	cutProxyRange   = "/api/v1/namespaces/monitoring/services/prometheus:9090/proxy/api/v1/query_range"
	cutProxyInstant = "/api/v1/namespaces/monitoring/services/prometheus:9090/proxy/api/v1/query"
)

// cutStore is an API server whose Prometheus answers path with body, or with n series of points samples written as they
// are made, in an order of the labels that is not the order of their names.
type cutStore struct {
	mu   sync.Mutex
	body string
}

func (c *cutStore) set(body string) {
	c.mu.Lock()
	c.body = body
	c.mu.Unlock()
}

func cutStoreAt(t *testing.T, path string, n, points int) (*Handler, *cutStore) {
	t.Helper()
	t.Setenv("PROMETHEUS_ENABLED", "true")
	t.Setenv("PROMETHEUS_SERVICE", "monitoring/prometheus:9090")
	t.Setenv("PROMETHEUS_CLUSTER_LABEL", "")
	var sb strings.Builder
	sb.WriteString(`"values":[`)
	for i := 0; i < points; i++ {
		if i > 0 {
			sb.WriteByte(',')
		}
		sb.WriteString("[" + strconv.Itoa(1764140000+15*i) + `,"` + strconv.Itoa(i*37) + `.5"]`)
	}
	sb.WriteString("]}")
	values := sb.String()
	store := &cutStore{}
	api := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != path {
			w.WriteHeader(http.StatusNotFound)
			_, _ = w.Write([]byte(`{"kind":"Status","apiVersion":"v1","status":"Failure","reason":"NotFound","code":404}`))
			return
		}
		w.Header().Set("Content-Type", "application/json")
		store.mu.Lock()
		body := store.body
		store.mu.Unlock()
		if body != "" {
			_, _ = w.Write([]byte(body))
			return
		}
		bw := bufio.NewWriterSize(w, 64<<10)
		_, _ = bw.WriteString(`{"status":"success","data":{"resultType":"matrix","result":[`)
		for i := 0; i < n; i++ {
			if i > 0 {
				_ = bw.WriteByte(',')
			}
			_, _ = bw.WriteString(`{"metric":{"__name__":"container_network_receive_bytes_total","namespace":"ns-`)
			_, _ = bw.WriteString(strconv.Itoa(i % 97))
			_, _ = bw.WriteString(`","pod":"pod-`)
			_, _ = bw.WriteString(strconv.Itoa(1000000 + (i*7919)%n))
			_, _ = bw.WriteString(`","interface":"eth0","id":"/kubepods/burstable/pod0000-0000"},`)
			_, _ = bw.WriteString(values)
		}
		_, _ = bw.WriteString(`]}}`)
		_ = bw.Flush()
	}))
	t.Cleanup(api.Close)
	return metricsHandler(t, api.URL), store
}

// consoleGet runs one of the console's Prometheus routes as a signed-in caller of the whole cluster.
func consoleGet(h *Handler, serve http.HandlerFunc, target string) *httptest.ResponseRecorder {
	rec := httptest.NewRecorder()
	consoleServe(h, serve, target, rec)
	return rec
}

func consoleServe(h *Handler, serve http.HandlerFunc, target string, w http.ResponseWriter) {
	req := httptest.NewRequest(http.MethodGet, target+"&cluster=c1", nil)
	req = req.WithContext(auth.WithPayload(req.Context(), auth.TokenPayload{UserID: "u1", Perms: auth.PermissionMatrix{"*": {"*"}}}))
	h.ClusterMiddleware(serve).ServeHTTP(w, req)
}

// discardWriter takes an answer as the gateway's socket does, without holding it, and says its status.
type discardWriter struct {
	header http.Header
	code   int
}

func (d *discardWriter) Header() http.Header {
	if d.header == nil {
		d.header = http.Header{}
	}
	return d.header
}
func (d *discardWriter) Write(b []byte) (int, error) { return len(b), nil }
func (d *discardWriter) WriteHeader(code int)        { d.code = code }

type consoleCut struct {
	Available bool `json:"available"`
	Results   []struct {
		Metric map[string]interface{} `json:"metric"`
		Points []struct{ T, V float64 }
	} `json:"results"`
	More *int `json:"more"`
}

func allocatedBy(read func()) uint64 {
	runtime.GC()
	var before, after runtime.MemStats
	runtime.ReadMemStats(&before)
	read()
	runtime.ReadMemStats(&after)
	return after.TotalAlloc - before.TotalAlloc
}

// A range of 7 495 series of 241 points (what a dashboard's panel reads of a busy cluster) allocates under 64 MiB where
// the whole reading took about 815 MiB, and answers 200 series with the 7 295 left out as "more".
func TestTheConsoleReadsARangeOfThousandsOfSeriesInBoundedMemory(t *testing.T) {
	if testing.Short() {
		t.Skip("allocates tens of MiB")
	}
	for _, n := range []int{4482, 7495, 20000} {
		h, _ := cutStoreAt(t, cutProxyRange, n, 241)
		target := "/x?start=1764140000&end=1764143600&step=15&query=" + url.QueryEscape("up")
		d := &discardWriter{}
		total := allocatedBy(func() { consoleServe(h, h.PrometheusQueryRange, target, d) })
		t.Logf("%d series: %d MiB allocated (TotalAlloc %d bytes)", n, total>>20, total)
		w := consoleGet(h, h.PrometheusQueryRange, target)
		if d.code != http.StatusOK || w.Code != http.StatusOK {
			t.Fatalf("%d series: %d %.200s", n, w.Code, w.Body.String())
		}
		var a consoleCut
		if err := json.Unmarshal(w.Body.Bytes(), &a); err != nil {
			t.Fatal(err)
		}
		if len(a.Results) != 200 || a.More == nil || *a.More != n-200 || len(a.Results[0].Points) != 241 {
			t.Fatalf("%d series: %d kept, more %v", n, len(a.Results), a.More)
		}
		if n == 7495 && total > 64<<20 {
			t.Errorf("7 495 series allocated %d MiB, over 64", total>>20)
		}
	}
}

// A range vector of an instant query (x[2d]) and a range answer are held as typed samples: 200 series of 1 250 samples
// (the whole budget) allocate under 64 MiB, where one map a sample took over 100 (encoding the 250 000 points of the
// answer is most of the rest), and the answer is {"t","v"} points with a value that is not finite left out.
func TestTheConsolesInstantRangeVectorIsHeldAsTypedSamples(t *testing.T) {
	if testing.Short() {
		t.Skip("allocates tens of MiB")
	}
	h, store := cutStoreAt(t, cutProxyInstant, 200, 1250)
	d := &discardWriter{}
	total := allocatedBy(func() { consoleServe(h, h.PrometheusQuery, "/x?query=x%5B2d%5D", d) })
	t.Logf("instant, 200 series of 1 250 samples: %d MiB allocated (TotalAlloc %d bytes)", total>>20, total)
	w := consoleGet(h, h.PrometheusQuery, "/x?query=x%5B2d%5D")
	if d.code != http.StatusOK || w.Code != http.StatusOK || total > 64<<20 {
		t.Fatalf("%d, %d MiB allocated: %.200s", w.Code, total>>20, w.Body.String())
	}
	var a consoleCut
	if err := json.Unmarshal(w.Body.Bytes(), &a); err != nil || len(a.Results) != 200 || len(a.Results[0].Points) != 1250 {
		t.Fatalf("%v, %d series", err, len(a.Results))
	}
	store.set(`{"status":"success","data":{"resultType":"matrix","result":[{"metric":{"a":"b"},"values":[[1764140000,"1.5"],[1764140015,"NaN"],[1764140030,"+Inf"],[1764140045,"2"]]}]}}`)
	got := consoleGet(h, h.PrometheusQuery, "/x?query=y1").Body.String()
	want := `{"available":true,"results":[{"metric":{"a":"b"},"points":[{"t":1764140000,"v":1.5},{"t":1764140045,"v":2}],"value":null}]}`
	if strings.TrimSpace(got) != want {
		t.Errorf("%s", got)
	}
}

// The range route holds its points as typed samples too: 200 series of 1 250 allocate under 64 MiB, which one map a
// sample does not.
func TestTheConsolesRangeIsHeldAsTypedSamples(t *testing.T) {
	if testing.Short() {
		t.Skip("allocates tens of MiB")
	}
	h, _ := cutStoreAt(t, cutProxyRange, 200, 1250)
	d := &discardWriter{}
	total := allocatedBy(func() {
		consoleServe(h, h.PrometheusQueryRange, "/x?start=1764140000&end=1764158750&step=15&query=up", d)
	})
	t.Logf("range, 200 series of 1 250 samples: %d MiB allocated (TotalAlloc %d bytes)", total>>20, total)
	if d.code != http.StatusOK || total > 64<<20 {
		t.Fatalf("%d, %d MiB allocated", d.code, total>>20)
	}
}

// A range answer the decoder takes (250 200 points, under the query pool's bound) is refused by the console with the
// 422 and its own words, and 200 series of 1 250 points (250 000) go through.
func TestTheConsoleRefusesARangeAnswerPastItsSampleBudget(t *testing.T) {
	const target = "/x?start=1764140000&end=1764158750&step=15&query=up"
	h, _ := cutStoreAt(t, cutProxyRange, 200, 1251)
	w := consoleGet(h, h.PrometheusQueryRange, target)
	if w.Code != http.StatusUnprocessableEntity || !strings.Contains(w.Body.String(), "250,000 samples") {
		t.Fatalf("%d %.200s, want the 422 naming 250,000 samples", w.Code, w.Body.String())
	}
	h, _ = cutStoreAt(t, cutProxyRange, 200, 1250)
	if w := consoleGet(h, h.PrometheusQueryRange, target); w.Code != http.StatusOK {
		t.Fatalf("%d %.200s, want 200 at the budget", w.Code, w.Body.String())
	}
}

func consoleGetFrom(h *Handler, serve http.HandlerFunc, target, origin string) *httptest.ResponseRecorder {
	rec := httptest.NewRecorder()
	req := httptest.NewRequest(http.MethodGet, target+"&cluster=c1", nil)
	req.Header.Set(QueryOriginHeader, origin)
	req = req.WithContext(auth.WithPayload(req.Context(), auth.TokenPayload{UserID: "u1", Perms: auth.PermissionMatrix{"*": {"*"}}}))
	h.ClusterMiddleware(serve).ServeHTTP(rec, req)
	return rec
}

// A dashboard read that reaches the console's routes (the query pool off) is held to the decoder's bound and not to
// the console's 250,000: 200 series of 1 251 points answer 200 and 300 series are cut with "more". The console's own
// screens, and the AI, keep the 422 on the same answer.
func TestADashboardReadOnTheConsoleRoutesIsNotHeldToTheConsolesSampleBudget(t *testing.T) {
	const target = "/x?start=1764140000&end=1764158750&step=15&query=up"
	h, _ := cutStoreAt(t, cutProxyRange, 200, 1251)
	for _, origin := range []string{"dashboard/timeseries", "explore/metrics", "editor/stat"} {
		if w := consoleGetFrom(h, h.PrometheusQueryRange, target, origin); w.Code != http.StatusUnprocessableEntity || !strings.Contains(w.Body.String(), "250,000 samples") {
			t.Fatalf("%s with the module off: %d %.200s, want the console's 422", origin, w.Code, w.Body.String())
		}
	}
	h.SetModulesOn("dashboards")
	for _, origin := range []string{"dashboard/timeseries", "explore/metrics", "editor/stat"} {
		if w := consoleGetFrom(h, h.PrometheusQueryRange, target, origin); w.Code != http.StatusOK {
			t.Fatalf("%s: %d %.200s, want 200", origin, w.Code, w.Body.String())
		}
	}
	for _, origin := range []string{"", "ai", "other/none", "console/x"} {
		if w := consoleGetFrom(h, h.PrometheusQueryRange, target, origin); w.Code != http.StatusUnprocessableEntity || !strings.Contains(w.Body.String(), "250,000 samples") {
			t.Fatalf("%q: %d %.200s, want the console's 422", origin, w.Code, w.Body.String())
		}
	}
	h, _ = cutStoreAt(t, cutProxyRange, 300, 1251)
	h.SetModulesOn("dashboards")
	w := consoleGetFrom(h, h.PrometheusQueryRange, target, "dashboard/timeseries")
	var a consoleCut
	if err := json.Unmarshal(w.Body.Bytes(), &a); err != nil || w.Code != http.StatusOK || len(a.Results) != 200 || a.More == nil || *a.More != 100 {
		t.Fatalf("%d %v, %d series, more %v", w.Code, err, len(a.Results), a.More)
	}
}

// An answer past the decoder's bound is a 422 for a dashboard read too, in the decoder's words.
func TestADashboardReadPastTheDecodersBoundIsStillRefused(t *testing.T) {
	const target = "/x?start=1764140000&end=1764158750&step=15&query=up"
	h, _ := cutStoreAt(t, cutProxyRange, 200, 2501)
	h.SetModulesOn("dashboards")
	w := consoleGetFrom(h, h.PrometheusQueryRange, target, "dashboard/timeseries")
	if w.Code != http.StatusUnprocessableEntity || !strings.Contains(w.Body.String(), "500,000 samples") {
		t.Fatalf("%d %.200s, want the 422 naming 500,000 samples", w.Code, w.Body.String())
	}
}

// An answer past the decoder's bound is the console's 422 in the console's words when the module is off, whatever origin
// the read says (promCutError).
func TestADashboardReadPastTheDecodersBoundWithTheModuleOffIsTheConsoles422(t *testing.T) {
	const target = "/x?start=1764140000&end=1764158750&step=15&query=up"
	h, _ := cutStoreAt(t, cutProxyRange, 200, 2501)
	w := consoleGetFrom(h, h.PrometheusQueryRange, target, "dashboard/timeseries")
	if w.Code != http.StatusUnprocessableEntity || !strings.Contains(w.Body.String(), "250,000 samples") || strings.Contains(w.Body.String(), "500,000") {
		t.Fatalf("%d %.200s, want the console's 422 naming 250,000 samples", w.Code, w.Body.String())
	}
}

// An instant read of a dashboard, Explore or the editor is held to the decoder's bound as a range read is: 200 series
// of 1 251 samples answer 200 with the module on and the 422 of 250,000 with it off or without such an origin.
func TestAnInstantDashboardReadIsNotHeldToTheConsolesSampleBudget(t *testing.T) {
	const target = "/x?query=x%5B2d%5D&time=1764140000"
	h, _ := cutStoreAt(t, cutProxyInstant, 200, 1251)
	if w := consoleGetFrom(h, h.PrometheusQuery, target, "dashboard/stat"); w.Code != http.StatusUnprocessableEntity || !strings.Contains(w.Body.String(), "250,000 samples") {
		t.Fatalf("module off: %d %.200s, want the console's 422", w.Code, w.Body.String())
	}
	h.SetModulesOn("dashboards")
	for _, origin := range []string{"dashboard/stat", "explore/metrics", "editor/stat"} {
		if w := consoleGetFrom(h, h.PrometheusQuery, target, origin); w.Code != http.StatusOK {
			t.Fatalf("%s: %d %.200s, want 200", origin, w.Code, w.Body.String())
		}
	}
	for _, origin := range []string{"", "ai", "other/none"} {
		if w := consoleGetFrom(h, h.PrometheusQuery, target, origin); w.Code != http.StatusUnprocessableEntity || !strings.Contains(w.Body.String(), "250,000 samples") {
			t.Fatalf("%q: %d %.200s, want the console's 422", origin, w.Code, w.Body.String())
		}
	}
}

// A dashboard read near the decoder's bound (200 series of 2 500 samples = 500,000) is held as typed samples: it
// allocates under 160 MiB where one map a sample took several times that.
func TestADashboardReadNearTheDecodersBoundIsHeldInBoundedMemory(t *testing.T) {
	if testing.Short() {
		t.Skip("allocates tens of MiB")
	}
	const target = "/x?start=1764140000&end=1764158750&step=15&query=up"
	h, _ := cutStoreAt(t, cutProxyRange, 200, 2500)
	h.SetModulesOn("dashboards")
	var w *httptest.ResponseRecorder
	total := allocatedBy(func() { w = consoleGetFrom(h, h.PrometheusQueryRange, target, "dashboard/timeseries") })
	t.Logf("range, 200 series of 2 500 samples: %d MiB allocated (TotalAlloc %d bytes)", total>>20, total)
	if w.Code != http.StatusOK || total > 160<<20 {
		t.Fatalf("%d, %d MiB allocated: %.200s", w.Code, total>>20, w.Body.String())
	}
}

// An instant read with a time is cut at 200 series as one without is: the rest are counted as "more".
func TestTheConsolesInstantReadAtATimeIsCutAtItsSeries(t *testing.T) {
	h, _ := cutStoreAt(t, cutProxyInstant, 300, 1)
	w := consoleGet(h, h.PrometheusQuery, "/x?query=x%5B2d%5D&time=1764140000")
	if w.Code != http.StatusOK {
		t.Fatalf("%d %.200s", w.Code, w.Body.String())
	}
	var a consoleCut
	if err := json.Unmarshal(w.Body.Bytes(), &a); err != nil || len(a.Results) != 200 || a.More == nil || *a.More != 100 {
		t.Fatalf("%v, %d series, more %v", err, len(a.Results), a.More)
	}
}

// One series of 2 100 000 samples (a year of a 15 s scrape in an instant query) is refused with the 422 without holding
// the series: it allocates under 160 MiB in all, where holding it took 475.
func TestTheConsoleRefusesOneHugeSeriesWithoutHoldingIt(t *testing.T) {
	if testing.Short() {
		t.Skip("allocates tens of MiB")
	}
	h, _ := cutStoreAt(t, cutProxyInstant, 1, 2100000)
	var w *httptest.ResponseRecorder
	total := allocatedBy(func() { w = consoleGet(h, h.PrometheusQuery, "/x?query=x%5B365d%5D") })
	t.Logf("1 series of 2 100 000 samples: %d MiB allocated (TotalAlloc %d bytes)", total>>20, total)
	if w.Code != http.StatusUnprocessableEntity || !strings.Contains(w.Body.String(), "250,000 samples") || total > 160<<20 {
		t.Fatalf("%d, %d MiB allocated: %.200s", w.Code, total>>20, w.Body.String())
	}
}

// An answer whose kept series would hold more than 250 000 samples is refused with a 422 saying so; one of 200 series of
// 1 000 is answered, and what is dropped does not count.
func TestTheConsoleRefusesAnAnswerOfMoreThanItsSampleBudget(t *testing.T) {
	if testing.Short() {
		t.Skip("allocates tens of MiB")
	}
	for _, c := range []struct {
		name    string
		path    string
		serve   func(*Handler) http.HandlerFunc
		target  string
		n, p    int
		want    int
		message string
	}{
		{"range 200×11 001", cutProxyRange, func(h *Handler) http.HandlerFunc { return h.PrometheusQueryRange }, "/x?start=1764140000&end=1764260015&step=15&query=r1", 200, 11001, http.StatusUnprocessableEntity, "250,000 samples"},
		{"range 200×1 000", cutProxyRange, func(h *Handler) http.HandlerFunc { return h.PrometheusQueryRange }, "/x?start=1764140000&end=1764155000&step=15&query=r2", 200, 1000, http.StatusOK, ""},
		{"instant 200×10 000", cutProxyInstant, func(h *Handler) http.HandlerFunc { return h.PrometheusQuery }, "/x?query=i1", 200, 10000, http.StatusUnprocessableEntity, "250,000 samples"},
		{"range, 7 495 series of 241 (what is dropped does not count)", cutProxyRange, func(h *Handler) http.HandlerFunc { return h.PrometheusQueryRange }, "/x?start=1764140000&end=1764143600&step=15&query=r3", 7495, 241, http.StatusOK, ""},
	} {
		h, _ := cutStoreAt(t, c.path, c.n, c.p)
		w := consoleGet(h, c.serve(h), c.target)
		if w.Code != c.want || (c.message != "" && !strings.Contains(w.Body.String(), c.message)) {
			t.Errorf("%s: %d %.200s", c.name, w.Code, w.Body.String())
		}
	}
}

// cutOracle is how the console cut an answer when it read the whole of it: all items up to 200, past it the first 200 in
// the order of their labels (equal labels in the order they came) and "more".
func cutOracle(keys []string) (order []int, more int) {
	order = make([]int, len(keys))
	for i := range order {
		order[i] = i
	}
	if len(keys) <= 200 {
		return order, 0
	}
	sort.SliceStable(order, func(a, b int) bool { return keys[order[a]] < keys[order[b]] })
	return order[:200], len(keys) - 200
}

// The 200 an answer keeps, and their order, are those the whole answer's cut kept: the first 200 by labels (all in the
// order they came, up to 200), for random answers of up to 500 series whose labels come in any order and repeat.
func TestTheConsolesStreamedCutKeepsWhatTheWholeAnswersCutKept(t *testing.T) {
	h, store := cutStoreAt(t, cutProxyRange, 0, 0)
	rng := rand.New(rand.NewSource(20261210))
	names := []string{"pod", "namespace", "container", "job", "a_b", "__name__"}
	for round := 0; round < 40; round++ {
		n := rng.Intn(501)
		if round < 4 {
			n = []int{0, 200, 201, 500}[round]
		}
		keys := make([]string, n)
		parts := make([]string, n)
		for i := range parts {
			labels := map[string]interface{}{}
			var lb []string
			for _, name := range names {
				if rng.Intn(3) == 0 {
					v := strconv.Itoa(rng.Intn(40))
					labels[name] = v
					lb = append(lb, `"`+name+`":"`+v+`"`)
				}
			}
			keys[i] = labelKeyOf(labels)
			metric := `{` + strings.Join(lb, ",") + `}`
			if rng.Intn(2) == 0 {
				parts[i] = `{"values":[[1764140000,"` + strconv.Itoa(i) + `"]],"metric":` + metric + `}`
			} else {
				parts[i] = `{"metric":` + metric + `,"values":[[1764140000,"` + strconv.Itoa(i) + `"]]}`
			}
		}
		store.set(`{"status":"success","data":{"resultType":"matrix","result":[` + strings.Join(parts, ",") + `]}}`)
		order, wantMore := cutOracle(keys)
		w := consoleGet(h, h.PrometheusQueryRange, fmt.Sprintf("/x?start=1764140000&end=1764140000&step=1&query=q%d", round))
		var got consoleCut
		if err := json.Unmarshal(w.Body.Bytes(), &got); err != nil || w.Code != 200 {
			t.Fatalf("round %d: %d %v %s", round, w.Code, err, w.Body.String())
		}
		if len(got.Results) != len(order) {
			t.Fatalf("round %d (%d series): %d kept, want %d", round, n, len(got.Results), len(order))
		}
		if (wantMore > 0) != (got.More != nil) || (wantMore > 0 && wantMore != *got.More) {
			t.Fatalf("round %d: more %v, want %d", round, got.More, wantMore)
		}
		for i, idx := range order {
			if len(got.Results[i].Points) != 1 || int(got.Results[i].Points[0].V) != idx {
				t.Fatalf("round %d series %d: points %v, want the one that came %d-th", round, i, got.Results[i].Points, idx)
			}
		}
	}
}

func labelKeyOf(m map[string]interface{}) string {
	names := make([]string, 0, len(m))
	for name := range m {
		names = append(names, name)
	}
	sort.Strings(names)
	var b strings.Builder
	for _, name := range names {
		fmt.Fprintf(&b, "%s=%v\x00", name, m[name])
	}
	return b.String()
}
