package handler

import (
	"net/http"
	"net/url"
	"strings"
	"testing"
)

// The console's /api/v1/prometheus/query and the query pool's take an instant query's time as Prometheus's HTTP API
// takes it, and answer the same: with the pool off, the dashboards' /api/v1/obs/prometheus/query reaches the console's
// route, so a fixed-range panel reads the time it asks on either.

// instantRoutes are the two handlers of GET /api/v1/prometheus/query: the console's and the query pool's.
var instantRoutes = []struct {
	name  string
	serve func(*Handler, http.ResponseWriter, *http.Request)
}{
	{"console", (*Handler).PrometheusQuery},
	{"pool", (*Handler).PoolPrometheusQuery},
}

// A time in either form Prometheus's API takes reaches Prometheus as Unix seconds to the millisecond it evaluates at,
// and the console and the pool answer the same bytes; a read writes no audit row.
func TestTheInstantRoutesReadATimeAsPrometheusReadsIt(t *testing.T) {
	h, api := newPoolPromAPI(t)
	rows := &memAudit{}
	h.auditStore = rows
	api.instant = `{"status":"success","data":{"resultType":"vector","result":[{"metric":{"pod":"a"},"value":[1796256000,"0.5"]}]}}`
	q := url.QueryEscape(`sum by (pod) (up)`)
	for _, c := range []struct{ time, sent string }{
		{"1796256000", "1796256000"},
		{"1796256000.000", "1796256000"},
		{"1796256000.5", "1796256000.5"},
		{"1796256000.1234", "1796256000.123"},
		{"1796256000.9996", "1796256001"},
		{"1.7962560005e9", "1796256000.5"},
		{"-1.5", "-1.5"},
		{"2026-12-03T00:00:00Z", "1796256000"},
		{"2026-12-03T09:00:00.25+09:00", "1796256000.25"},
		{"2026-12-03T00:00:00.123456789Z", "1796256000.123"},
	} {
		var bodies []string
		for _, route := range instantRoutes {
			w := poolGet(h, route.serve, "/api/v1/prometheus/query?time="+url.QueryEscape(c.time)+"&query="+q)
			if w.Code != http.StatusOK {
				t.Fatalf("%s time=%s: %d %s", route.name, c.time, w.Code, w.Body)
			}
			if got := api.last("query").Get("time"); got != c.sent {
				t.Errorf("%s time=%s: Prometheus was asked at %q, want %q", route.name, c.time, got, c.sent)
			}
			bodies = append(bodies, w.Body.String())
		}
		if want := `{"available":true,"results":[{"metric":{"pod":"a"},"value":0.5}]}` + "\n"; bodies[0] != want || bodies[1] != want {
			t.Errorf("time=%s: the console answers %q and the pool %q, want both %q", c.time, bodies[0], bodies[1], want)
		}
	}
	if len(rows.rows) != 0 {
		t.Fatalf("a read wrote %d audit rows", len(rows.rows))
	}
}

// A time neither form reads is the API's own 400, in its words, and nothing reaches Prometheus: neither route answers
// at another time than was asked.
func TestTheInstantRoutesRefuseATimeTheyCannotRead(t *testing.T) {
	h, api := newPoolPromAPI(t)
	api.instant = `{"status":"success","data":{"resultType":"vector","result":[]}}`
	for _, bad := range []string{"15s", "2026-12-03", "2026-12-03 00:00:00", "now", "NaN", "Inf", "-Inf", "1e400", "1e16", " 1796256000", "1796256000s"} {
		for _, route := range instantRoutes {
			w := poolGet(h, route.serve, "/api/v1/prometheus/query?query=up&time="+url.QueryEscape(bad))
			says := `invalid parameter \"time\": cannot parse \"` + bad + `\" to a valid timestamp`
			if w.Code != http.StatusBadRequest || !strings.Contains(w.Body.String(), says) {
				t.Errorf("%s time=%q: %d %s, want 400 saying %s", route.name, bad, w.Code, w.Body, says)
			}
		}
	}
	if api.last("query") != nil {
		t.Fatalf("a refused time reached Prometheus: %v", api.last("query"))
	}
}

