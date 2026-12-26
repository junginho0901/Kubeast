// TraceQL on the cluster's trace store (Tempo): search, a trace by ID,
// attribute names and values, TraceQL metrics and a fast/slow comparison —
// through k8s-service with the log search door (the caller's pods/log, the
// cluster and namespace attributes added to every spanset filter).

package main

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"time"
)

const (
	tracesCap                    = 20
	traceSpansCap                = 100
	matchedSpansCap              = 5
	tracesAlternative            = "No trace store is configured for this cluster. Use logsearch / loki_query for the logs and k8s_get_events; say traces are not available here."
	tracesUnsupportedAlternative = "A trace store is configured but does not serve this read. To find the traces of one service, call traces_search with traceql like { resource.service.name = \"<service>\" } (use the service name you already know); otherwise use logsearch / loki_query and k8s_get_events, and say this read is not available from this trace store."
	traceScopeNote               = "Spans of this trace outside your scope (another cluster or namespace) are not shown"
	traceQLRefusedHint           = "TraceQL may not read the parent span (parent.), the root span (rootName, rootServiceName, trace:rootService) or the whole trace's duration (traceDuration, trace:duration): they can sit outside your scope. Filter on the spans themselves."
)

// traceSourceKey holds which of the cluster's trace stores a call reads (its `source` argument), for every read of it.
type traceSourceKey struct{}

func withTraceSource(ctx context.Context, args map[string]interface{}) context.Context {
	return context.WithValue(ctx, traceSourceKey{}, argString(args, "source", ""))
}

// traceReadKey holds where tracesGet puts the name of the store it read, which k8s-service says with two or more.
type traceReadKey struct{}

// namingTraceStore is a trace tool whose answer names the store it was read from, where there is a choice.
func namingTraceStore(h ToolHandler) ToolHandler {
	return func(ctx context.Context, args map[string]interface{}, headers http.Header) (string, error) {
		read := new(string)
		out, err := h(context.WithValue(ctx, traceReadKey{}, read), args, headers)
		if err == nil && *read != "" {
			out = noted(out, "trace_store", *read)
		}
		return out, err
	}
}

// tracesGet calls a k8s-service trace path (namespaced when namespace is set)
// and decodes the reply, or returns the result the model gets when the trace
// store is missing or refuses.
func tracesGet(ctx context.Context, headers http.Header, namespace, path string, q url.Values, into interface{}) (string, bool, error) {
	if namespace != "" {
		path = "/namespaces/" + url.PathEscape(namespace) + path
	}
	if source, _ := ctx.Value(traceSourceKey{}).(string); source != "" {
		if q == nil {
			q = url.Values{}
		}
		q.Set("source", source)
	}
	status, header, body, err := k8sServiceGetWithHeader(ctx, headers, path, q)
	if err != nil {
		return "", true, err
	}
	if read, ok := ctx.Value(traceReadKey{}).(*string); ok {
		*read = header.Get("X-Kubeast-Trace-Source")
	}
	if status != http.StatusOK {
		if d := detailOf(body); status == http.StatusBadRequest && (strings.Contains(d, "outside your scope") || strings.Contains(d, "parent.")) {
			return "", true, wrapBadRequest(d + ". " + traceQLRefusedHint)
		}
		alt := tracesAlternative
		if status == http.StatusNotFound && traceStoreServesNotThis(detailOf(body)) {
			alt = tracesUnsupportedAlternative
		}
		out, ok, ferr := featureFailure("traceStore", alt, status, body)
		if ok {
			return out, true, nil
		}
		return "", true, ferr
	}
	if err := json.Unmarshal(redactGenAIBody(body), into); err != nil {
		return "", true, fmt.Errorf("trace store: unreadable reply: %w", err)
	}
	return "", false, nil
}

// tracesWindow sets start and end from since / since_time / until_time
// (default 1h back, at most 7 days — the store's own limit, 24h by default,
// refuses more).
func tracesWindow(args map[string]interface{}, q url.Values) (time.Time, time.Time, error) {
	return lokiWindow(args, q)
}

func trimMatched(traces []map[string]interface{}) {
	for _, t := range traces {
		if spans, ok := t["spans"].([]interface{}); ok && len(spans) > matchedSpansCap {
			t["spans"] = spans[:matchedSpansCap]
		}
	}
}

