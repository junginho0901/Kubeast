// What the metric and log query tools say about why an answer is empty, in one line (`empty_why`), with AI_EMPTY_RESULT_WHY
// (chart ai.emptyResultWhy): from what the call asked, and for prometheus_query one more read of the store, whether the
// metric the query names has series at all. Said as what the answer can tell, never as a finding about the cluster.
// Off, the answers and the reads are as they were.

package main

import (
	"context"
	"encoding/json"
	"fmt"
	"math"
	"net/http"
	"net/url"
	"regexp"
	"strings"
	"time"

	"github.com/junginho0901/kubeast/services/pkg/config"
)

// emptyResultWhy is AI_EMPTY_RESULT_WHY by the one switch rule, read at each answer.
func emptyResultWhy() bool { return config.EnvSwitch("AI_EMPTY_RESULT_WHY") }

// metricWithMatchers is the first metric a query selects by name and matchers: name{...}.
var metricWithMatchers = regexp.MustCompile(`([a-zA-Z_:][a-zA-Z0-9_:]*)\s*\{`)

// queryMetric is the metric name of the first selector with matchers in a PromQL text ("" when it has none).
func queryMetric(promql string) string {
	if m := metricWithMatchers.FindStringSubmatch(promql); m != nil {
		return m[1]
	}
	return ""
}

// metricSeries reads how many series the store holds under a metric name: -1 when the read failed or the store answered
// that it is not there to read.
func metricSeries(ctx context.Context, headers http.Header, metric string) int {
	q := url.Values{"query": {`count({__name__=` + fmt.Sprintf("%q", metric) + `})`}}
	status, body, err := k8sServiceGet(ctx, headers, "/prometheus/query", q)
	if err != nil || status != http.StatusOK {
		return -1
	}
	return seriesCountOf(body)
}

// seriesCountOf is the series count in k8s-service's answer to a count(...) instant query: the first row's value, a JSON
// number (the answer of /prometheus/query puts the value there as a number, not as Prometheus's [time, "value"] pair).
// -1 when the store was not available, the answer does not parse, or the value is not a finite number of 0 or more; 0
// when no row came back.
func seriesCountOf(body []byte) int {
	var reply struct {
		Available bool                     `json:"available"`
		Results   []map[string]interface{} `json:"results"`
	}
	if json.Unmarshal(body, &reply) != nil || !reply.Available {
		return -1
	}
	if len(reply.Results) == 0 {
		return 0
	}
	v, ok := reply.Results[0]["value"].(float64)
	if !ok || math.IsNaN(v) || math.IsInf(v, 0) || v < 0 {
		return -1
	}
	return int(v)
}

// promEmptyWhy is the line for a prometheus_query that matched no series: whether the store holds series of the metric the
// query names (one more read), with the window the query read.
func promEmptyWhy(ctx context.Context, headers http.Header, promql string, isRange bool, start, end time.Time) string {
	span := "the newest sample of each series within the store's lookback (5 minutes by default)"
	if isRange {
		span = "the window " + start.UTC().Format(time.RFC3339) + " to " + end.UTC().Format(time.RFC3339)
	}
	metric := queryMetric(promql)
	if metric == "" {
		kube := ""
		if emptyResultWhyKube() {
			kube = kubeWhy(ctx, headers, kubeInputFromPromQL(promql))
		}
		return "No series matched; the query names no metric with matchers, so whether the metric exists was not looked up. It read " + span + ". " + filtersWhy(promql) + kube
	}
	n := metricSeries(ctx, headers, metric)
	more := ""
	if emptyResultWhyRead() {
		more = promMoreWhy(ctx, headers, promql, isRange, metric, n)
	}
	if emptyResultWhyKube() {
		more += kubeWhy(ctx, headers, kubeInputFromPromQL(promql))
	}
	switch {
	case n == 0:
		later := "it may have had series earlier."
		if isRange {
			later = "it may have had series earlier, in the window asked for too."
		}
		return "The store holds no series named " + metric + " in its last 5 minutes (the default lookback): it is not scraped now, or its name differs (prometheus_metrics finds names); " + later + more
	case n > 0:
		reasons := "a label name or value differs (prometheus_labels lists them), none had a sample in " + span
		if filtersOut.MatchString(stripPromStrings(promql)) {
			reasons += ", or the query's comparison, and/unless or join filtered every series out"
		}
		return fmt.Sprintf("The store holds %d series named %s now. None matched: %s. %s", n, metric, reasons, filtersWhy(promql)) + more
	}
	return "No series matched; whether " + metric + " exists in the store could not be read. It read " + span + ". " + filtersWhy(promql) + more
}

