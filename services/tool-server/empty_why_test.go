package main

import (
	"net/http"
	"strings"
	"testing"
	"time"
)

func promReply(r *http.Request, countAnswer string) (int, string) {
	if strings.Contains(r.URL.Query().Get("query"), "__name__") {
		return 200, countAnswer
	}
	return 200, `{"available":true,"results":[]}`
}

// An empty prometheus_query says why in empty_why only with AI_EMPTY_RESULT_WHY on, and then reads the metric's series once more.
func TestEmptyWhy_PrometheusSaysWhetherTheMetricExists(t *testing.T) {
	for _, c := range []struct {
		env, count, want string
		reads            int
	}{
		{"", `{"available":true,"results":[]}`, "", 1},
		{"true", `{"available":true,"results":[]}`, "holds no series named kube_x", 2},
		{"true", `{"available":true,"results":[{"metric":{},"value":12}]}`, "holds 12 series named kube_x", 2},
		{"true", `{"available":false}`, "could not be read", 2},
	} {
		t.Setenv("AI_EMPTY_RESULT_WHY", c.env)
		seen := fakeK8sService(t, func(r *http.Request) (int, string) { return promReply(r, c.count) })
		out, err := handlePrometheusQuery(ctxFor("c1"), map[string]interface{}{"promql": `sum(kube_x{pod="a"})`}, bearer())
		if err != nil {
			t.Fatal(err)
		}
		if len(*seen) != c.reads || (c.want == "") != !strings.Contains(out, "empty_why") || (c.want != "" && !strings.Contains(out, c.want)) {
			t.Fatalf("%+v: %d reads, %s", c, len(*seen), out)
		}
	}
}

// seriesCountOf reads the count k8s-service's /prometheus/query puts in the row, a JSON number, and says -1 for what is
// not a count.
func TestSeriesCountOf_ReadsK8sServicesNumberForm(t *testing.T) {
	for _, c := range []struct {
		body string
		want int
	}{
		{`{"available":true,"results":[{"metric":{},"value":12}]}`, 12},
		{`{"available":true,"results":[{"metric":{},"value":0}]}`, 0},
		{`{"available":true,"results":[]}`, 0},
		{`{"available":true,"results":[{"metric":{},"value":null}]}`, -1},
		{`{"available":true,"results":[{"metric":{},"value":-3}]}`, -1},
		{`{"available":true,"results":[{"metric":{},"value":"12"}]}`, -1},
		{`{"available":true,"results":[{"metric":{},"value":[1700000000,"12"]}]}`, -1},
		{`{"available":false}`, -1},
		{`not json`, -1},
	} {
		if got := seriesCountOf([]byte(c.body)); got != c.want {
			t.Errorf("%s: %d, want %d", c.body, got, c.want)
		}
	}
}

// A null value, a refused read, a failing store and an unavailable store all read as "could not be read", and an empty
// result list as no series.
func TestEmptyWhy_UnreadableCountsSayCouldNotBeRead(t *testing.T) {
	t.Setenv("AI_EMPTY_RESULT_WHY", "true")
	for name, c := range map[string]struct {
		status int
		body   string
		want   string
	}{
		"null value":  {200, `{"available":true,"results":[{"metric":{},"value":null}]}`, "could not be read"},
		"forbidden":   {403, `{"detail":"no"}`, "could not be read"},
		"server fail": {502, `{"detail":"upstream"}`, "could not be read"},
		"unavailable": {200, `{"available":false}`, "could not be read"},
		"no row":      {200, `{"available":true,"results":[]}`, "holds no series named kube_x"},
		"a count":     {200, `{"available":true,"results":[{"metric":{},"value":7}]}`, "holds 7 series named kube_x"},
	} {
		fakeK8sService(t, func(r *http.Request) (int, string) {
			if strings.Contains(r.URL.Query().Get("query"), "__name__") {
				return c.status, c.body
			}
			return 200, `{"available":true,"results":[]}`
		})
		out, err := handlePrometheusQuery(ctxFor("c1"), map[string]interface{}{"promql": `sum(kube_x{pod="a"})`}, bearer())
		if err != nil || !strings.Contains(out, c.want) {
			t.Errorf("%s: %v %s", name, err, out)
		}
	}
}