// handleTracesSearch runs a TraceQL search: matching traces, up to the limit and not
// always the newest (the stores promise no order), with the spans that matched.
func handleTracesSearch(ctx context.Context, args map[string]interface{}, headers http.Header) (string, error) {
	ctx = withTraceSource(ctx, args)
	if traceInsights() && argString(args, "group", "") == "exceptions" {
		return handleTraceExceptions(ctx, args, headers)
	}
	traceql := strings.TrimSpace(argString(args, "traceql", ""))
	if traceql == "" {
		return "", wrapBadRequest("traceql parameter is required, e.g. { resource.service.name = \"cart\" && status = error }")
	}
	namespace := argString(args, "namespace", "")
	limit := argInt(args, "limit", tracesCap)
	if limit <= 0 || limit > tracesCap {
		limit = tracesCap
	}
	q := url.Values{"q": {traceql}, "limit": {strconv.Itoa(limit)}}
	start, end, err := tracesWindow(args, q)
	if err != nil {
		return "", wrapBadRequest(err.Error())
	}
	var reply struct {
		Traces         []map[string]interface{} `json:"traces"`
		EffectiveQuery string                   `json:"effectiveQuery"`
		Hidden         int                      `json:"hidden"`
	}
	if out, done, err := tracesGet(ctx, headers, namespace, "/traces/search", q, &reply); done {
		return out, err
	}
	trimMatched(reply.Traces)
	result := map[string]interface{}{
		"traceql": traceql, "effective_query": reply.EffectiveQuery, "namespace": namespaceOrAll(namespace),
		"start": start.UTC().Format(time.RFC3339), "end": end.UTC().Format(time.RFC3339),
		"returned": len(reply.Traces), "traces": reply.Traces,
	}
	if reply.Hidden > 0 {
		result["hidden_spans"] = reply.Hidden
		result["note"] = fmt.Sprintf("%d matched spans are left out: outside the searched scope, or not shown to be in it.", reply.Hidden)
	}
	switch {
	case len(reply.Traces) == 0 && reply.Hidden > 0:
		result["hint"] = "Spans matched and none is shown to be in the searched scope (note). Do not say no trace matched."
	case len(reply.Traces) == 0:
		result["hint"] = "No trace matched. Check attribute names and values with traces_tags, loosen the filter, or widen the window."
		if why := tracesEmptyWhy(ctx, headers, namespace, traceql, q); why != "" {
			result["empty_why"] = "No trace matched in the window." + why
		}
	case len(reply.Traces) == limit:
		result["hint"] = fmt.Sprintf("%d matches, not always the newest: the trace store does not promise an order, so there may be more, and newer ones. Narrow the filter or the window, or count them with traces_metrics.", limit)
	}
	addDetails(result, "", windowDefault(args, time.Hour, "since", "since_time", "until_time"), "")
	return marshalJSON(result)
}

// handleTracesGet reads one trace: the spans in the caller's cluster and
// namespace, errors first, or with AI_TRACE_SPAN_TABLE their table
// (trace_table.go).
func handleTracesGet(ctx context.Context, args map[string]interface{}, headers http.Header) (string, error) {
	ctx = withTraceSource(ctx, args)
	traceID := strings.TrimSpace(argString(args, "trace_id", ""))
	if traceID == "" {
		return "", wrapBadRequest("trace_id parameter is required (up to 32 hex digits)")
	}
	namespace := argString(args, "namespace", "")
	q := url.Values{}
	if argString(args, "since_time", "") != "" || argString(args, "until_time", "") != "" {
		if _, _, err := tracesWindow(args, q); err != nil {
			return "", wrapBadRequest(err.Error())
		}
	}
	var reply struct {
		Spans     []interface{} `json:"spans"`
		Total     int           `json:"total"`
		Hidden    int           `json:"hidden"`
		Errors    int           `json:"errors"`
		Truncated bool          `json:"truncated"`
		Partial   bool          `json:"partial"`
	}
	if out, done, err := tracesGet(ctx, headers, namespace, "/traces/trace/"+url.PathEscape(traceID), q, &reply); done {
		return out, err
	}
	edges := map[string]interface{}{}
	edgeChars := 0
	if edgeGap() {
		edgeChars = addTraceEdges(ctx, edges, reply.Spans)
	}
	if reply.Partial {
		edges["partial"] = "The trace store gave part of this trace: a span that is not here may exist."
	}
	if traceSpanTable() {
		if spans, ok := traceSpansOf(reply.Spans); ok {
			return traceTable(ctx, traceID, namespace, spans, reply.Total, reply.Hidden, reply.Errors, reply.Truncated, edges, edgeChars)
		}
	}
	spans := reply.Spans
	truncated := reply.Truncated
	if len(spans) > traceSpansCap {
		spans, truncated = spans[:traceSpansCap], true
	}
	// host, node and container are the dashboards' colour bases; the model's answer stays what it was without them
	for _, s := range spans {
		if m, ok := s.(map[string]interface{}); ok {
			delete(m, "host")
			delete(m, "node")
			delete(m, "container")
		}
	}
	result := map[string]interface{}{
		"trace_id": traceID, "namespace": namespaceOrAll(namespace), "spans": spans,
		"shown": len(spans), "errors": reply.Errors,
	}
	for k, v := range edges {
		result[k] = v
	}
	if reply.Hidden > 0 {
		result["hidden"] = reply.Hidden
		result["note"] = fmt.Sprintf("%s (%d of %d).", traceScopeNote, reply.Hidden, reply.Total)
	}
	if truncated {
		result["truncated"] = true
		result["hint"] = "Errors come first, then by start time; the rest of the spans is cut."
		addDetails(result, cutOf(len(spans), reply.Total-reply.Hidden, "spans in your scope"), "", "")
	}
	return marshalJSON(result)
}

