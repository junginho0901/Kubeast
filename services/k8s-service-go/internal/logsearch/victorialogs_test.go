package logsearch

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strconv"
	"strings"
	"sync"
	"testing"
	"time"
)

type vlStandIn struct {
	srv  *httptest.Server
	mu   sync.Mutex
	seen []*http.Request
}

func newVLStandIn(t *testing.T, answer http.HandlerFunc) *vlStandIn {
	t.Helper()
	v := &vlStandIn{}
	v.srv = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		v.mu.Lock()
		v.seen = append(v.seen, r.Clone(context.Background()))
		v.mu.Unlock()
		answer(w, r)
	}))
	t.Cleanup(v.srv.Close)
	return v
}

func (v *vlStandIn) requests() []*http.Request {
	v.mu.Lock()
	defer v.mu.Unlock()
	return append([]*http.Request(nil), v.seen...)
}

func (v *vlStandIn) searcher(t *testing.T, edit func(*Config)) *Searcher {
	t.Helper()
	c := vlConfig(v.srv.URL)
	if edit != nil {
		edit(&c)
	}
	s, err := New(c)
	if err != nil {
		t.Fatal(err)
	}
	return s
}

func lineJSON(ts time.Time, msg string, extra ...string) string {
	s := fmt.Sprintf(`{"_time":%q,"_msg":%q,"k8s.namespace.name":"apps","k8s.pod.name":"web-0","k8s.container.name":"app"`, ts.UTC().Format(time.RFC3339Nano), msg)
	for i := 0; i+1 < len(extra); i += 2 {
		s += fmt.Sprintf(",%q:%q", extra[i], extra[i+1])
	}
	return s + "}\n"
}

func TestIsStats(t *testing.T) {
	for q, want := range map[string]bool{
		"error | stats count()":                  true,
		"error | stats by (a) count() c":         true,
		"error | count()":                        true,
		"error | by (a) count()":                 true,
		"error | uniq_values(a)":                 true,
		"error | sum (x)":                        true,
		`"| stats count()"`:                      false,
		"error # | stats count()":                false,
		"error # c\n| stats count()":             true,
		"(a | stats count())":                    false,
		"error | fields a, b":                    false,
		"error | count_things(x)":                false,
		"error":                                  false,
		"error | sort by (_time) | limit 5":      false,
		`error | extract "x<y>" | stats count()`: true,
		"error | 'x' | by":                       true,
		"* | STATS count() c":                    true,
		"* | Stats count() c":                    true,
		"* | COUNT() c":                          true,
		"* | BY (a) count() c":                   true,
		"* | by (a) COUNT() c":                   true,
		"* | FIELDS a":                           false,
		"* | mİn(_time) x":                       true,
		"* | #c\nstats count() n":                true,
		"* | \vstats count() n":                  true,
		"* | by (a) count() n":                   true,
		"* | sum\n(x)":                           true,
		`* | "stats" count()`:                    false,
		`* | stats "a`:                           false,
	} {
		if got := isStats(q); got != want {
			t.Errorf("isStats(%q) = %v, want %v", q, got, want)
		}
	}
}

func TestOptionsGuard(t *testing.T) {
	for q, want := range map[string]bool{
		"options(concurrency=1) error": true,
		"error | options ( x )":        true,
		"error options (x)":            true,
		`"options(x)"`:                 false,
		"`options(x)`":                 false,
		"# options(x)":                 false,
		"# c\noptions(x)":              true,
		"myoptions(x)":                 false,
		"OPTIONS(ignore_global_time_filter=true) *": true,
		"Options(ignore_global_time_filter=true) *": true,
		"oPtIoNs (x) *":                   true,
		`"OPTIONS(x)"`:                    false,
		"# OPTIONS(x)":                    false,
		"MYOPTIONS(x)":                    false,
		"options":                         false,
		"options x":                       false,
		"error | stats count() options()": true,
		"optİons(ignore_global_time_filter=true) *": true,
		"OPTİONS (x) *": true,
		"_time:5m | union (optİons(time_offset=3h) *)":   true,
		"options #c\n(ignore_global_time_filter=true) *": true,
		"options\v(ignore_global_time_filter=true) *":    true,
		"options (ignore_global_time_filter=true) *":     true,
		"options (x) *":           true,
		"options#c\n(x) *":        true,
		"options # a\n# b\n(x) *": true,
		"*":                       false,
		`"options" (x)`:           false,
		`'options'(x)`:            false,
		`options:x`:               false,
		`error options_x(y)`:      false,
		`options = (x)`:           false,
		`"abc options(x)`:         false, // refused as a quote that does not end, not as options
		`error "a\q" options(x)`:  false,
	} {
		err := checkLogsQL(q)
		if got := errors.Is(err, ErrInvalidLogQL) && strings.Contains(err.Error(), "options(...)"); got != want {
			t.Errorf("checkLogsQL(%q) = %v, want options refusal %v", q, err, want)
		}
	}
	if err := checkLogsQL(strings.Repeat("a", MaxLogQLLength+1)); !errors.Is(err, ErrInvalidLogQL) {
		t.Error("a long query")
	}
	if err := checkLogsQL("  "); !errors.Is(err, ErrInvalidLogQL) {
		t.Error("an empty query")
	}
	if err := checkLogsQL("a\xffb"); !errors.Is(err, ErrInvalidLogQL) {
		t.Error("invalid UTF-8")
	}
}