// filtersOut finds a comparison against a number, or a set or join operator, in a PromQL text: what can leave an empty answer
// that is the answer.
var filtersOut = regexp.MustCompile(`\)\s*(==|!=|>=|<=|>|<)\s*[-0-9.(]|\}\s*(==|!=|>=|<=|>|<)\s*[-0-9.(]|\s(and|unless)\s|\bon\s*\(|\bignoring\s*\(|\s(==|>=|<=|!=|>|<)\s+[-0-9.]`)

// promStringLiteral is a quoted PromQL string: "…", '…' or `…`, with backslash escapes in the first two.
var promStringLiteral = regexp.MustCompile("\"(?:[^\"\\\\]|\\\\.)*\"|'(?:[^'\\\\]|\\\\.)*'|`[^`]*`")

// stripPromStrings empties the quoted strings of a PromQL text, so a word or operator inside a matcher value is not read as one.
func stripPromStrings(promql string) string { return promStringLiteral.ReplaceAllString(promql, `""`) }

// filtersWhy says that a query with a filter can be empty because nothing passed it, which is then the answer.
func filtersWhy(promql string) string {
	if filtersOut.MatchString(stripPromStrings(promql)) {
		return "The query filters (a comparison or and/unless/on): when it asks which series pass, an empty answer is the answer."
	}
	return ""
}

// lokiEmptyWhy is the line for a loki_query that matched nothing, from the query and the window it read. It says the
// selector matches no stream only for a query that is the selector alone (with a range and closing brackets, for a rate
// of it): anything after the selector (a line filter, a word filter, a pipeline, a comparison) can be what left nothing.
func lokiEmptyWhy(logql string, start, end time.Time) string {
	window := "the window " + start.UTC().Format(time.RFC3339) + " to " + end.UTC().Format(time.RFC3339)
	_, closeAt := lokiSelectorSpan(logql)
	if closeAt < 0 {
		return "Nothing matched in " + window + ": the query holds no stream selector this could read, so whether the selector or what follows it left nothing is not known."
	}
	rest := strings.TrimSpace(logql[closeAt+1:])
	switch {
	case strings.ContainsAny(rest, "|!"):
		return "Nothing matched in " + window + ": the selector may match streams and the line filter after it remove every line, or the selector matches no stream; the selector alone tells which."
	case !selectorAlone(rest):
		return "Nothing matched in " + window + ": the selector may match no stream, or what follows it (a filter, a pipeline or a comparison) left nothing; the selector alone tells which."
	}
	return "Nothing matched in " + window + ": the selector matches no stream with a line in that window (a label name or value differs, or nothing was logged then; loki_labels lists them)."
}

// selectorAlone says the text after a query's selector is no more than a range and closing brackets (the selector of a
// rate or a count over it).
func selectorAlone(rest string) bool {
	rest = strings.TrimSpace(strings.NewReplacer(")", " ").Replace(rest))
	if strings.HasPrefix(rest, "[") {
		end := strings.Index(rest, "]")
		if end < 0 {
			return false
		}
		rest = strings.TrimSpace(rest[end+1:])
	}
	return rest == ""
}