// handleTracesTags lists attribute names by scope, or one attribute's values.
func handleTracesTags(ctx context.Context, args map[string]interface{}, headers http.Header) (string, error) {
	ctx = withTraceSource(ctx, args)
	namespace := argString(args, "namespace", "")
	q := url.Values{}
	scope := strings.TrimSpace(argString(args, "scope", ""))
	tag := strings.TrimSpace(argString(args, "tag", ""))
	if scope != "" {
		q.Set("scope", scope)
	}
	if tag != "" {
		q.Set("tag", tag)
	}
	if _, _, err := tracesWindow(args, q); err != nil {
		return "", wrapBadRequest(err.Error())
	}
	var reply map[string]interface{}
	if out, done, err := tracesGet(ctx, headers, namespace, "/traces/tags", q, &reply); done {
		return out, err
	}
	reply["namespace"] = namespaceOrAll(namespace)
	if tag == "" {
		reply["note"] = "Use a name with its scope in TraceQL: resource.service.name, span.http.route; intrinsics (name, status, duration, kind) need no scope."
	}
	if values, ok := reply["values"].([]interface{}); ok && len(values) == 0 {
		reply["hint"] = "No value in the window: widen since, or check the name with traces_tags without tag."
	}
	addDetails(reply, "", windowDefault(args, time.Hour, "since"), "")
	return marshalJSON(reply)
}

// handleTracesMetrics runs a TraceQL metrics query (rate(), count_over_time(),
// quantile_over_time(duration, .95) … by (…)) as series, in prometheus_query's
// range shape.
func handleTracesMetrics(ctx context.Context, args map[string]interface{}, headers http.Header) (string, error) {
	ctx = withTraceSource(ctx, args)
	traceql := strings.TrimSpace(argString(args, "traceql", ""))
	if traceql == "" {
		return "", wrapBadRequest("traceql parameter is required, e.g. { status = error } | rate() by (resource.service.name)")
	}
	namespace := argString(args, "namespace", "")
	q := url.Values{"q": {traceql}}
	start, end, err := tracesWindow(args, q)
	if err != nil {
		return "", wrapBadRequest(err.Error())
	}
	step := argInt(args, "step", 0)
	if step <= 0 {
		step = int(end.Sub(start).Seconds()) / promPointsCap
	}
	step = max(step, promMinStepSecond)
	q.Set("step", strconv.Itoa(step))
	var reply struct {
		Series         []map[string]interface{} `json:"series"`
		Truncated      bool                     `json:"truncated"`
		SeriesTotal    int                      `json:"seriesTotal"`
		EffectiveQuery string                   `json:"effectiveQuery"`
	}
	if out, done, err := tracesGet(ctx, headers, namespace, "/traces/metrics", q, &reply); done {
		return out, err
	}
	truncated := reply.Truncated
	results := reply.Series
	if len(results) > promSeriesCap {
		results, truncated = results[:promSeriesCap], true
	}
	cut := seriesCut(len(reply.Series), len(results), reply.Truncated, reply.SeriesTotal, maxPoints(results))
	if resultDetails() {
		if before := countPointsBefore(results, start); before > 0 {
			cut = joinCut(cut, fmt.Sprintf("%d points timed before the window start; they may count its first step or the stretch before it", before))
		}
	}
	for _, r := range results {
		if pts, ok := r["points"].([]interface{}); ok && len(pts) > promPointsCap {
			r["points"], truncated = thin(pts, promPointsCap), true
		}
	}
	result := map[string]interface{}{
		"traceql": traceql, "effective_query": reply.EffectiveQuery, "namespace": namespaceOrAll(namespace),
		"kind": "metric", "range": true, "series": len(reply.Series), "results": results, "step_seconds": step,
		"start": start.UTC().Format(time.RFC3339), "end": end.UTC().Format(time.RFC3339),
	}
	if len(reply.Series) == 0 {
		result["hint"] = "No series: no span matched. Check names with traces_tags, or widen the window."
		if why := tracesEmptyWhy(ctx, headers, namespace, traceql, q); why != "" {
			result["empty_why"] = "No span matched in the window." + why
		}
	}
	if last := lastPointTime(results); last > 0 && end.Unix()-int64(last) >= 120 {
		result["note"] = fmt.Sprintf("Points end at %s: the trace store leaves the newest spans out of TraceQL metrics (its end cutoff, 30 s by default, rounded down to whole steps). For the last %d minutes use traces_search or a shorter window.",
			time.Unix(int64(last), 0).UTC().Format(time.RFC3339), (end.Unix()-int64(last)+59)/60)
	}
	if truncated {
		result["truncated"] = true
		result["hint"] = "The result is cut: do not answer from it. Group by fewer attributes or add filters, then query again."
	}
	addDetails(result, cut, windowDefault(args, time.Hour, "since", "since_time", "until_time"), "")
	return marshalJSON(result)
}