func FuzzOptionsGuard(f *testing.F) {
	f.Add("x")
	f.Add("\"")
	f.Add("a\nb")
	f.Add("`#'")
	f.Fuzz(func(t *testing.T, s string) {
		if !hasOptions("options(" + s) {
			t.Errorf("options( then %q was not found", s)
		}
		if hasOptions(strconv.Quote("options(" + s)) {
			t.Errorf("options( inside a string was found: %q", s)
		}
		if hasOptions("#" + strings.ReplaceAll(strings.ReplaceAll(s, "\n", " "), "\r", " ") + " options(") {
			t.Errorf("options( inside a comment was found: %q", s)
		}
	})
}

func TestSearchSendsTheScopeTheRangeAndTheTenant(t *testing.T) {
	v := newVLStandIn(t, func(w http.ResponseWriter, r *http.Request) {
		_, _ = w.Write([]byte(lineJSON(time.Date(2026, 12, 8, 1, 0, 0, 0, time.UTC), "hello", "trace_id", "abc", "service.name", "web")))
	})
	s := v.searcher(t, func(c *Config) {
		c.Tenant = "12:34"
		c.TraceID = func(f map[string]string, line string) string { return f["trace_id"] }
	})
	start, end := time.Date(2026, 12, 8, 0, 0, 0, 0, time.UTC), time.Date(2026, 12, 8, 2, 0, 0, 0, time.UTC)
	res, err := s.Search(context.Background(), Request{Cluster: "self", Namespace: "apps", Text: "a.b", Start: start, End: end, Limit: 10, Forward: true})
	if err != nil || len(res.Lines) != 1 {
		t.Fatalf("%+v, %v", res, err)
	}
	if l := res.Lines[0]; l.Namespace != "apps" || l.Pod != "web-0" || l.Container != "app" || l.Line != "hello" || l.TraceID != "abc" || l.Service != "web" {
		t.Errorf("line %+v", l)
	}
	r := v.requests()[0]
	q := r.URL.Query()
	if r.URL.Path != "/select/logsql/query" || r.Header.Get("AccountID") != "12" || r.Header.Get("ProjectID") != "34" || r.Header.Get("X-Scope-OrgID") != "" {
		t.Errorf("%s %v", r.URL.Path, r.Header)
	}
	want := map[string]string{
		"query":                `{"k8s.cluster.name"="kubeast","k8s.namespace.name"="apps"} _msg:~"a\\.b"`,
		"extra_stream_filters": `_stream:{"k8s.cluster.name"="kubeast","k8s.namespace.name"="apps"}`,
		"start":                "2026-12-08T00:00:00Z", "end": "2026-12-08T02:00:00Z",
		"limit": "10", "sort_direction": "asc", "timeout": "2s",
	}
	for k, w := range want {
		if q.Get(k) != w {
			t.Errorf("%s = %q, want %q", k, q.Get(k), w)
		}
	}
	// no tenant: no header
	s2 := v.searcher(t, nil)
	if _, err := s2.Search(context.Background(), Request{Cluster: "self", Start: start, End: end, Limit: 1}); err != nil {
		t.Fatal(err)
	}
	if r := v.requests()[1]; r.Header.Get("AccountID") != "" || r.Header.Get("ProjectID") != "" || r.URL.Query().Get("sort_direction") != "" {
		t.Errorf("headers %v query %v", r.Header, r.URL.Query())
	}
}

