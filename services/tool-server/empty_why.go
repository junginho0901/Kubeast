// What the metric and log query tools say about why an answer is empty, in one line (`empty_why`), with AI_EMPTY_RESULT_WHY
// (chart ai.emptyResultWhy): from what the call asked, and for metrics_query one more read of the store, whether the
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
	"strconv"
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
	for _, m := range metricWithMatchers.FindAllStringSubmatch(promql, -1) {
		switch m[1] {
		case "or", "and", "unless", "by", "without", "on", "ignoring", "bool", "offset":
			continue // an operator or a modifier before a selector with no name
		}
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

// promEmptyWhy is the line for a metrics_query that matched no series: whether the store holds series of the metric the
// query names (one more read), with the window the query read.
func promEmptyWhy(ctx context.Context, headers http.Header, promql string, isRange bool, start, end time.Time) string {
	// the further reads end together, however many there are
	ctx, cancel := context.WithTimeout(ctx, whyEmptyTimeout)
	defer cancel()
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
	own := scopedNamespaces(ctx) // such a grant's reads are narrowed to its namespaces, so n counts those alone
	more := ""
	if emptyResultWhyRead() {
		window := url.Values{}
		if isRange {
			window.Set("start", strconv.FormatInt(start.Unix(), 10))
			window.Set("end", strconv.FormatInt(end.Unix(), 10))
		}
		more = promMoreWhy(ctx, headers, promql, isRange, metric, n, window)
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
		if len(own) > 0 {
			return "No series named " + metric + " in the last 5 minutes (the default lookback) in the namespaces your access here is limited to (" + notedNames(own) + "). The query reads those namespaces only, so series outside them or with no namespace label are not seen, and this does not say whether the metric is scraped." + more
		}
		return "The store holds no series named " + metric + " in its last 5 minutes (the default lookback): it is not scraped now, or its name differs (metrics_names finds names); " + later + more
	case n > 0:
		reasons := "a label name or value differs (metrics_labels lists them), none had a sample in " + span
		if filtersSeries(promql) {
			reasons += ", or the query's comparison, and/unless or join filtered every series out"
		}
		holds := "The store holds"
		if len(own) > 0 {
			reasons += ", or what matches is outside them"
			holds = "In the namespaces your access here is limited to (" + notedNames(own) + ") the query reads"
		}
		return fmt.Sprintf("%s %d series named %s now. None matched: %s. %s", holds, n, metric, reasons, filtersWhy(promql)) + more
	}
	return "No series matched; whether " + metric + " exists in the store could not be read. It read " + span + ". " + filtersWhy(promql) + more
}

// filtersOut finds a comparison against a number or another vector, or a set or join operator, in a PromQL text: what can leave an empty answer
// that is the answer.
var filtersOut = regexp.MustCompile(`\)\s*(==|!=|>=|<=|>|<)\s*[-0-9.(]|\}\s*(==|!=|>=|<=|>|<)\s*[-0-9.(]|\s(and|unless)\s|\bon\s*\(|\bignoring\s*\(|\s(==|>=|<=|!=|>|<)\s+[-0-9.]|\}\s*(==|!=|>=|<=|>|<)\s*[a-zA-Z_:]|\)\s*(?:(?:by|without)\s*\([^)]*\)\s*)?(==|!=|>=|<=|>|<)\s*[a-zA-Z_:]`)

// promStringLiteral is a quoted PromQL string: "…", '…' or `…`, with backslash escapes in the first two.
var promStringLiteral = regexp.MustCompile("\"(?:[^\"\\\\]|\\\\.)*\"|'(?:[^'\\\\]|\\\\.)*'|`[^`]*`")

var promBoolWord = regexp.MustCompile(`\bbool\b`)

// stripPromStrings empties the quoted strings of a PromQL text, so a word or operator inside a matcher value is not read as one,
// and takes the bool modifier out, which a comparison against a vector would otherwise show as a name.
func stripPromStrings(promql string) string {
	return promBoolWord.ReplaceAllString(promStringLiteral.ReplaceAllString(promql, `""`), "#")
}

// promTimeModifier is offset or @ with its value, which stands between a selector and an operator after it.
var promTimeModifier = regexp.MustCompile(`\s*(?:\boffset\s+-?(?:\d+(?:ms|[smhdwy]))+|@\s*(?:start\(\)|end\(\)|[-+]?\d+(?:\.\d+)?))`)

// filtersSeries says a PromQL text holds what filtersOut finds, as written or without its offset and @ modifiers.
func filtersSeries(promql string) bool {
	text := stripPromStrings(promql)
	return filtersOut.MatchString(text) || filtersOut.MatchString(promTimeModifier.ReplaceAllString(text, ""))
}

// filtersWhy says that a query with a filter can be empty because nothing passed it, which is then the answer.
func filtersWhy(promql string) string {
	if filtersSeries(promql) {
		return "The query filters (a comparison or and/unless/on): when it asks which series pass, an empty answer is the answer."
	}
	return ""
}

// lokiEmptyWhy is the line for a logs_query that matched nothing, from the query, the window it read and its step.
// It says the selector matches no stream only for a query that is the selector alone, or the selector of a rate or a
// count (inside sum, topk and the like), a function that is empty only where the selector is, with a range as long as
// the step. Anything before the selector (a function such as absent_over_time, a word) or after it (a line filter, a
// word filter, a pipeline, a comparison) can be what left nothing.
func lokiEmptyWhy(logql string, start, end time.Time, step time.Duration) string {
	window := "the window " + start.UTC().Format(time.RFC3339) + " to " + end.UTC().Format(time.RFC3339)
	open, closeAt := lokiSelectorSpan(logql)
	if closeAt < 0 {
		return "Nothing matched in " + window + ": the query holds no stream selector this could read, so whether the selector or what follows it left nothing is not known."
	}
	rest := strings.TrimSpace(logql[closeAt+1:])
	switch {
	case strings.ContainsAny(rest, "|!"):
		return "Nothing matched in " + window + ": the selector may match streams and the line filter after it removes every line, or the selector matches no stream; the selector alone tells which."
	case !selectorAlone(rest) || !emptyOnlyWithSelector(logql[:open]) || !rangeCoversStep(rest, step):
		return "Nothing matched in " + window + ": the selector may match no stream, or what surrounds it (a function, a word, a filter, a pipeline, a comparison or a range shorter than the step) left nothing; the selector alone tells which."
	}
	return "Nothing matched in " + window + ": the selector matches no stream with a line in that window (a label name or value differs, or nothing was logged then; logs_labels lists them)."
}

// lokiBefore is what may stand before a selector for an empty answer to say no more than the selector's: nothing, or
// the rate and count functions and the aggregations around them, each of which is empty only where the selector is.
var lokiBefore = regexp.MustCompile(`^(?:_stream\s*:\s*)?(?:(?:(?:sum|avg|min|max|count)\s*(?:by\s*\([^)]*\))?\s*\(|(?:topk|bottomk)\s*\(\s*\d+\s*,)\s*)*(?:(?:rate|count_over_time|bytes_rate|bytes_over_time)\s*\(\s*)?$`)

func emptyOnlyWithSelector(before string) bool {
	return lokiBefore.MatchString(strings.TrimSpace(before))
}

var rangeUnit = regexp.MustCompile(`(\d+(?:\.\d+)?)(ms|s|m|h|d|w|y)`)

// rangeCoversStep is false for a query whose range ([5m] after the selector) is shorter than the step: the steps then
// leave stretches of the window unread, so an empty answer does not say no line was logged in it. No range, or an
// unknown step, is nothing to check.
func rangeCoversStep(rest string, step time.Duration) bool {
	rest = strings.TrimSpace(strings.TrimLeft(rest, ") "))
	if !strings.HasPrefix(rest, "[") || step <= 0 {
		return true
	}
	end := strings.Index(rest, "]")
	if end < 0 {
		return false
	}
	var length time.Duration
	units := map[string]time.Duration{"ms": time.Millisecond, "s": time.Second, "m": time.Minute, "h": time.Hour, "d": 24 * time.Hour, "w": 7 * 24 * time.Hour, "y": 365 * 24 * time.Hour}
	for _, m := range rangeUnit.FindAllStringSubmatch(rest[1:end], -1) {
		n, _ := strconv.ParseFloat(m[1], 64)
		length += time.Duration(n * float64(units[m[2]]))
	}
	return length >= step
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
