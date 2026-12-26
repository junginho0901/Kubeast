// Two reads on top of the trace store with AI_TRACE_INSIGHTS (chart ai.traceInsights, off by default): traces_compare with
// slow_trace_id and base_trace_id says where one trace differs from another, and traces_search with group "exceptions" counts
// the failed spans of up to 10 of the matching traces by what they say failed. Both read through the same k8s-service trace routes
// as the person (the spans of their cluster and namespace), mask what a span says and keep to a few thousand characters.
// Off, the two arguments are ignored and every answer is as it was.

package main

import (
	"context"
	"fmt"
	"math"
	"net/http"
	"net/url"
	"sort"
	"strconv"
	"strings"
	"time"

	"github.com/junginho0901/kubeast/services/pkg/config"
)

// traceInsights is AI_TRACE_INSIGHTS by the one switch rule (config.SwitchOn), read at each answer.
func traceInsights() bool { return config.EnvSwitch("AI_TRACE_INSIGHTS") }

const (
	insightTracesRead = 10  // traces opened for the error groups
	insightGroupsCap  = 20  // groups and span rows an answer holds
	insightWordsChars = 110 // a name or a message in a row
)

// traceSpansRead is what was read of one trace: its spans, and what says they may not be all of it.
type traceSpansRead struct {
	spans         []*traceSpan
	total, hidden int
	truncated     bool // cut at k8s-service's cap on spans
	partial       bool // the store gave part of the trace
}

// missing says how the spans read fall short of the trace, "" when they are all of the ones shown here. Spans of another
// cluster or namespace are not counted: a comparison within one namespace keeps its answer, and hidden and the note say
// that such spans are not shown.
func (r traceSpansRead) missing() string {
	var why []string
	if r.truncated {
		why = append(why, fmt.Sprintf("cut: %d of %d spans read (errors first, then by start time)", len(r.spans), r.total-r.hidden))
	}
	if r.partial {
		why = append(why, "the trace store gave only part of it")
	}
	return strings.Join(why, "; ")
}

// traceRead is one trace's spans as k8s-service answers them, or the result the model gets in place of them.
func traceRead(ctx context.Context, headers http.Header, namespace, traceID string) (read traceSpansRead, out string, done bool, err error) {
	var reply struct {
		Spans     []interface{} `json:"spans"`
		Total     int           `json:"total"`
		Hidden    int           `json:"hidden"`
		Truncated bool          `json:"truncated"`
		Partial   bool          `json:"partial"`
	}
	if out, done, err := tracesGet(ctx, headers, namespace, "/traces/trace/"+url.PathEscape(traceID), url.Values{}, &reply); done {
		return read, out, true, err
	}
	spans, _ := traceSpansOf(reply.Spans)
	return traceSpansRead{spans: spans, total: reply.Total, hidden: reply.Hidden, truncated: reply.Truncated, partial: reply.Partial}, "", false, nil
}

// insightWords is a span's text on one line, credentials and personal data masked as the span table masks them.
func insightWords(ctx context.Context, s string) string {
	var l tableLine
	out := l.words(s, insightWordsChars)
	countReadStats(ctx, l.masked)
	return out
}

type spanTotals struct {
	service, name string
	count         int
	ms            float64
}

func totalsOf(spans []*traceSpan) map[string]*spanTotals {
	out := map[string]*spanTotals{}
	for _, s := range spans {
		key := s.service + "\x00" + s.name
		t := out[key]
		if t == nil {
			t = &spanTotals{service: s.service, name: s.name}
			out[key] = t
		}
		t.count++
		t.ms += s.ms
	}
	return out
}

func round1(v float64) float64 { return math.Round(v*10) / 10 }

