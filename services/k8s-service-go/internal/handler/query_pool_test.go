package handler

import (
	"encoding/json"
	"fmt"
	"math/rand"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/prometheus/client_golang/prometheus"

	"github.com/junginho0901/kubeast/services/pkg/auth"
)

// poolCounts reads the query pool's counts as a query server's registry serves them, by "<name>/<reason>".
func poolCounts(t *testing.T) map[string]float64 {
	t.Helper()
	reg := prometheus.NewRegistry()
	reg.MustRegister(QueryPoolCollectors()...)
	families, err := reg.Gather()
	if err != nil {
		t.Fatal(err)
	}
	got := map[string]float64{}
	for _, f := range families {
		for _, s := range f.GetMetric() {
			reason := ""
			for _, l := range s.GetLabel() {
				if l.GetName() == "reason" {
					reason = l.GetValue()
				}
			}
			got[f.GetName()+"/"+reason] = s.GetCounter().GetValue()
		}
	}
	return got
}

// Both refusal reasons are there from the start, at 0 until the first.
func TestThePoolsCountsAreThereFromTheStart(t *testing.T) {
	got := poolCounts(t)
	for _, key := range []string{"kubeast_query_pool_refusals_total/per_person", "kubeast_query_pool_refusals_total/points", "kubeast_query_pool_series_cut_total/"} {
		if _, ok := got[key]; !ok {
			t.Errorf("no series %s in %v", key, got)
		}
	}
}

// poolPromAPI is an API server whose Prometheus Service answers, through the API server proxy, every instant query with
// instant and every range query with ranged, and keeps the parameters of the last of each.
type poolPromAPI struct {
	mu              sync.Mutex
	instant, ranged string
	asked           map[string]url.Values
	// hits counts the reads that reached the store by its path; pause holds each read of the range for that long
	hits  map[string]int
	pause time.Duration
}

func (a *poolPromAPI) last(path string) url.Values {
	a.mu.Lock()
	defer a.mu.Unlock()
	return a.asked[path]
}

func newPoolPromAPI(t *testing.T) (*Handler, *poolPromAPI) {
	t.Helper()
	t.Setenv("PROMETHEUS_ENABLED", "true")
	t.Setenv("PROMETHEUS_SERVICE", "monitoring/prometheus:9090")
	t.Setenv("PROMETHEUS_CLUSTER_LABEL", "")
	a := &poolPromAPI{asked: map[string]url.Values{}, hits: map[string]int{}}
	api := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		a.mu.Lock()
		defer a.mu.Unlock()
		switch r.URL.Path {
		case "/api/v1/namespaces/monitoring/services/prometheus:9090/proxy/api/v1/query":
			a.asked["query"] = r.URL.Query()
			_, _ = w.Write([]byte(a.instant))
		case "/api/v1/namespaces/monitoring/services/prometheus:9090/proxy/api/v1/query_range":
			a.asked["query_range"] = r.URL.Query()
			a.hits["query_range"]++
			pause := a.pause
			a.mu.Unlock()
			time.Sleep(pause)
			a.mu.Lock()
			_, _ = w.Write([]byte(a.ranged))
		default:
			w.WriteHeader(http.StatusNotFound)
			_, _ = w.Write([]byte(`{"kind":"Status","apiVersion":"v1","status":"Failure","reason":"NotFound","code":404}`))
		}
	}))
	t.Cleanup(api.Close)
	return metricsHandler(t, api.URL), a
}

var poolReader = auth.TokenPayload{UserID: "u1", Perms: auth.PermissionMatrix{"*": {"*"}}}

func poolGet(h *Handler, serve func(*Handler, http.ResponseWriter, *http.Request), target string) *httptest.ResponseRecorder {
	w := httptest.NewRecorder()
	serve(h, w, logSearchRequestAs(target, "c1", "", poolReader))
	return w
}

