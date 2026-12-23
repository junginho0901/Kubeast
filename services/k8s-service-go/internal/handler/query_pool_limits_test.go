package handler

import (
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/k8s"
)

// limitAPI is an API server whose Prometheus Service answers every read with status and body and keeps the parameters
// of the last read of each path.
type limitAPI struct {
	mu     sync.Mutex
	status int
	body   string
	asked  map[string]url.Values
}

func newLimitAPI(t *testing.T, status int, body string) (*Handler, *limitAPI) {
	t.Helper()
	t.Setenv("PROMETHEUS_ENABLED", "true")
	t.Setenv("PROMETHEUS_SERVICE", "monitoring/prometheus:9090")
	t.Setenv("PROMETHEUS_CLUSTER_LABEL", "")
	a := &limitAPI{status: status, body: body, asked: map[string]url.Values{}}
	api := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		a.mu.Lock()
		defer a.mu.Unlock()
		const base = "/api/v1/namespaces/monitoring/services/prometheus:9090/proxy/api/v1/"
		if strings.HasPrefix(r.URL.Path, base) {
			a.asked[strings.TrimPrefix(r.URL.Path, base)] = r.URL.Query()
			w.WriteHeader(a.status)
			_, _ = w.Write([]byte(a.body))
			return
		}
		w.WriteHeader(http.StatusNotFound)
	}))
	t.Cleanup(api.Close)
	return metricsHandler(t, api.URL), a
}

func (a *limitAPI) last(path string) url.Values {
	a.mu.Lock()
	defer a.mu.Unlock()
	return a.asked[path]
}

const limitRange = "/api/v1/prometheus/query_range?start=1764140000&end=1764147000&step=5&query="

// The pool sends the store a timeout on an instant and a range read: QUERY_POOL_STORE_TIMEOUT_SECONDS, 15 s by default,
// so a query too heavy for the store is stopped there.
func TestThePoolSendsTheStoreATimeout(t *testing.T) {
	h, api := newLimitAPI(t, http.StatusOK, `{"status":"success","data":{"resultType":"matrix","result":[]}}`)
	q := url.QueryEscape(`up`)
	poolGet(h, (*Handler).PoolPrometheusQueryRange, limitRange+q)
	poolGet(h, (*Handler).PoolPrometheusQuery, "/api/v1/prometheus/query?query="+q)
	if got := api.last("query_range").Get("timeout"); got != "13s" {
		t.Errorf("range read timeout = %q, want 13s (the 15 s client limit less 2 s)", got)
	}
	if got := api.last("query").Get("timeout"); got != "13s" {
		t.Errorf("instant read timeout = %q, want 13s", got)
	}
	t.Setenv("QUERY_POOL_STORE_TIMEOUT_SECONDS", "7")
	poolGet(h, (*Handler).PoolPrometheusQueryRange, limitRange+url.QueryEscape(`up == 1`))
	if got := api.last("query_range").Get("timeout"); got != "7s" {
		t.Errorf("with the setting at 7, range read timeout = %q, want 7s", got)
	}
}

// The timeout sent to the store is always shorter than the time the pool's store clients wait, whatever the setting: with
// the two equal the client gave up first and the store's own limit answer never came.
func TestTheTimeoutSentToTheStoreIsShorterThanTheClientsLimit(t *testing.T) {
	h, api := newLimitAPI(t, http.StatusOK, `{"status":"success","data":{"resultType":"matrix","result":[]}}`)
	for i, setting := range []string{"", "15", "20", "600"} {
		t.Setenv("QUERY_POOL_STORE_TIMEOUT_SECONDS", setting)
		poolGet(h, (*Handler).PoolPrometheusQueryRange, limitRange+url.QueryEscape(`up`+strings.Repeat(" == 1", i)))
		sent, err := time.ParseDuration(api.last("query_range").Get("timeout"))
		if err != nil || sent <= 0 || sent >= k8s.PromReadLimit {
			t.Errorf("setting %q: timeout sent %q, want under the client's %v", setting, api.last("query_range").Get("timeout"), k8s.PromReadLimit)
		}
	}
}

