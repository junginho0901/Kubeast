package handler

import (
	"net/http"
	"net/url"
	"testing"
)

// A dashboard's instant panel asks /prometheus/query at its range's end, and its expression may be a scalar
// (scalar(…), time(), a number) or a string: with a time the console's route and the query pool read both, as one
// series of no labels, and answer the same bytes. Without a time every answer stays what it was.

// With a time a scalar is one series of no labels holding its value (null for NaN, as a vector's), and a string one
// series of no labels whose value is null and whose text is the string's, on both routes alike; a read writes no row.
func TestTheInstantRoutesAnswerAScalarOrAStringReadAtATime(t *testing.T) {
	h, api := newPoolPromAPI(t)
	rows := &memAudit{}
	h.auditStore = rows
	// each its own query: the service keeps an answer for its path a while
	for _, c := range []struct{ query, store, want string }{
		{
			`scalar(sum(up))`,
			`{"status":"success","data":{"resultType":"scalar","result":[1796256000,"42"]}}`,
			`{"available":true,"results":[{"metric":{},"value":42}]}`,
		},
		{
			`time()`,
			`{"status":"success","data":{"resultType":"scalar","result":[1796256000.5,"1796256000.5"]}}`,
			`{"available":true,"results":[{"metric":{},"value":1796256000.5}]}`,
		},
		{
			`scalar(up{job="none"})`,
			`{"status":"success","data":{"resultType":"scalar","result":[1796256000,"NaN"]}}`,
			`{"available":true,"results":[{"metric":{},"value":null}]}`,
		},
		{
			`"build 7"`,
			`{"status":"success","data":{"resultType":"string","result":[1796256000,"build 7"]}}`,
			`{"available":true,"results":[{"metric":{},"text":"build 7","value":null}]}`,
		},
	} {
		api.instant = c.store
		for _, route := range instantRoutes {
			w := poolGet(h, route.serve, "/api/v1/prometheus/query?time=1796256000&query="+url.QueryEscape(c.query))
			if w.Code != http.StatusOK || w.Body.String() != c.want+"\n" {
				t.Errorf("%s %s: %d %q, want 200 %q", route.name, c.query, w.Code, w.Body.String(), c.want)
			}
			if sent := api.last("query"); sent.Get("time") != "1796256000" || sent.Get("query") != c.query {
				t.Errorf("%s %s: Prometheus was asked %v", route.name, c.query, sent)
			}
		}
	}
	if len(rows.rows) != 0 {
		t.Fatalf("a read wrote %d audit rows", len(rows.rows))
	}
}

// Without a time the pool answers a range vector, a string and a scalar in the bytes the console does.
func TestWithoutATimeThePoolAnswersWhatTheConsoleDoes(t *testing.T) {
	h, api := newPoolPromAPI(t)
	for _, c := range []struct{ query, store string }{
		{`up[5m]`, `{"status":"success","data":{"resultType":"matrix","result":[{"metric":{"pod":"a"},"values":[[1796255940,"1"],[1796256000,"2"]]}]}}`},
		{`"hello"`, `{"status":"success","data":{"resultType":"string","result":[1796256000,"hello"]}}`},
		{`scalar(sum(up))`, `{"status":"success","data":{"resultType":"scalar","result":[1796256000,"42"]}}`},
	} {
		api.instant = c.store
		path := "/api/v1/prometheus/query?query=" + url.QueryEscape(c.query)
		console := poolGet(h, (*Handler).PrometheusQuery, path)
		pool := poolGet(h, (*Handler).PoolPrometheusQuery, path)
		if console.Code != http.StatusOK || pool.Code != console.Code || pool.Body.String() != console.Body.String() {
			t.Errorf("%s: the pool answers %d %q, the console %d %q", c.query, pool.Code, pool.Body.String(), console.Code, console.Body.String())
		}
	}
}

// Without a time the console's route and the pool's read a scalar answer alike, and Prometheus is asked the query alone.
func TestWithoutATimeAScalarIsReadAlike(t *testing.T) {
	h, api := newPoolPromAPI(t)
	api.instant = `{"status":"success","data":{"resultType":"scalar","result":[1796256000,"42"]}}`
	q := url.QueryEscape(`scalar(sum(up))`)
	console := poolGet(h, (*Handler).PrometheusQuery, "/api/v1/prometheus/query?query="+q)
	if console.Code != http.StatusOK || console.Body.String() != `{"available":true,"results":[{"metric":{},"value":42}]}`+"\n" {
		t.Fatalf("console without a time: %d %s, want the scalar", console.Code, console.Body)
	}
	if sent := api.last("query"); sent.Has("time") || sent.Get("query") != `scalar(sum(up))` {
		t.Fatalf("Prometheus was asked %v, want the query and no time", sent)
	}
	pool := poolGet(h, (*Handler).PoolPrometheusQuery, "/api/v1/prometheus/query?query="+q)
	if pool.Code != console.Code || pool.Body.String() != console.Body.String() {
		t.Fatalf("without a time the pool answers %d %q, the console %d %q", pool.Code, pool.Body.String(), console.Code, console.Body.String())
	}
	// the same query at a time afterwards is read as well
	if w := poolGet(h, (*Handler).PrometheusQuery, "/api/v1/prometheus/query?time=1796256000&query="+q); w.Code != http.StatusOK || w.Body.String() != `{"available":true,"results":[{"metric":{},"value":42}]}`+"\n" {
		t.Fatalf("at a time: %d %q", w.Code, w.Body.String())
	}
	if again := poolGet(h, (*Handler).PrometheusQuery, "/api/v1/prometheus/query?query="+q); again.Code != console.Code || again.Body.String() != console.Body.String() {
		t.Fatalf("without a time after the read at a time: %d %q, want %d %q", again.Code, again.Body.String(), console.Code, console.Body.String())
	}
}
