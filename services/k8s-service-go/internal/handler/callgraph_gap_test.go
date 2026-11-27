package handler

import (
	"context"
	"encoding/json"
	"errors"
	"strings"
	"testing"
	"time"

	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/callgraph"
	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/config"
	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/k8s"
)

// gapCalls is fakeCalls that also answers the edge gaps' means for web-svc → api: the caller waits 705 ms for the
// callee's 4 ms, against 5 ms for 4 ms in the window before; or nothing (a Prometheus without those series), or err. It
// counts every read.
type gapCalls struct {
	*fakeCalls
	empty bool
	err   error
	reads int
}

func (g *gapCalls) PrometheusQuery(ctx context.Context, q string) ([]k8s.PrometheusQueryResult, error) {
	g.reads++
	if !strings.Contains(q, callgraph.ClientSecondsSum) && !strings.Contains(q, callgraph.ServerSecondsSum) {
		return g.fakeCalls.PrometheusQuery(ctx, q)
	}
	g.queries = append(g.queries, q)
	if g.err != nil || g.empty {
		return nil, g.err
	}
	seconds := map[[2]bool]float64{{true, false}: 0.705, {false, false}: 0.004, {true, true}: 0.005, {false, true}: 0.004}
	v := seconds[[2]bool{strings.Contains(q, callgraph.ClientSecondsSum), strings.Contains(q, "offset ")}]
	return []k8s.PrometheusQueryResult{{Metric: map[string]interface{}{"client": "web-svc", "server": "api",
		"client_k8s_namespace_name": "shop", "server_k8s_namespace_name": "shop"}, Value: v}}, nil
}

func (g *gapCalls) PrometheusLabels(ctx context.Context, label, selector string, since time.Duration, limit int) ([]string, error) {
	g.reads++
	return g.fakeCalls.PrometheusLabels(ctx, label, selector, since, limit)
}

func newGapCalls(namespaced bool) *gapCalls {
	return &gapCalls{fakeCalls: newClientCalls(namespaced, nil).fakeCalls}
}

func gapQueries(src *gapCalls) int {
	return src.count(callgraph.ClientSecondsSum) + src.count(callgraph.ServerSecondsSum)
}

// With ai.edgeGap off the answer and the queries are the ones before it, to the byte, whatever the value says.
func TestResourceGraphCallsWithoutEdgeGapAreAsBefore(t *testing.T) {
	for namespaced, before := range callsBefore {
		for _, value := range []string{"", "false", "0", "enabled"} {
			t.Setenv("CALL_GRAPH_ENABLED", "true")
			t.Setenv("AI_EDGE_GAP", value)
			src := newGapCalls(namespaced)
			if _, raw := readCalls(t, config.Load(), src, flowReader); raw != before.answer {
				t.Errorf("namespaced %v, %q:\n%s\nwant\n%s", namespaced, value, raw, before.answer)
			}
			if gapQueries(src) != 0 {
				t.Errorf("namespaced %v, %q asked the means", namespaced, value)
			}
		}
	}
}

// With it on, four queries more give the gaps; the rest of the answer is the one before it.
func TestResourceGraphCallsSayWhereACallsTimeWent(t *testing.T) {
	t.Setenv("CALL_GRAPH_ENABLED", "true")
	t.Setenv("AI_EDGE_GAP", "true")
	for namespaced, before := range callsBefore {
		off, on := newGapCalls(namespaced), newGapCalls(namespaced)
		readCalls(t, config.Config{CallGraphEnabled: true}, off, flowReader)
		res, raw := readCalls(t, config.Load(), on, flowReader)
		if on.reads != off.reads+4 || gapQueries(on) != 4 || on.count("offset 1800s") != 2 {
			t.Fatalf("namespaced %v: %d reads, %d before:\n%s", namespaced, on.reads, off.reads, strings.Join(on.queries, "\n"))
		}
		st := res.Sources[0].EdgeGap
		if st == nil || !st.Read || st.Series != 1 || st.Reason != "" || st.Truncated {
			t.Fatalf("namespaced %v: %+v", namespaced, st)
		}
		if len(res.EdgeGaps) != 1 || !strings.Contains(raw, `"edge_gaps":[{"from":"Deployment/shop/web","to":"Deployment/shop/api",`+
			`"now":{"client_ms":705,"server_ms":4,"gap_ms":701},"before":{"client_ms":5,"server_ms":4,"gap_ms":1},"where":"between","scope":"not_compared"`) {
			t.Fatalf("namespaced %v: %s", namespaced, raw)
		}
		res.EdgeGaps, res.Sources[0].EdgeGap = nil, nil
		if rest, _ := json.Marshal(res); string(rest) != before.answer {
			t.Fatalf("namespaced %v: the rest changed:\n%s\nwant\n%s", namespaced, rest, before.answer)
		}
	}
}

// A Prometheus without the sums says "not available", a failed read says why, with no call counted nothing is asked; the
// traces and the rest of the answer stay in each.
func TestResourceGraphCallsWithoutTheMeans(t *testing.T) {
	on := config.Config{CallGraphEnabled: true, AIEdgeGap: true}
	quiet := &gapCalls{fakeCalls: newClientCalls(true, nil).fakeCalls}
	for name, c := range map[string]struct {
		src    netdropsSource
		reason string
		detail string
		asked  int
	}{
		"no such series": {&gapCalls{fakeCalls: newClientCalls(true, nil).fakeCalls, empty: true}, callgraph.ReasonNoMetrics, callgraph.DetailNoGapMeans, 4},
		"failed":         {&gapCalls{fakeCalls: newClientCalls(true, nil).fakeCalls, err: errors.New("query timed out")}, callgraph.ReasonFailed, "query timed out", 1},
		"no calls":       {&clientCalls{fakeCalls: quiet.fakeCalls, quiet: true}, callgraph.ReasonNoCalls, "", 0},
	} {
		res, raw := readCalls(t, on, c.src, flowReader)
		st := res.Sources[0].EdgeGap
		if st == nil || st.Read || st.Reason != c.reason || st.Detail != c.detail || st.Series != 0 {
			t.Errorf("%s: %+v", name, st)
		}
		asked := 0
		switch s := c.src.(type) {
		case *gapCalls:
			asked = gapQueries(s)
		case *clientCalls:
			asked = s.count(callgraph.ClientSecondsSum) + s.count(callgraph.ServerSecondsSum)
		}
		if !res.Sources[0].Read || asked != c.asked || strings.Contains(raw, `"edge_gaps":`) {
			t.Errorf("%s: the traces %+v, asked %d: %s", name, res.Sources[0], asked, raw)
		}
		res.Sources[0].EdgeGap = nil
		if rest, _ := json.Marshal(res); name != "no calls" && string(rest) != callsBefore[true].answer {
			t.Errorf("%s: the rest changed:\n%s", name, rest)
		}
	}
}

// The narrowing reads the graph without the 90th percentile, and so without the means.
func TestTheNarrowingAsksNoMeans(t *testing.T) {
	src := newGapCalls(true)
	h := &Handler{netdropsSrc: src, cfg: config.Config{CallGraphEnabled: true, AIEdgeGap: true}}
	req := logSearchRequestAs("/api/v1/namespaces/shop/anomalies", "self", "shop", flowReader)
	res, err := h.callsIn(req, "shop", callsGraph, promWindow{Range: 30 * time.Minute}, src, false)
	if err != nil || gapQueries(src) != 0 || res.Sources[0].EdgeGap != nil || res.EdgeGaps != nil {
		t.Fatalf("%v %d %+v", err, gapQueries(src), res.Sources[0])
	}
}
