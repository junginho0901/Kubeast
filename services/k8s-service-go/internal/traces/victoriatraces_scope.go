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

// resourceOfSpans reads a Jaeger v1 trace answer into span id -> the resource
// attributes of the span's process (and the span's own tags under the same names, which must agree).
func resourceOfSpans(body []byte) (map[string]map[string]string, error) {
	var tr jaegerV1Trace
	if err := json.Unmarshal(body, &tr); err != nil {
		return nil, fmt.Errorf("trace store: unreadable answer: %w", err)
	}
	out := map[string]map[string]string{}
	for _, d := range tr.Data {
		for _, s := range d.Spans {
			attrs := map[string]string{}
			for _, tag := range d.Processes[s.ProcessID].Tags {
				attrs[strings.TrimPrefix(tag.Key, "resource_attr:")] = tag.text()
			}
			for _, tag := range s.Tags {
				k := strings.TrimPrefix(tag.Key, "resource_attr:")
				if prev, ok := attrs[k]; ok && prev != tag.text() {
					attrs[k] = "\x00conflict"
				}
			}
			out[padHex(s.SpanID, 16)] = attrs
		}
	}
	return out, nil
}

// inScopeStrict is inScope with no attribute excused: a span whose resource does not name the scope's cluster (and namespace) is not the scope's.
func inScopeStrict(attrs, scope map[string]string) bool {
	for k, want := range scope {
		if got, ok := attrs[k]; !ok || got != want {
			return false
		}
	}
	return true
}

// keepScopedSpans leaves in a VictoriaTraces search answer only the spans whose
// resource, read from the Jaeger v1 API per trace, is the scope's; it counts the
// others in Hidden. The search answer's spans carry no resource attributes, so a
// span the Jaeger answer does not show, or shows without the scope's attributes, is left out.
func (t *tempo) keepScopedSpans(ctx context.Context, res SearchResult, scope map[string]string) (SearchResult, error) {
	jt := *t
	jt.jaegerV1 = true
	kept := make([]FoundTrace, 0, len(res.Traces))
	for _, tr := range res.Traces {
		resources := map[string]map[string]string{}
		if len(tr.Spans) > 0 {
			body, err := jt.getUpTo(ctx, "/api/traces/"+url.PathEscape(tr.TraceID), nil, jaegerMaxBody)
			switch {
			case err == nil:
				if resources, err = resourceOfSpans(body); err != nil {
					return res, err
				}
			case errors.Is(err, ErrNotServed):
			default:
				return res, err
			}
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
	res.Traces = kept
	return res, nil
}