// An instant query of a panel reads its range's end: the pool sends Prometheus the time it is given, and without one
// answers what the console's route answers, byte for byte.
func TestThePoolsInstantQueryReadsAtTheTimeItIsGiven(t *testing.T) {
	h, api := newPoolPromAPI(t)
	api.instant = `{"status":"success","data":{"resultType":"vector","result":[{"metric":{"pod":"a"},"value":[1764140000,"0.25"]},{"metric":{"pod":"b"},"value":[1764140000,"NaN"]}]}}`
	q := url.QueryEscape(`sum by (pod) (rate(container_cpu_usage_seconds_total[5m]))`)

	w := poolGet(h, (*Handler).PoolPrometheusQuery, "/api/v1/prometheus/query?time=1764140000&query="+q)
	want := `{"available":true,"results":[{"metric":{"pod":"a"},"value":0.25},{"metric":{"pod":"b"},"value":null}]}` + "\n"
	if w.Code != http.StatusOK || w.Body.String() != want {
		t.Fatalf("with a time: %d %q, want 200 %q", w.Code, w.Body.String(), want)
	}
	if got := api.last("query").Get("time"); got != "1764140000" {
		t.Fatalf("Prometheus was asked at time %q, want 1764140000", got)
	}
	// a client that writes the seconds as a float
	if w := poolGet(h, (*Handler).PoolPrometheusQuery, "/api/v1/prometheus/query?time=1764140060.000&query="+q); w.Code != http.StatusOK || api.last("query").Get("time") != "1764140060" {
		t.Fatalf("time 1764140060.000: %d, asked at %q", w.Code, api.last("query").Get("time"))
	}

	pool := poolGet(h, (*Handler).PoolPrometheusQuery, "/api/v1/prometheus/query?query="+q)
	if api.last("query").Has("time") {
		t.Fatalf("without a time Prometheus was asked at %q", api.last("query").Get("time"))
	}
	console := poolGet(h, (*Handler).PrometheusQuery, "/api/v1/prometheus/query?query="+q)
	if pool.Code != console.Code || pool.Body.String() != console.Body.String() {
		t.Fatalf("without a time the pool answers %d %q, the console %d %q", pool.Code, pool.Body.String(), console.Code, console.Body.String())
	}
}

// A range the pool cannot read is a 400 that says which and why, where the console's route reads its default (the last
// 24 hours at 5 minutes) and answers something else than was asked; a time neither reads is the API's own 400 on both.
func TestThePoolRefusesTimesItCannotReadInsteadOfReadingTheDefault(t *testing.T) {
	h, api := newPoolPromAPI(t)
	api.instant = `{"status":"success","data":{"resultType":"vector","result":[]}}`
	api.ranged = `{"status":"success","data":{"resultType":"matrix","result":[]}}`
	q := url.QueryEscape(`up`)
	for _, c := range []struct {
		serve  func(*Handler, http.ResponseWriter, *http.Request)
		params string
		says   string
	}{
		// an instant query's time is read as the console's route reads it (prometheus_instant_time_test.go)
		{(*Handler).PoolPrometheusQuery, "time=15s", `invalid parameter \"time\": cannot parse \"15s\" to a valid timestamp`},
		{(*Handler).PoolPrometheusQuery, "time=2026-12-03", `cannot parse \"2026-12-03\" to a valid timestamp`},
		{(*Handler).PoolPrometheusQueryRange, "end=1764140600&step=60", "start is required, in whole seconds"},
		{(*Handler).PoolPrometheusQueryRange, "start=1764140000&step=60", "end is required, in whole seconds"},
		{(*Handler).PoolPrometheusQueryRange, "start=1764140000&end=1764140600", "step is required, in whole seconds"},
		{(*Handler).PoolPrometheusQueryRange, "start=1764140000.25&end=1764140600&step=60", "start must be whole seconds"},
		{(*Handler).PoolPrometheusQueryRange, "start=1764140000&end=1764140600&step=15s", "step must be whole seconds"},
		{(*Handler).PoolPrometheusQueryRange, "start=1764140000&end=1764140600&step=0.5", "step must be whole seconds"},
		{(*Handler).PoolPrometheusQueryRange, "start=1764140000&end=1764140600&step=0", "step must be 1 second or more"},
		{(*Handler).PoolPrometheusQueryRange, "start=1764140600&end=1764140000&step=60", "end must not be before start"},
	} {
		w := poolGet(h, c.serve, "/x?query="+q+"&"+c.params)
		if w.Code != http.StatusBadRequest || !strings.Contains(w.Body.String(), c.says) {
			t.Errorf("%s: %d %s, want 400 saying %q", c.params, w.Code, w.Body.String(), c.says)
		}
	}
	if api.last("query") != nil || api.last("query_range") != nil {
		t.Fatalf("a refused request reached Prometheus: %v %v", api.last("query"), api.last("query_range"))
	}
	if w := poolGet(h, (*Handler).PoolPrometheusQueryRange, "/x?start=1&end=2&step=1"); w.Code != http.StatusBadRequest || !strings.Contains(w.Body.String(), "query parameter required") {
		t.Fatalf("no query: %d %s", w.Code, w.Body.String())
	}
}