func TestEmptyWhy_AQueryWithoutAMetricSelectorReadsNothingMore(t *testing.T) {
	t.Setenv("AI_EMPTY_RESULT_WHY", "true")
	seen := fakeK8sService(t, func(r *http.Request) (int, string) { return 200, `{"available":true,"results":[]}` })
	out, err := handlePrometheusQuery(ctxFor("c1"), map[string]interface{}{"promql": `vector(0) > 1`}, bearer())
	if err != nil || len(*seen) != 1 || !strings.Contains(out, "names no metric with matchers") {
		t.Fatalf("%d reads, %v, %s", len(*seen), err, out)
	}
}

func TestEmptyWhy_LokiTellsFilterFromSelector(t *testing.T) {
	if got := lokiEmptyWhy(`{app="a"} |= "x"`, time.Time{}, time.Time{}, time.Minute); !strings.Contains(got, "line filter") {
		t.Fatal(got)
	}
	if got := lokiEmptyWhy(`{app="a"}`, time.Time{}, time.Time{}, time.Minute); strings.Contains(got, "line filter") || !strings.Contains(got, "no stream") {
		t.Fatal(got)
	}
}

// The line says the selector matches no stream only for a query that is the selector alone (or a range of it): a word
// filter (the form VictoriaLogs takes), a pipeline whose template holds a brace and a comparison all leave it open.
func TestEmptyWhy_LokiSaysNoStreamOnlyForTheSelectorAlone(t *testing.T) {
	for _, c := range []struct {
		logql  string
		stream bool // says the selector matches no stream
	}{
		{`{app="a"}`, true},
		{`rate({app="a"}[5m])`, true},
		{`sum(count_over_time({app="a"}[5m]))`, true},
		{`{app="a"} error`, false},
		{`{k8s.namespace.name="shop"} error`, false},
		{`{app="a"} |= "x" | line_format "{{.msg}}"`, false},
		{`sum(rate({app="a"}[5m])) > 10`, false},
		{`sum(rate({app="a"}[5m])) by (pod)`, false},
		{`{app="a} b"} word`, false},
		{`not a query`, false},
		// a function before the selector that is empty where the selector has lines, a word before it, a range shorter than the step
		{`absent_over_time({app="a"}[5m])`, false},
		{`error {app="a"}`, false},
		{`sum by (pod) (count_over_time({app="a"}[5m]))`, true},
		{`rate({app="a"}[30s])`, false},
		{`rate({app="a"}[1m])`, true},
		{`topk(5, sum by (pod) (rate({app="a"}[5m])))`, true},
		{`bottomk(2, count_over_time({app="a"}[5m]))`, true},
		{`_stream:{app="a"}`, true},
		{`rate({app="a"}[1.5m])`, true},
		{`rate({app="a"}[0.5m])`, false},
	} {
		got := lokiEmptyWhy(c.logql, time.Time{}, time.Time{}, time.Minute)
		if says := strings.Contains(got, "matches no stream with a line in that window"); says != c.stream {
			t.Errorf("%s: %s", c.logql, got)
		}
	}
}

// A query that filters says an empty answer can be the answer; one that does not, does not; a range query says the metric may have had series earlier.
func TestEmptyWhy_FilteringQueriesAndRanges(t *testing.T) {
	t.Setenv("AI_EMPTY_RESULT_WHY", "true")
	count := `{"available":true,"results":[{"metric":{},"value":3}]}`
	for _, c := range []struct {
		promql string
		filter bool
	}{
		{`increase(kube_x{namespace="a"}[1h]) > 0`, true},
		{`kube_x{namespace="a"} unless on (pod) kube_y{namespace="a"}`, true},
		{`kube_x{namespace="a"} != kube_y{namespace="a"}`, true},
		{`sum(kube_x{namespace="a"})`, false},
	} {
		fakeK8sService(t, func(r *http.Request) (int, string) { return promReply(r, count) })
		out, err := handlePrometheusQuery(ctxFor("c1"), map[string]interface{}{"promql": c.promql}, bearer())
		if err != nil || strings.Contains(out, "an empty answer is the answer") != c.filter || strings.Contains(out, "filtered every series out") != c.filter {
			t.Fatalf("%s: %v %s", c.promql, err, out)
		}
	}
	fakeK8sService(t, func(r *http.Request) (int, string) { return promReply(r, `{"available":true,"results":[]}`) })
	out, err := handlePrometheusQuery(ctxFor("c1"), map[string]interface{}{"promql": `sum(kube_x{pod="a"})`, "range": true}, bearer())
	if err != nil || !strings.Contains(out, "in the window asked for too") {
		t.Fatalf("%v %s", err, out)
	}
}