// handleTracesDiff compares two traces by (service, span name): the time each takes in each, the difference, and what only
// one of them has. A span name not read from a trace that was read only in part has no figures for that side and is not
// listed as only in the other.
func handleTracesDiff(ctx context.Context, args map[string]interface{}, headers http.Header) (string, error) {
	slowID := strings.TrimSpace(argString(args, "slow_trace_id", ""))
	baseID := strings.TrimSpace(argString(args, "base_trace_id", ""))
	if slowID == "" || baseID == "" {
		return "", wrapBadRequest("slow_trace_id and base_trace_id are both required to compare two traces")
	}
	namespace := argString(args, "namespace", "")
	slow, out, done, err := traceRead(ctx, headers, namespace, slowID)
	if done {
		return out, err
	}
	base, out, done, err := traceRead(ctx, headers, namespace, baseID)
	if done {
		return out, err
	}
	a, b := totalsOf(slow.spans), totalsOf(base.spans)
	slowMissing, baseMissing := slow.missing(), base.missing()
	type row struct {
		Service    string  `json:"service"`
		Span       string  `json:"span"`
		SlowMs     float64 `json:"slow_ms"`
		BaseMs     float64 `json:"base_ms"`
		DiffMs     float64 `json:"diff_ms"`
		SlowSpans  int     `json:"slow_spans"`
		BaseSpans  int     `json:"base_spans"`
		sortWeight float64
	}
	var rows []row
	seen := map[string]bool{}
	for key, x := range a {
		y := b[key]
		r := row{Service: x.service, Span: insightWords(ctx, x.name), SlowMs: round1(x.ms), SlowSpans: x.count}
		if y != nil {
			r.BaseMs, r.BaseSpans = round1(y.ms), y.count
		}
		r.DiffMs = round1(x.ms - r.BaseMs)
		r.sortWeight = math.Abs(r.DiffMs)
		rows = append(rows, r)
		seen[key] = true
	}
	for key, y := range b {
		if seen[key] {
			continue
		}
		rows = append(rows, row{Service: y.service, Span: insightWords(ctx, y.name), BaseMs: round1(y.ms), BaseSpans: y.count,
			DiffMs: round1(-y.ms), sortWeight: y.ms})
	}
	sort.SliceStable(rows, func(i, j int) bool {
		if rows[i].sortWeight != rows[j].sortWeight {
			return rows[i].sortWeight > rows[j].sortWeight
		}
		return rows[i].Service+rows[i].Span < rows[j].Service+rows[j].Span
	})
	var onlySlow, onlyBase []string
	for _, r := range rows {
		switch {
		case r.BaseSpans == 0 && baseMissing == "":
			onlySlow = append(onlySlow, r.Service+" "+r.Span)
		case r.SlowSpans == 0 && slowMissing == "":
			onlyBase = append(onlyBase, r.Service+" "+r.Span)
		}
	}
	total := len(rows)
	if len(rows) > insightGroupsCap {
		rows = rows[:insightGroupsCap]
	}
	for _, l := range []*[]string{&onlySlow, &onlyBase} {
		if len(*l) > insightGroupsCap {
			*l = (*l)[:insightGroupsCap]
		}
	}
	// a side that was not read whole says nothing of a name it lacks: the row then has no figures for that side
	shown := make([]interface{}, len(rows))
	for i, r := range rows {
		shown[i] = r
		switch {
		case r.BaseSpans == 0 && baseMissing != "":
			shown[i] = map[string]interface{}{"service": r.Service, "span": r.Span, "slow_ms": r.SlowMs, "slow_spans": r.SlowSpans}
		case r.SlowSpans == 0 && slowMissing != "":
			shown[i] = map[string]interface{}{"service": r.Service, "span": r.Span, "base_ms": r.BaseMs, "base_spans": r.BaseSpans}
		}
	}
	result := map[string]interface{}{
		"slow_trace_id": slowID, "base_trace_id": baseID, "namespace": namespaceOrAll(namespace),
		"slow_spans": len(slow.spans), "base_spans": len(base.spans), "by_difference": shown, "rows": total,
		"note": "Per service and span name: the summed ms of its spans in each trace, largest difference first. A span name in only one trace is listed under only_in_slow or only_in_base. A span of another cluster or namespace is not shown, so a difference can sit there.",
	}
	if len(onlySlow) > 0 {
		result["only_in_slow"] = onlySlow
	}
	if len(onlyBase) > 0 {
		result["only_in_base"] = onlyBase
	}
	if slow.hidden+base.hidden > 0 {
		result["hidden"] = map[string]int{"slow": slow.hidden, "base": base.hidden}
	}
	missing := map[string]string{}
	if slowMissing != "" {
		missing["slow"] = slowMissing
	}
	if baseMissing != "" {
		missing["base"] = baseMissing
	}
	if len(missing) > 0 {
		result["incomplete"] = missing
		result["incomplete_note"] = "A trace under incomplete was not read whole: its sums and counts are of the spans read, and a span name not among them may still be in it. " +
			"A row without one side's figures was not among that side's spans read; do not say the call is absent there."
	}
	if total > len(rows) {
		result["truncated"] = true
	}
	return marshalJSON(result)
}