// Prometheus refuses a range of more than 11 000 steps; the pool refuses it first, in words that say what to change,
// and counts it. 11 000 steps is taken.
func TestThePoolRefusesARangeOfMoreStepsThanPrometheusTakes(t *testing.T) {
	h, api := newPoolPromAPI(t)
	api.ranged = `{"status":"success","data":{"resultType":"matrix","result":[]}}`
	before := poolCounts(t)["kubeast_query_pool_refusals_total/points"]
	w := poolGet(h, (*Handler).PoolPrometheusQueryRange, "/x?query=up&start=0&end=11001&step=1")
	if w.Code != http.StatusBadRequest || !strings.Contains(w.Body.String(), "the range is 11001 steps and Prometheus takes at most 11000: take a longer step") {
		t.Fatalf("11 001 steps: %d %s", w.Code, w.Body.String())
	}
	if got := poolCounts(t)["kubeast_query_pool_refusals_total/points"] - before; got != 1 {
		t.Fatalf("points refusals counted %v, want 1", got)
	}
	if api.last("query_range") != nil {
		t.Fatal("the refused range reached Prometheus")
	}
	if w := poolGet(h, (*Handler).PoolPrometheusQueryRange, "/x?query=up&start=0&end=11000&step=1"); w.Code != http.StatusOK {
		t.Fatalf("11 000 steps: %d %s", w.Code, w.Body.String())
	}
}

// A range the pool takes is sent as given (the screen has aligned it) and answered as the console's route answers it.
func TestThePoolsRangeIsTheConsolesAnswerForTheSameRange(t *testing.T) {
	h, api := newPoolPromAPI(t)
	api.ranged = `{"status":"success","data":{"resultType":"matrix","result":[` +
		`{"metric":{"pod":"a"},"values":[[1764140000,"0.25"],[1764140060,"NaN"],[1764140120,"0.5"]]},` +
		`{"metric":{"pod":"b"},"values":[[1764140000,"1"]]}]}}`
	target := "/api/v1/prometheus/query_range?start=1764140000&end=1764140120&step=60&query=" + url.QueryEscape(`sum by (pod) (up)`)
	pool := poolGet(h, (*Handler).PoolPrometheusQueryRange, target)
	sent := api.last("query_range")
	console := poolGet(h, (*Handler).PrometheusQueryRange, target)
	if pool.Code != http.StatusOK || pool.Body.String() != console.Body.String() {
		t.Fatalf("pool %d %q, console %d %q", pool.Code, pool.Body.String(), console.Code, console.Body.String())
	}
	if sent.Get("start") != "1764140000" || sent.Get("end") != "1764140120" || sent.Get("step") != "60" {
		t.Fatalf("Prometheus was asked %v", sent)
	}
}

// Past 200 series an answer keeps 200, the same ones on every refresh (by their labels, whatever order the store
// answered in), and says how many it left out; up to 200 the answer has no "more".
func TestThePoolKeeps200SeriesAndSaysHowManyMore(t *testing.T) {
	h, api := newPoolPromAPI(t)
	series := func(n int, instant bool) string {
		pods := rand.Perm(n)
		parts := make([]string, n)
		for i, p := range pods {
			if instant {
				parts[i] = fmt.Sprintf(`{"metric":{"pod":"p%03d"},"value":[1764140000,"%d"]}`, p, p)
			} else {
				parts[i] = fmt.Sprintf(`{"metric":{"pod":"p%03d"},"values":[[1764140000,"%d"]]}`, p, p)
			}
		}
		kind := "matrix"
		if instant {
			kind = "vector"
		}
		return `{"status":"success","data":{"resultType":"` + kind + `","result":[` + strings.Join(parts, ",") + `]}}`
	}
	type answer struct {
		Results []struct {
			Metric map[string]string `json:"metric"`
		} `json:"results"`
		More *int `json:"more"`
	}
	read := func(w *httptest.ResponseRecorder) answer {
		t.Helper()
		var a answer
		if w.Code != http.StatusOK {
			t.Fatalf("%d %s", w.Code, w.Body.String())
		}
		if err := json.Unmarshal(w.Body.Bytes(), &a); err != nil {
			t.Fatal(err)
		}
		return a
	}
	before := poolCounts(t)["kubeast_query_pool_series_cut_total/"]
	for i, instant := range []bool{true, false} {
		for run := 0; run < 3; run++ {
			api.instant, api.ranged = series(250, true), series(250, false)
			var w *httptest.ResponseRecorder
			if instant {
				w = poolGet(h, (*Handler).PoolPrometheusQuery, fmt.Sprintf("/x?query=up%%2B%d%d", i, run))
			} else {
				w = poolGet(h, (*Handler).PoolPrometheusQueryRange, fmt.Sprintf("/x?start=1764140000&end=1764140000&step=1&query=up%%2B%d%d", i, run))
			}
			a := read(w)
			if len(a.Results) != 200 || a.More == nil || *a.More != 50 {
				t.Fatalf("instant %v: %d series, more %v; want 200 and 50", instant, len(a.Results), a.More)
			}
			for j, s := range a.Results {
				if want := fmt.Sprintf("p%03d", j); s.Metric["pod"] != want {
					t.Fatalf("instant %v run %d: series %d is %s, want %s", instant, run, j, s.Metric["pod"], want)
				}
			}
		}
	}
	if got := poolCounts(t)["kubeast_query_pool_series_cut_total/"] - before; got != 6 {
		t.Fatalf("cut answers counted %v, want 6", got)
	}
	api.instant = series(200, true)
	if a := read(poolGet(h, (*Handler).PoolPrometheusQuery, "/x?query=up%2B200")); len(a.Results) != 200 || a.More != nil {
		t.Fatalf("200 series: %d kept, more %v", len(a.Results), a.More)
	}
}