// Without a time the console's route sends Prometheus the query alone and answers the bytes it answered before it
// read time — a range vector's series as its points.
func TestWithoutATimeTheConsolesInstantQueryIsWhatItWas(t *testing.T) {
	h, api := newPoolPromAPI(t)
	rows := &memAudit{}
	h.auditStore = rows
	// each its own query: the service keeps an answer for its path a while
	for _, c := range []struct{ query, store, want string }{
		{
			`sum by (pod) (rate(container_cpu_usage_seconds_total[5m]))`,
			`{"status":"success","data":{"resultType":"vector","result":[{"metric":{"pod":"a"},"value":[1796256000,"0.25"]},{"metric":{"pod":"b"},"value":[1796256000,"NaN"]}]}}`,
			`{"available":true,"results":[{"metric":{"pod":"a"},"value":0.25},{"metric":{"pod":"b"},"value":null}]}`,
		},
		{
			`up{job="none"}`,
			`{"status":"success","data":{"resultType":"vector","result":[]}}`,
			`{"available":true,"results":[]}`,
		},
		{
			`container_memory_working_set_bytes[5m]`,
			`{"status":"success","data":{"resultType":"matrix","result":[{"metric":{"pod":"a"},"values":[[1796255940,"1"],[1796256000,"2"]]}]}}`,
			`{"available":true,"results":[{"metric":{"pod":"a"},"points":[{"t":1796255940,"v":1},{"t":1796256000,"v":2}],"value":null}]}`,
		},
	} {
		api.instant = c.store
		w := poolGet(h, (*Handler).PrometheusQuery, "/api/v1/prometheus/query?query="+url.QueryEscape(c.query))
		if w.Code != http.StatusOK || w.Body.String() != c.want+"\n" {
			t.Errorf("%s: %d %q, want 200 %q", c.query, w.Code, w.Body.String(), c.want)
		}
		if sent := api.last("query"); sent.Has("time") || sent.Get("query") != c.query {
			t.Errorf("%s: Prometheus was asked %v, want the query and no time", c.query, sent)
		}
	}
	if len(rows.rows) != 0 {
		t.Fatalf("a read wrote %d audit rows", len(rows.rows))
	}
}

// An expression that is a range vector (x[5m]) read at a time answers its samples as points, as query_range answers a
// series, a NaN sample left out, on both routes alike; a range query would have been refused by Prometheus.
func TestARangeVectorReadAtATimeAnswersItsSamples(t *testing.T) {
	h, api := newPoolPromAPI(t)
	api.instant = `{"status":"success","data":{"resultType":"matrix","result":[` +
		`{"metric":{"pod":"a"},"values":[[1796255760,"1"],[1796255820,"NaN"],[1796256000,"2.5"]]},` +
		`{"metric":{"pod":"b"},"values":[]}]}}`
	want := `{"available":true,"results":[{"metric":{"pod":"a"},"points":[{"t":1796255760,"v":1},{"t":1796256000,"v":2.5}]},{"metric":{"pod":"b"},"points":[]}]}` + "\n"
	for _, route := range instantRoutes {
		w := poolGet(h, route.serve, "/api/v1/prometheus/query?time=1796256000&query="+url.QueryEscape(`container_memory_working_set_bytes[5m]`))
		if w.Code != http.StatusOK || w.Body.String() != want {
			t.Errorf("%s: %d %q, want 200 %q", route.name, w.Code, w.Body.String(), want)
		}
		if sent := api.last("query"); sent.Get("time") != "1796256000" || sent.Get("query") != `container_memory_working_set_bytes[5m]` {
			t.Errorf("%s: Prometheus was asked %v", route.name, sent)
		}
	}
}