func TestLinesAreSortedAndCutAtTheLimit(t *testing.T) {
	base := time.Date(2026, 12, 8, 1, 0, 0, 0, time.UTC)
	v := newVLStandIn(t, func(w http.ResponseWriter, r *http.Request) {
		for _, m := range []int{3, 1, 5, 2, 4} {
			_, _ = w.Write([]byte(lineJSON(base.Add(time.Duration(m)*time.Minute), "m"+strconv.Itoa(m))))
		}
	})
	s := v.searcher(t, nil)
	for _, forward := range []bool{false, true} {
		res, err := s.Search(context.Background(), Request{Cluster: "self", Start: base, End: base.Add(time.Hour), Limit: 3, Forward: forward})
		if err != nil || len(res.Lines) != 3 || !res.Truncated {
			t.Fatalf("%+v, %v", res, err)
		}
		got := res.Lines[0].Line + res.Lines[1].Line + res.Lines[2].Line
		if forward && (got != "m1m2m3" || !res.Oldest.Equal(base.Add(time.Minute)) || !res.Newest.Equal(base.Add(3*time.Minute))) {
			t.Errorf("forward %s %v %v", got, res.Oldest, res.Newest)
		}
		if !forward && (got != "m5m4m3" || !res.Newest.Equal(base.Add(5*time.Minute)) || !res.Oldest.Equal(base.Add(3*time.Minute))) {
			t.Errorf("backward %s %v %v", got, res.Oldest, res.Newest)
		}
	}
	res, err := s.Search(context.Background(), Request{Cluster: "self", Start: base, End: base.Add(time.Hour), Limit: 10})
	if err != nil || len(res.Lines) != 5 || res.Truncated || res.Bytes != 0 {
		t.Fatalf("%+v, %v", res, err)
	}
}

func TestAnswerIsCutAt32MiBWithoutAHalfLine(t *testing.T) {
	base := time.Date(2026, 12, 8, 1, 0, 0, 0, time.UTC)
	one := lineJSON(base, strings.Repeat("x", 16<<10))
	total := (32<<20)/len(one) + 5
	v := newVLStandIn(t, func(w http.ResponseWriter, r *http.Request) {
		for i := 0; i < total; i++ {
			_, _ = w.Write([]byte(one))
		}
	})
	s := v.searcher(t, func(c *Config) { c.MaxLines = 5000 })
	res, err := s.Search(context.Background(), Request{Cluster: "self", Start: base, End: base.Add(time.Hour), Limit: 5000})
	if err != nil {
		t.Fatal(err)
	}
	if want := (32 << 20) / len(one); len(res.Lines) != want || !res.Truncated {
		t.Errorf("%d lines (truncated %v), want the %d whole lines of 32 MiB", len(res.Lines), res.Truncated, want)
	}
}

func TestStoreAnswersAreWrapped(t *testing.T) {
	v := newVLStandIn(t, func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Query().Get("query") == "" || strings.Contains(r.URL.Query().Get("query"), "boom") {
			http.Error(w, strings.Repeat("e", 500), http.StatusBadRequest)
			return
		}
		http.Error(w, "down", http.StatusServiceUnavailable)
	})
	s := v.searcher(t, nil)
	_, err := s.Query(context.Background(), QueryRequest{Cluster: "self", Query: "boom", Start: time.Now().Add(-time.Hour), End: time.Now(), Limit: 5})
	var se *StoreError
	if !errors.As(err, &se) || se.Status != 400 || !strings.HasPrefix(se.Body, "VictoriaLogs could not run the LogsQL: eee") || len(se.Body) != len("VictoriaLogs could not run the LogsQL: ")+300 || !se.NotRun {
		t.Fatalf("%v", err)
	}
	_, err = s.Query(context.Background(), QueryRequest{Cluster: "self", Query: "fine", Start: time.Now().Add(-time.Hour), End: time.Now(), Limit: 5})
	if !errors.As(err, &se) || se.Status != 503 || se.Body != "down" || se.NotRun {
		t.Fatalf("%v", err)
	}
}