// Each person has the minute's reads on the pod; a read past them is a 429 that says the limit and when the next is
// there, and someone else's reads go on.
func TestTheQueryLimitRefusesAPersonPastTheirMinuteOnly(t *testing.T) {
	now := time.Unix(1764140000, 0)
	l := NewQueryLimit(3)
	l.now = func() time.Time { return now }
	served := 0
	next := l.Middleware(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) { served++; w.WriteHeader(http.StatusOK) }))
	as := func(person string) *httptest.ResponseRecorder {
		w := httptest.NewRecorder()
		r := httptest.NewRequest(http.MethodGet, "/api/v1/prometheus/query", nil)
		next.ServeHTTP(w, r.WithContext(auth.WithPayload(r.Context(), auth.TokenPayload{UserID: person})))
		return w
	}
	before := poolCounts(t)["kubeast_query_pool_refusals_total/per_person"]
	for i := 0; i < 3; i++ {
		if w := as("a"); w.Code != http.StatusOK {
			t.Fatalf("read %d of a: %d", i+1, w.Code)
		}
	}
	w := as("a")
	if w.Code != http.StatusTooManyRequests || w.Header().Get("Retry-After") != "20" ||
		!strings.Contains(w.Body.String(), "too many dashboard queries: 3 a minute for each person on this server; the next in 20 s") {
		t.Fatalf("the 4th read of a: %d Retry-After %q %s", w.Code, w.Header().Get("Retry-After"), w.Body.String())
	}
	if w := as("b"); w.Code != http.StatusOK {
		t.Fatalf("b after a's minute: %d", w.Code)
	}
	now = now.Add(20 * time.Second)
	if w := as("a"); w.Code != http.StatusOK {
		t.Fatalf("a 20 s later: %d", w.Code)
	}
	if served != 5 {
		t.Fatalf("%d reads served, want 5", served)
	}
	if got := poolCounts(t)["kubeast_query_pool_refusals_total/per_person"] - before; got != 1 {
		t.Fatalf("per_person refusals counted %v, want 1", got)
	}
}

// The limit keeps only the people whose minute is not whole again: a crowd that came once leaves nothing behind.
func TestTheQueryLimitForgetsThoseWhoseMinuteIsWholeAgain(t *testing.T) {
	now := time.Unix(1764140000, 0)
	l := NewQueryLimit(240)
	l.now = func() time.Time { return now }
	for i := 0; i < 1000; i++ {
		if ok, _ := l.take(fmt.Sprintf("u%d", i)); !ok {
			t.Fatalf("u%d refused", i)
		}
	}
	// half a minute later busy spends its minute; another half and the next read sweeps: the 1 000 are whole again,
	// busy has half of its minute back
	now = now.Add(30 * time.Second)
	for i := 0; i < 240; i++ {
		l.take("busy")
	}
	now = now.Add(30 * time.Second)
	l.take("late")
	l.mu.Lock()
	defer l.mu.Unlock()
	_, busy := l.people["busy"]
	_, late := l.people["late"]
	if len(l.people) != 2 || !busy || !late {
		t.Fatalf("after the sweep the limit keeps %d people (busy %v, late %v), want busy and late", len(l.people), busy, late)
	}
}

// QUERY_POOL_PER_PERSON_PER_MINUTE is the chart's modules.dashboards.queryPool.perPersonPerMinute; unset or below 1 it
// is 240.
func TestTheQueryLimitComesFromItsVariable(t *testing.T) {
	for v, want := range map[string]int{"": 240, "60": 60, "0": 240, "-5": 240, "x": 240} {
		t.Setenv("QUERY_POOL_PER_PERSON_PER_MINUTE", v)
		if got := QueryPerPersonPerMinute(); got != want {
			t.Errorf("%q: %d, want %d", v, got, want)
		}
	}
}