// The console's own routes send no timeout: only the pool sets one.
func TestTheConsolesPrometheusRoutesSendNoTimeout(t *testing.T) {
	h, api := newLimitAPI(t, http.StatusOK, `{"status":"success","data":{"resultType":"matrix","result":[]}}`)
	poolGet(h, (*Handler).PrometheusQueryRange, limitRange+url.QueryEscape(`up`))
	if api.last("query_range").Has("timeout") {
		t.Errorf("the console's range read sent timeout=%q", api.last("query_range").Get("timeout"))
	}
}

// A range of more steps than QUERY_POOL_MAX_RANGE_STEPS is refused before the store is asked.
func TestThePoolRefusesMoreStepsThanItsSettingBeforeAskingTheStore(t *testing.T) {
	h, api := newLimitAPI(t, http.StatusOK, `{"status":"success","data":{"resultType":"matrix","result":[]}}`)
	t.Setenv("QUERY_POOL_MAX_RANGE_STEPS", "1000")
	w := poolGet(h, (*Handler).PoolPrometheusQueryRange, limitRange+url.QueryEscape(`up`)) // 7000 s / 5 s = 1400 steps
	if w.Code != http.StatusBadRequest || !strings.Contains(w.Body.String(), "the range is 1400 steps and Prometheus takes at most 1000") {
		t.Fatalf("%d %s", w.Code, w.Body.String())
	}
	if api.last("query_range") != nil {
		t.Fatal("the store was asked a range the pool refuses")
	}
	t.Setenv("QUERY_POOL_MAX_RANGE_STEPS", "")
	if w := poolGet(h, (*Handler).PoolPrometheusQueryRange, limitRange+url.QueryEscape(`up`)); w.Code != http.StatusOK {
		t.Fatalf("with the default of 11000 steps: %d %s", w.Code, w.Body.String())
	}
}

// A query the store stops at its time limit, or for too many samples, is answered 422 in words that say what to change,
// not as the store's 5xx with its JSON.
func TestAQueryTheStoreStopsAtItsLimitIsAnswered422InWordsThatSayWhatToChange(t *testing.T) {
	cases := []struct {
		name         string
		status       int
		body, expect string
	}{
		{"time limit", http.StatusServiceUnavailable, `{"status":"error","errorType":"timeout","error":"query timed out in expression evaluation"}`, "time limit"},
		{"samples", http.StatusUnprocessableEntity, `{"status":"error","errorType":"execution","error":"query processing would load too many samples into memory in query execution"}`, "too many samples"},
		{"samples as cost_limit", http.StatusUnprocessableEntity, `{"status":"error","errorType":"cost_limit","error":"query processing would load too many samples into memory in query execution"}`, "too many samples"},
		{"series as cost_limit", http.StatusUnprocessableEntity, `{"status":"error","errorType":"cost_limit","error":"query processing would load too many series into memory"}`, "too many series"},
	}
	const heavy = `count(quantile_over_time(0.9, {__name__=~"container_.*"}[30m]))`
	reads := []struct {
		name  string
		serve func(*Handler, http.ResponseWriter, *http.Request)
		url   string
	}{
		{"range", (*Handler).PoolPrometheusQueryRange, limitRange + url.QueryEscape(heavy)},
		{"instant", (*Handler).PoolPrometheusQuery, "/api/v1/prometheus/query?query=" + url.QueryEscape(heavy)},
	}
	paths := []struct {
		name string
		make func(*testing.T, int, string) *Handler
	}{
		{"through the API server proxy", func(t *testing.T, status int, body string) *Handler { h, _ := newLimitAPI(t, status, body); return h }},
		{"external store", newExternalLimitHandler},
	}
	for _, p := range paths {
		for _, r := range reads {
			for _, c := range cases {
				t.Run(p.name+"/"+r.name+"/"+c.name, func(t *testing.T) {
					h := p.make(t, c.status, c.body)
					w := poolGet(h, r.serve, r.url)
					if w.Code != http.StatusUnprocessableEntity || !strings.Contains(w.Body.String(), c.expect) || !strings.Contains(w.Body.String(), "shorter range, a longer step or a narrower selector") {
						t.Fatalf("%d %s", w.Code, w.Body.String())
					}
					if strings.Contains(w.Body.String(), "errorType") {
						t.Fatalf("the store's own JSON is in the answer: %s", w.Body.String())
					}
				})
			}
		}
	}
}