func TestATenantOfAnotherFormIsRefusedBeforeTheRead(t *testing.T) {
	v := newVLStandIn(t, func(w http.ResponseWriter, r *http.Request) { _, _ = w.Write(nil) })
	s := v.searcher(t, nil)
	s.OwnStore = func(_ context.Context, id string) *Store { return &Store{URL: v.srv.URL, Tenant: "team-a"} }
	_, err := s.Search(context.Background(), Request{Cluster: "own", Start: time.Now().Add(-time.Hour), End: time.Now(), Limit: 5})
	if err == nil || err.Error() != `log store: tenant "team-a" is not AccountID[:ProjectID] (VictoriaLogs)` {
		t.Fatalf("%v", err)
	}
	if n := len(v.requests()); n != 0 {
		t.Errorf("%d requests", n)
	}
}

func TestOnlyTheConsolesPathsAreRead(t *testing.T) {
	v := newVLStandIn(t, func(w http.ResponseWriter, r *http.Request) {})
	s := v.searcher(t, nil)
	for _, p := range []string{"/select/logsql/tail", "/insert/jsonline", "/loki/api/v1/query_range"} {
		if _, err := s.vl.get(context.Background(), Store{URL: v.srv.URL}, p, map[string][]string{}, nil, time.Now(), time.Now()); err == nil {
			t.Errorf("%s was read", p)
		}
	}
	if n := len(v.requests()); n != 0 {
		t.Errorf("%d requests", n)
	}
}

func TestQueryRefusalsSendNothing(t *testing.T) {
	v := newVLStandIn(t, func(w http.ResponseWriter, r *http.Request) {})
	s := v.searcher(t, nil)
	now := time.Now()
	for name, c := range map[string]struct {
		req  QueryRequest
		want error
	}{
		"options":     {QueryRequest{Cluster: "self", Query: "options(x) error"}, ErrInvalidLogQL},
		"long":        {QueryRequest{Cluster: "self", Query: strings.Repeat("a", MaxLogQLLength+1)}, ErrInvalidLogQL},
		"stats lines": {QueryRequest{Cluster: "self", Query: "error | stats count()"}, ErrNotLogQuery},
	} {
		c.req.Start, c.req.End, c.req.Limit = now.Add(-time.Hour), now, 5
		if _, err := s.Query(context.Background(), c.req); !errors.Is(err, c.want) {
			t.Errorf("%s: %v", name, err)
		}
	}
	if n := len(v.requests()); n != 0 {
		t.Errorf("%d requests", n)
	}
	// the query's text is sent as written: the scope is not put in it
	v2 := newVLStandIn(t, func(w http.ResponseWriter, r *http.Request) {})
	s2 := v2.searcher(t, nil)
	res, err := s2.Query(context.Background(), QueryRequest{Cluster: "self", Namespace: "apps", Query: "error | limit 5", Start: now.Add(-time.Hour), End: now, Limit: 5})
	if err != nil {
		t.Fatal(err)
	}
	q := v2.requests()[0].URL.Query()
	if q.Get("query") != "error | limit 5" || q.Get("extra_stream_filters") != `_stream:{"k8s.cluster.name"="kubeast","k8s.namespace.name"="apps"}` {
		t.Errorf("%v", q)
	}
	if res.EffectiveQuery != `extra_stream_filters=_stream:{"k8s.cluster.name"="kubeast","k8s.namespace.name"="apps"} query=error | limit 5` {
		t.Errorf("effective %q", res.EffectiveQuery)
	}
}

func TestStatsQueryStepDefault(t *testing.T) {
	v := newVLStandIn(t, func(w http.ResponseWriter, r *http.Request) {
		_, _ = w.Write([]byte(`{"status":"success","data":{"resultType":"matrix","result":[{"metric":{"c":"app"},"values":[[1,"3"]]}]}}`))
	})
	s := v.searcher(t, nil)
	end := time.Date(2026, 12, 8, 2, 0, 0, 0, time.UTC)
	for _, c := range []struct {
		span time.Duration
		step time.Duration
		want string
	}{{time.Hour, 0, "14s"}, {100 * time.Second, 0, "1s"}, {time.Hour, time.Minute, "60s"}, {24 * time.Hour, 0, "345s"}} {
		res, err := s.Query(context.Background(), QueryRequest{Cluster: "self", Query: "* | stats by (c) count()", Start: end.Add(-c.span), End: end, Limit: 5, Metric: true, Step: c.step})
		if err != nil || len(res.Series) != 1 || res.ResultType != "matrix" {
			t.Fatalf("%+v %v", res, err)
		}
		reqs := v.requests()
		r := reqs[len(reqs)-1]
		if r.URL.Path != "/select/logsql/stats_query_range" || r.URL.Query().Get("step") != c.want {
			t.Errorf("%s step %q, want %s", r.URL.Path, r.URL.Query().Get("step"), c.want)
		}
	}
}