// handleTraceExceptions searches as traces_search does, opens up to insightTracesRead of the traces it found and counts their failed spans by
// service, span name and what the span says failed.
func handleTraceExceptions(ctx context.Context, args map[string]interface{}, headers http.Header) (string, error) {
	traceql := strings.TrimSpace(argString(args, "traceql", ""))
	if traceql == "" {
		return "", wrapBadRequest("traceql parameter is required, e.g. { resource.service.name = \"cart\" && status = error }")
	}
	namespace := argString(args, "namespace", "")
	q := url.Values{"q": {traceql}, "limit": {strconv.Itoa(tracesCap)}}
	if _, _, err := tracesWindow(args, q); err != nil {
		return "", wrapBadRequest(err.Error())
	}
	var found struct {
		Traces []struct {
			TraceID string `json:"traceId"`
		} `json:"traces"`
		EffectiveQuery string `json:"effectiveQuery"`
	}
	if out, done, err := tracesGet(ctx, headers, namespace, "/traces/search", q, &found); done {
		return out, err
	}
	type group struct {
		service, span, why string
		spans              int
		traces             map[string]bool
		sample             string
		first, last        time.Time
	}
	groups := map[string]*group{}
	read, unread, inPart := 0, 0, 0 // inPart: traces of which spans may be missing here (errors come first, so a cut alone hides none)
	for _, t := range found.Traces {
		if read == insightTracesRead {
			break
		}
		one, _, done, _ := traceRead(ctx, headers, namespace, t.TraceID)
		if done { // one trace that cannot be read leaves only itself out of the count
			unread++
			continue
		}
		read++
		if one.partial || one.hidden > 0 {
			inPart++
		}
		for _, s := range one.spans {
			if !s.failed {
				continue
			}
			why := s.code
			if why == "" {
				why = s.message
			}
			key := s.service + "\x00" + s.name + "\x00" + why
			g := groups[key]
			if g == nil {
				g = &group{service: s.service, span: s.name, why: why, traces: map[string]bool{}, sample: t.TraceID}
				groups[key] = g
			}
			if s.start.Unix() > 0 { // k8s-service gives a span with no start time as the epoch
				if g.first.IsZero() || s.start.Before(g.first) {
					g.first = s.start
				}
				if s.start.After(g.last) { // the sample is the trace of the group's latest failed span
					g.last, g.sample = s.start, t.TraceID
				}
			}
			g.spans++
			g.traces[t.TraceID] = true
		}
	}
	list := make([]*group, 0, len(groups))
	failed := 0
	for _, g := range groups {
		list = append(list, g)
		failed += g.spans
	}
	sort.SliceStable(list, func(i, j int) bool {
		if list[i].spans != list[j].spans {
			return list[i].spans > list[j].spans
		}
		return list[i].service+list[i].span+list[i].why < list[j].service+list[j].span+list[j].why
	})
	total := len(list)
	if len(list) > insightGroupsCap {
		list = list[:insightGroupsCap]
	}
	rows := make([]map[string]interface{}, 0, len(list))
	for _, g := range list {
		row := map[string]interface{}{
			"service": g.service, "span": insightWords(ctx, g.span), "failure": insightWords(ctx, g.why),
			"spans": g.spans, "traces": len(g.traces), "sample_trace_id": g.sample,
		}
		if !g.first.IsZero() {
			row["earliest_span"], row["latest_span"] = g.first.UTC().Format(time.RFC3339), g.last.UTC().Format(time.RFC3339)
		}
		rows = append(rows, row)
	}
	result := map[string]interface{}{
		"traceql": traceql, "effective_query": found.EffectiveQuery, "namespace": namespaceOrAll(namespace),
		"traces_found": len(found.Traces), "traces_read": read, "failed_spans": failed, "groups": total, "by_count": rows,
		"note": fmt.Sprintf("The failed spans of %d of the traces the filter found, which may not be the newest (at most %d are opened), grouped by service, span name and what the span says failed: error.type or exception.type, the status code, else the status message. earliest_span and latest_span are the starts of the group's first and last failed span among the spans read (at most 300 a trace), not when the failure began or ended; the sample is the trace of latest_span. Open a sample with traces_get.", read, insightTracesRead),
	}
	if unread > 0 {
		result["traces_unread"] = unread
		result["unread_note"] = fmt.Sprintf("%d of the traces found could not be read and are not counted.", unread)
	}
	if len(found.Traces) == 0 {
		result["hint"] = "No trace matched. Check attribute names and values with traces_tags, loosen the filter, or widen the window."
	} else if read > 0 && failed == 0 && inPart > 0 {
		result["hint"] = fmt.Sprintf("No failed span among the spans read, and %d of the %d traces were read only in part (given in part by the store, or with spans of another cluster or namespace), so this does not say they hold none.", inPart, read)
	} else if read > 0 && failed == 0 {
		result["hint"] = "None of the traces read holds a failed span: filter with status = error."
	}
	if total > len(rows) {
		result["truncated"] = true
	}
	return marshalJSON(result)
}