// An operator before a selector with no name is no metric name: the line is the one for a query that names none, and the store is not asked for "or".
func TestEmptyWhy_AnOperatorBeforeANamelessSelectorIsNotAMetric(t *testing.T) {
	t.Setenv("AI_EMPTY_RESULT_WHY", "true")
	if got := queryMetric(`{__name__="a"} or {__name__="b"}`); got != "" {
		t.Fatalf("metric %q", got)
	}
	if got := queryMetric(`kube_x{a="1"} or {__name__="b"}`); got != "kube_x" {
		t.Fatalf("metric %q", got)
	}
	seen := fakeK8sService(t, func(r *http.Request) (int, string) { return 200, `{"available":true,"results":[]}` })
	out, err := handlePrometheusQuery(ctxFor("c1"), map[string]interface{}{"promql": `{__name__="a"} or {__name__="b"}`}, bearer())
	if err != nil || len(*seen) != 1 || !strings.Contains(out, "names no metric with matchers") || strings.Contains(out, "named or") {
		t.Fatalf("%d reads, %v, %s", len(*seen), err, out)
	}
}

// The empty-store line names the lookback once, and for a range query says the window asked for may have had series.
func TestEmptyWhy_NoSeriesSaysTheLookbackOnce(t *testing.T) {
	t.Setenv("AI_EMPTY_RESULT_WHY", "true")
	fakeK8sService(t, func(r *http.Request) (int, string) { return promReply(r, `{"available":true,"results":[]}`) })
	for _, isRange := range []bool{false, true} {
		out, err := handlePrometheusQuery(ctxFor("c1"), map[string]interface{}{"promql": `sum(kube_x{pod="a"})`, "range": isRange}, bearer())
		if err != nil || !strings.Contains(out, "in its last 5 minutes") || strings.Contains(out, "then the store") ||
			strings.Count(out, "last 5 minutes") != 1 || strings.Contains(out, "in the window asked for too") != isRange {
			t.Fatalf("range=%v: %v %s", isRange, err, out)
		}
	}
}

// A bool comparison, an or, and a quoted word are not filters: an empty answer for them means the selector is wrong.
func TestEmptyWhy_BoolComparisonsOrAndQuotedWordsDoNotFilter(t *testing.T) {
	t.Setenv("AI_EMPTY_RESULT_WHY", "true")
	count := `{"available":true,"results":[{"metric":{},"value":3}]}`
	for _, promql := range []string{
		`sum by (pod) (rate(http_requests_total{job="x"}[5m])) > bool 0`,
		`up{job="x"} == bool 1`,
		`foo{a="b"} or bar{c="d"}`,
		`count(foo{msg=~".* and .*"})`,
	} {
		fakeK8sService(t, func(r *http.Request) (int, string) { return promReply(r, count) })
		out, err := handlePrometheusQuery(ctxFor("c1"), map[string]interface{}{"promql": promql}, bearer())
		if err != nil || strings.Contains(out, "an empty answer is the answer") || strings.Contains(out, "filtered every series out") {
			t.Fatalf("%s: %v %s", promql, err, out)
		}
	}
	// a comparison of one vector with another leaves an empty answer that is the answer, as one against a number does
	for _, promql := range []string{`foo{a="b"} > 0`, `foo{a="b"} unless on (pod) bar{c="d"}`, `foo{a="b"} > 0.9`,
		`kube_deployment_spec_replicas{namespace="a"} != kube_deployment_status_replicas_available{namespace="a"}`,
		`sum(a{x="1"}) by (pod) > sum(b{x="1"}) by (pod)`, `sum(a{x="1"}) > sum(b{x="1"})`} {
		if !filtersOut.MatchString(stripPromStrings(promql)) {
			t.Fatalf("%s is a filter", promql)
		}
	}
}