func TestLabelsAreSortedWithoutTheStoresOwnFields(t *testing.T) {
	v := newVLStandIn(t, func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/select/logsql/field_names" {
			_, _ = w.Write([]byte(`{"values":[{"value":"_time","hits":9},{"value":"k8s.pod.name","hits":9},{"value":"_msg","hits":9},{"value":"a.b","hits":3}]}`))
			return
		}
		var vals []string
		for i := 0; i < MaxLabelValues+1; i++ {
			vals = append(vals, fmt.Sprintf(`{"value":"v%03d","hits":1}`, 300-i))
		}
		_, _ = w.Write([]byte(`{"values":[` + strings.Join(vals, ",") + `]}`))
	})
	s := v.searcher(t, nil)
	now := time.Now()
	res, err := s.Labels(context.Background(), LabelsRequest{Cluster: "self", Namespace: "apps", Start: now.Add(-time.Hour), End: now})
	if err != nil || strings.Join(res.Values, ",") != "a.b,k8s.pod.name" || res.Selector != `{"k8s.cluster.name"="kubeast","k8s.namespace.name"="apps"}` {
		t.Fatalf("%+v %v", res, err)
	}
	res, err = s.Labels(context.Background(), LabelsRequest{Cluster: "self", Label: "k8s.pod.name", Start: now.Add(-time.Hour), End: now})
	if err != nil || len(res.Values) != MaxLabelValues || !res.Truncated || res.Values[0] != "v100" {
		t.Fatalf("%d %v %v", len(res.Values), res.Truncated, err)
	}
	if got := v.requests()[1].URL.Query(); got.Get("field") != "k8s.pod.name" || got.Get("limit") != "201" {
		t.Errorf("%v", got)
	}
	if _, err := s.Labels(context.Background(), LabelsRequest{Cluster: "self", Label: `a"b`}); !errors.Is(err, ErrInvalidLogQL) {
		t.Errorf("%v", err)
	}
}

func TestPatternsAreGroupedAndCut(t *testing.T) {
	v := newVLStandIn(t, func(w http.ResponseWriter, r *http.Request) {
		for i := 0; i < MaxPatterns+3; i++ {
			_, _ = fmt.Fprintf(w, `{"_msg":"shape %d <N>","hits":"%d","first":"2026-12-08T00:10:00Z","last":"2026-12-08T01:10:00.5Z"}`+"\n", i, 100-i)
		}
	})
	s := v.searcher(t, nil)
	now := time.Now()
	res, err := s.Patterns(context.Background(), QueryRequest{Cluster: "self", Namespace: "apps", Query: "{}", Start: now.Add(-time.Hour), End: now})
	if err != nil || len(res.Patterns) != MaxPatterns || !res.Truncated || res.Total != MaxPatterns+3 || res.Patterns[0].Count != 100 || res.Patterns[0].Last.Nanosecond() != 5e8 {
		t.Fatalf("%+v %v", res, err)
	}
	if q := v.requests()[0].URL.Query().Get("query"); q != `* | collapse_nums prettify | stats by (_msg) count() hits, min(_time) first, max(_time) last | sort by (hits desc) | limit 500` {
		t.Errorf("%s", q)
	}
	for _, sel := range []string{"error | limit 1", "(a | b)"} {
		if _, err := s.Patterns(context.Background(), QueryRequest{Cluster: "self", Query: sel, Start: now.Add(-time.Hour), End: now}); !errors.Is(err, ErrInvalidLogQL) || !strings.Contains(err.Error(), "without pipes") {
			t.Errorf("%q: %v", sel, err)
		}
	}
	if _, err := s.Patterns(context.Background(), QueryRequest{Cluster: "self", Query: `"a | b"`, Start: now.Add(-time.Hour), End: now}); err != nil {
		t.Errorf("a pipe in a string: %v", err)
	}
	// a comment at the selector's end must not take the pipes after it
	if _, err := s.Patterns(context.Background(), QueryRequest{Cluster: "self", Query: `error # x`, Start: now.Add(-time.Hour), End: now}); err != nil {
		t.Errorf("a comment: %v", err)
	}
	rs := v.requests()
	if q := rs[len(rs)-1].URL.Query().Get("query"); q != "error # x\n | collapse_nums prettify | stats by (_msg) count() hits, min(_time) first, max(_time) last | sort by (hits desc) | limit 500" {
		t.Errorf("%q", q)
	}
	// a query the store's lexer cannot split is refused whole, so what follows a bad quote is never read as plain tokens
	for _, sel := range []string{`"abc options(x)`, "`a", `'a\q' options(x)`, "a\xffb"} {
		if err := checkLogsQL(sel); !errors.Is(err, ErrInvalidLogQL) {
			t.Errorf("%q: %v", sel, err)
		}
		if !hasOptions(sel) && sel != "a\xffb" {
			t.Errorf("hasOptions(%q) must fail closed", sel)
		}
	}
}