// The words alone are not taken for a limit: a 400 that repeats the query's text, which can hold "timed out", stays the
// store's refusal, and a store down (500) stays a store down.
func TestAnAnswerThatOnlyMentionsALimitIsNotTakenForOne(t *testing.T) {
	for _, c := range []struct {
		status int
		body   string
	}{
		{http.StatusBadRequest, `{"status":"error","errorType":"bad_data","error":"invalid parameter \"query\": parse error: unexpected identifier \"timed\" in: query timed out"}`},
		{http.StatusInternalServerError, `{"status":"error","errorType":"internal","error":"too many samples of a bad disk"}`},
	} {
		h, _ := newLimitAPI(t, c.status, c.body)
		w := poolGet(h, (*Handler).PoolPrometheusQueryRange, limitRange+url.QueryEscape(`up`))
		if w.Code == http.StatusUnprocessableEntity || strings.Contains(w.Body.String(), "narrower selector") {
			t.Errorf("status %d: taken for a limit: %d %s", c.status, w.Code, w.Body.String())
		}
	}
}

// Only the pool turns a store's limit answer into a 422: the console's own Prometheus read of the same answer stays what
// it was, the store not answering (502), which the console's sections read as "Prometheus did not answer".
func TestTheConsolesPrometheusReadKeepsTheStoresLimitAnswerAs502(t *testing.T) {
	body := `{"status":"error","errorType":"timeout","error":"query timed out in expression evaluation"}`
	for name, make := range map[string]func(*testing.T, int, string) *Handler{
		"through the API server proxy": func(t *testing.T, status int, body string) *Handler { h, _ := newLimitAPI(t, status, body); return h },
		"external store":               newExternalLimitHandler,
	} {
		h := make(t, http.StatusServiceUnavailable, body)
		for route, serve := range map[string]func(*Handler, http.ResponseWriter, *http.Request){"query": (*Handler).PrometheusQuery, "query_range": (*Handler).PrometheusQueryRange} {
			target := "/api/v1/prometheus/" + route + "?query=" + url.QueryEscape(`up`) + "&start=1764140000&end=1764140060&step=60"
			w := poolGet(h, serve, target)
			if w.Code != http.StatusBadGateway || strings.Contains(w.Body.String(), "narrower selector") {
				t.Errorf("%s, console %s: %d %s, want 502 and not the pool's words", name, route, w.Code, w.Body.String())
			}
		}
	}
}

// newExternalLimitHandler is a handler on a Prometheus at an address (PROMETHEUS_URL) that answers every query but the
// source probe's with status and body.
func newExternalLimitHandler(t *testing.T, status int, body string) *Handler {
	t.Helper()
	store := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		switch q := r.URL.Query().Get("query"); {
		case q == "" || q == "1":
			_, _ = w.Write([]byte(`{"status":"success","data":{"resultType":"vector","result":[]}}`))
		default:
			w.WriteHeader(status)
			_, _ = w.Write([]byte(body))
		}
	}))
	t.Cleanup(store.Close)
	t.Setenv("PROMETHEUS_ENABLED", "true")
	t.Setenv("PROMETHEUS_URL", store.URL)
	t.Setenv("PROMETHEUS_SERVICE", "")
	t.Setenv("PROMETHEUS_CLUSTER_LABEL", "")
	api := httptest.NewServer(http.NotFoundHandler())
	t.Cleanup(api.Close)
	return metricsHandler(t, api.URL)
}