// countPointsBefore is the number of points timed before start, left in the series. The store's step grid can begin
// before the window's start. A store that times a point at the start of its step (Tempo up to 2.8; the 2.9 release notes
// say the buckets are now calculated from data in the past instead of the future, and do not say what a point's time is
// then) puts window data in such a point, so it is counted and kept, as the anomaly checks read the steps strictly
// inside a window and leave the others out.
func countPointsBefore(series []map[string]interface{}, start time.Time) int {
	from := float64(start.Unix())
	n := 0
	for _, s := range series {
		pts, _ := s["points"].([]interface{})
		for _, p := range pts {
			if m, ok := p.(map[string]interface{}); ok {
				if t, ok := m["t"].(float64); ok && t < from {
					n++
				}
			}
		}
	}
	return n
}

// joinCut adds one more part to a cut text.
func joinCut(cut, part string) string {
	if cut == "" {
		return part
	}
	return cut + "; " + part
}

// lastPointTime is the latest point time (unix seconds) over the series, 0 without points.
func lastPointTime(series []map[string]interface{}) float64 {
	var last float64
	for _, s := range series {
		pts, _ := s["points"].([]interface{})
		for _, p := range pts {
			if m, ok := p.(map[string]interface{}); ok {
				if t, ok := m["t"].(float64); ok && t > last {
					last = t
				}
			}
		}
	}
	return last
}

// handleTracesCompare sums up how long matching spans took over a sample of the
// matching traces, with the fastest, typical and slowest samples.
func handleTracesCompare(ctx context.Context, args map[string]interface{}, headers http.Header) (string, error) {
	ctx = withTraceSource(ctx, args)
	if traceInsights() && (argString(args, "slow_trace_id", "") != "" || argString(args, "base_trace_id", "") != "") {
		return handleTracesDiff(ctx, args, headers)
	}
	traceql := strings.TrimSpace(argString(args, "traceql", ""))
	if traceql == "" {
		return "", wrapBadRequest("traceql parameter is required, e.g. { resource.service.name = \"cart\" && kind = server }")
	}
	namespace := argString(args, "namespace", "")
	q := url.Values{"q": {traceql}}
	if limit := argInt(args, "limit", 0); limit > 0 {
		q.Set("limit", strconv.Itoa(limit))
	}
	if _, _, err := tracesWindow(args, q); err != nil {
		return "", wrapBadRequest(err.Error())
	}
	var reply map[string]interface{}
	if out, done, err := tracesGet(ctx, headers, namespace, "/traces/compare", q, &reply); done {
		return out, err
	}
	for _, group := range []string{"fastest", "typical", "slowest"} {
		if samples, ok := reply[group].([]interface{}); ok {
			for _, s := range samples {
				if m, ok := s.(map[string]interface{}); ok {
					if spans, ok := m["spans"].([]interface{}); ok && len(spans) > 2 {
						m["spans"] = spans[:2]
					}
				}
			}
		}
	}
	reply["namespace"] = namespaceOrAll(namespace)
	reply["traceql"] = traceql
	reply["note"] = "Durations are of the slowest matched span per trace (the whole trace may reach outside your scope). Open a sample with traces_get to see where the time went."
	if n, _ := reply["traces"].(float64); n == 0 {
		reply["hint"] = "No trace matched: loosen the filter or widen the window."
	}
	addDetails(reply, "", windowDefault(args, time.Hour, "since", "since_time", "until_time"), "")
	return marshalJSON(reply)
}

// traceStoreServesNotThis: a store that answered but does not serve the read; a store Service missing from the cluster says "not served" too, but is the missing-store case.
func traceStoreServesNotThis(detail string) bool {
	d := strings.ToLower(detail)
	return strings.Contains(d, "not served") && !strings.Contains(d, "is not in this cluster") && !strings.Contains(d, "no listed jaeger service answered")
}