func TestNotServedByVictoriaLogs(t *testing.T) {
	v := newVLStandIn(t, func(w http.ResponseWriter, r *http.Request) {})
	s := v.searcher(t, nil)
	now := time.Now()
	if _, _, err := s.PatternSamples(context.Background(), QueryRequest{Cluster: "self", Query: "*", Start: now.Add(-time.Hour), End: now}); !errors.Is(err, ErrNotServed) {
		t.Errorf("%v", err)
	}
	if _, _, err := s.Estimate(context.Background(), QueryRequest{Cluster: "self", Query: "*", Start: now.Add(-time.Hour), End: now}); !errors.Is(err, ErrNotServed) {
		t.Errorf("%v", err)
	}
	// and Loki does not serve the window reads
	l := goldenSearcher(t, "http://loki.invalid:3100", nil)
	if _, _, _, err := l.WindowTotals(context.Background(), WindowRequest{Cluster: "self"}); !errors.Is(err, ErrNotServed) {
		t.Errorf("%v", err)
	}
	if _, _, err := l.WindowShapes(context.Background(), WindowRequest{Cluster: "self"}); !errors.Is(err, ErrNotServed) {
		t.Errorf("%v", err)
	}
	if _, _, _, err := l.WindowCounts(context.Background(), WindowRequest{Cluster: "self"}); !errors.Is(err, ErrNotServed) {
		t.Errorf("%v", err)
	}
}

func TestWindowReadsHoldTheWindowBounds(t *testing.T) {
	v := newVLStandIn(t, func(w http.ResponseWriter, r *http.Request) {
		q := r.URL.Query().Get("query")
		switch {
		case strings.Contains(q, "collapse_nums"):
			_, _ = w.Write([]byte(`{"_msg":"ERROR dial <N>","now":"9","prev":"0","first":"2026-12-08T01:20:00Z"}` + "\n" + `{"_msg":"panic <N>","now":"2","prev":"2","first":"2026-12-08T01:05:00Z"}` + "\n"))
		case strings.Contains(q, `stats by ("k8s.container.name")`):
			_, _ = w.Write([]byte(`{"k8s.container.name":"app","now":"11","prev":"2"}` + "\n" + `{"k8s.container.name":"sidecar","now":"0","prev":"4"}` + "\n"))
		default:
			_, _ = w.Write([]byte(`{"now":"40","prev":"25"}` + "\n"))
		}
	})
	s := v.searcher(t, nil)
	w := WindowRequest{Cluster: "self", Namespace: "apps", WorkloadKind: "StatefulSet", WorkloadName: "db",
		Now:    [2]time.Time{time.Date(2026, 12, 8, 1, 0, 0, 0, time.UTC), time.Date(2026, 12, 8, 2, 0, 0, 0, time.UTC)},
		Before: [2]time.Time{time.Date(2026, 12, 8, 0, 0, 0, 0, time.UTC), time.Date(2026, 12, 8, 1, 0, 0, 0, time.UTC)}, ErrorPattern: "(?i)(error|exception|fatal|panic)"}
	now, prev, eff, err := s.WindowTotals(context.Background(), w)
	sel := `{"k8s.cluster.name"="kubeast","k8s.namespace.name"="apps","k8s.pod.name"=~"db-[0-9]+"}`
	if err != nil || now != 40 || prev != 25 {
		t.Fatalf("%d %d %v", now, prev, err)
	}
	wantTotals := sel + ` | stats count() if (_time:[2026-12-08T00:00:00Z, 2026-12-08T01:00:00Z)) prev, count() if (_time:[2026-12-08T01:00:00Z, 2026-12-08T02:00:00Z)) now`
	if got := v.requests()[0].URL.Query(); got.Get("query") != wantTotals || got.Get("start") != "2026-12-08T00:00:00Z" || got.Get("end") != "2026-12-08T02:00:00Z" || got.Get("extra_stream_filters") != "_stream:"+sel {
		t.Errorf("%v", got)
	}
	if eff != "extra_stream_filters=_stream:"+sel+" query="+wantTotals {
		t.Errorf("%s", eff)
	}
	shapes, _, err := s.WindowShapes(context.Background(), w)
	if err != nil || len(shapes) != 2 || shapes[0].Shape != "ERROR dial <N>" || shapes[0].Now != 9 || shapes[1].Prev != 2 || !shapes[0].First.Equal(time.Date(2026, 12, 8, 1, 20, 0, 0, time.UTC)) {
		t.Fatalf("%+v %v", shapes, err)
	}
	wantShapes := sel + ` _msg:~"(?i)(error|exception|fatal|panic)" | collapse_nums prettify | stats by (_msg) count() if (_time:[2026-12-08T01:00:00Z, 2026-12-08T02:00:00Z)) now, count() if (_time:[2026-12-08T00:00:00Z, 2026-12-08T01:00:00Z)) prev, min(_time) if (_time:[2026-12-08T01:00:00Z, 2026-12-08T02:00:00Z)) first | filter now:>0 | sort by (now desc) | limit 200`
	if got := v.requests()[1].URL.Query().Get("query"); got != wantShapes {
		t.Errorf("%s", got)
	}
	cn, cp, _, err := s.WindowCounts(context.Background(), w)
	if err != nil || cn["app"] != 11 || cp["sidecar"] != 4 || len(cn) != 2 {
		t.Fatalf("%v %v %v", cn, cp, err)
	}
	if got := v.requests()[2].URL.Query().Get("query"); !strings.HasSuffix(got, `| limit 101`) || !strings.Contains(got, `stats by ("k8s.container.name") count() if`) {
		t.Errorf("%s", got)
	}
}

