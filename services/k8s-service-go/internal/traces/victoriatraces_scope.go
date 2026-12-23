package traces

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/url"
	"strings"
)

// victoriaTracesJaegerPrefix is VictoriaTraces' Jaeger v1 API (`/api/traces/<id>`: data[].spans and processes[].tags).
const victoriaTracesJaegerPrefix = "/select/jaeger"

// jaegerV1Trace is the part of a Jaeger v1 trace answer that says which resource a span came from.
type jaegerV1Trace struct {
	Data []struct {
		Spans []struct {
			SpanID    string        `json:"spanID"`
			ProcessID string        `json:"processID"`
			Tags      []jaegerV1Tag `json:"tags"`
		} `json:"spans"`
		Processes map[string]struct {
			Tags []jaegerV1Tag `json:"tags"`
		} `json:"processes"`
	} `json:"data"`
}

type jaegerV1Tag struct {
	Key   string          `json:"key"`
	Value json.RawMessage `json:"value"`
}

func (g jaegerV1Tag) text() string {
	var s string
	if json.Unmarshal(g.Value, &s) == nil {
		return s
	}
	return strings.Trim(string(g.Value), `"`)
}

// conflictValue stands for an attribute that one span gave two values: it equals no scope value.
const conflictValue = "\x00conflict"

// resourceOfSpans reads a Jaeger v1 trace answer into span id -> the resource
// attributes of the span's process (and the span's own tags under the same names, which must agree).
// An attribute named twice with different values, or a span id listed twice that
// gives a scope key in one listing only or with another value, is a conflict: it equals no scope value.
func resourceOfSpans(body []byte, scope map[string][]string) (map[string]map[string]string, error) {
	var tr jaegerV1Trace
	if err := json.Unmarshal(body, &tr); err != nil {
		return nil, fmt.Errorf("trace store: unreadable answer: %w", err)
	}
	put := func(attrs map[string]string, key, value string) {
		k := strings.TrimPrefix(key, "resource_attr:")
		if prev, ok := attrs[k]; ok && prev != value {
			value = conflictValue
		}
		attrs[k] = value
	}
	out := map[string]map[string]string{}
	for _, d := range tr.Data {
		for _, s := range d.Spans {
			attrs := map[string]string{}
			for _, tag := range d.Processes[s.ProcessID].Tags {
				put(attrs, tag.Key, tag.text())
			}
			for _, tag := range s.Tags {
				if _, ok := attrs[strings.TrimPrefix(tag.Key, "resource_attr:")]; ok {
					put(attrs, tag.Key, tag.text())
				}
			}
			id := padHex(s.SpanID, 16)
			if prev, ok := out[id]; ok {
				for k := range scope {
					pv, pok := prev[k]
					av, aok := attrs[k]
					if pok != aok || pv != av {
						prev[k] = conflictValue
					}
				}
				continue
			}
			out[id] = attrs
		}
	}
	return out, nil
}

// inScopeStrict is inScope with no attribute excused: a span whose resource does not name the scope's cluster (and namespace) is not the scope's.
func inScopeStrict(attrs map[string]string, scope map[string][]string) bool {
	for k, want := range scope {
		if got, ok := attrs[k]; !ok || !oneOf(got, want) {
			return false
		}
	}
	return true
}

// keepScopedSpans leaves in a VictoriaTraces search answer only the spans whose
// resource, read from the Jaeger v1 API per trace, is the scope's; it counts the
// others in Hidden. The search answer's spans carry no resource attributes, so a
// span the Jaeger answer does not show, or shows without the scope's attributes, is left out.
//
// One request per trace, one after another (no goroutine), at most limit traces
// of the answer, each trace ID once, all within one deadline of the store's
// timeout: a trace whose answer is over jaegerMaxBody bytes (by URL or by Service),
// unreadable, a 404, or not reached before the deadline is counted in Hidden;
// when the deadline left no trace to return the search is ErrTimeout; any other
// failure fails the search and returns no spans.
func (t *tempo) keepScopedSpans(ctx context.Context, res SearchResult, scope map[string][]string, limit int) (SearchResult, error) {
	jt := *t
	jt.jaegerV1 = true
	vctx, cancel := context.WithTimeout(ctx, t.cfg.Timeout)
	defer cancel()
	if limit > 0 && len(res.Traces) > limit {
		res.Traces = res.Traces[:limit]
	}
	empty := SearchResult{Traces: []FoundTrace{}, EffectiveQuery: res.EffectiveQuery}
	known := map[string]map[string]map[string]string{}
	outOfTime := false
	kept := make([]FoundTrace, 0, len(res.Traces))
	for _, tr := range res.Traces {
		resources, seen := known[tr.TraceID]
		if !seen && len(tr.Spans) > 0 && !outOfTime {
			body, err := jt.getUpTo(vctx, "/api/traces/"+url.PathEscape(tr.TraceID), nil, jaegerMaxBody+1)
			switch {
			case err == nil && len(body) <= jaegerMaxBody:
				if r, perr := resourceOfSpans(body, scope); perr == nil {
					resources = r
				}
			case err == nil, errors.Is(err, ErrNotServed), errors.Is(err, errJaegerTooLarge):
			case ctx.Err() == nil && (errors.Is(err, ErrTimeout) || vctx.Err() != nil):
				outOfTime = true
			default:
				return empty, err
			}
			known[tr.TraceID] = resources
		}
		spans := make([]MatchedSpan, 0, len(tr.Spans))
		for _, s := range tr.Spans {
			if attrs, ok := resources[s.SpanID]; ok && inScopeStrict(attrs, scope) {
				spans = append(spans, s)
				continue
			}
			res.Hidden++
		}
		if len(spans) == 0 {
			continue
		}
		tr.Matched = max(tr.Matched-(len(tr.Spans)-len(spans)), len(spans))
		tr.Spans = spans
		kept = append(kept, tr)
	}
	if outOfTime && len(kept) == 0 {
		return empty, ErrTimeout
	}
	res.Traces = kept
	return res, nil
}