func TestStatusNamesTheMissingFields(t *testing.T) {
	v := newVLStandIn(t, func(w http.ResponseWriter, r *http.Request) {
		_, _ = w.Write([]byte(`{"values":[{"value":"_msg","hits":5},{"value":"k8s.cluster.name","hits":5},{"value":"k8s.namespace.name","hits":5},{"value":"k8s.container.name","hits":5}]}`))
	})
	s := v.searcher(t, nil)
	out := s.Status(context.Background(), "self")
	if out["available"] != true || out["backend"] != "victorialogs" {
		t.Fatalf("%v", out)
	}
	if m, _ := out["missing_fields"].([]string); len(m) != 1 || m[0] != "k8s.pod.name" {
		t.Errorf("%v", out["missing_fields"])
	}
	// the cluster scope alone, and the field names of the last five minutes
	q := v.requests()[0].URL.Query()
	if q.Get("query") != `{"k8s.cluster.name"="kubeast"}` || q.Get("extra_stream_filters") != `_stream:{"k8s.cluster.name"="kubeast"}` {
		t.Errorf("%v", q)
	}
	// Loki's status has neither
	l := goldenSearcher(t, "http://loki.invalid:3100", nil)
	if out := l.Status(context.Background(), "nobody"); out["backend"] != nil || out["missing_fields"] != nil {
		t.Errorf("%v", out)
	}
}

func TestAnEmptyScopeSendsNoExtraStreamFilter(t *testing.T) {
	v := newVLStandIn(t, func(w http.ResponseWriter, r *http.Request) {
		_, _ = w.Write([]byte(`{"values":[{"value":"_msg","hits":1}]}`))
	})
	s := v.searcher(t, nil)
	s.OwnStore = func(_ context.Context, id string) *Store {
		return &Store{URL: v.srv.URL, Kind: "victorialogs", ClusterLabel: ""}
	}
	out := s.Status(context.Background(), "default")
	if out["available"] != true {
		t.Errorf("status %v", out)
	}
	q := v.requests()[0].URL.Query()
	if _, has := q["extra_stream_filters"]; has || q.Get("query") != "*" {
		t.Errorf("query %v", q)
	}
	if got := vlEffective(nil, "error"); got != "query=error" {
		t.Errorf("effective %q", got)
	}
}
