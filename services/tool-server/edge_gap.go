// Where a call's time went, with AI_EDGE_GAP (chart ai.edgeGap, off by default): traces_get adds the calls of the trace by
// caller → callee from the spans it already read, and resource_graph's calls note reads k8s-service's edge_gaps. Off, both
// answers are as they were.

package main

import (
	"context"
	"math"
	"sort"
	"strings"

	"github.com/junginho0901/kubeast/services/pkg/config"
)

// edgeGap is AI_EDGE_GAP by the one switch rule (config.SwitchOn), read at each answer.
func edgeGap() bool { return config.EnvSwitch("AI_EDGE_GAP") }

// traceEdgesCap caps traces_get's edges: the largest gaps first.
const traceEdgesCap = 5

const traceEdgesNote = "edges: this trace's calls by caller → callee, from its CLIENT spans and the SERVER spans under them, the largest " +
	"gap_ms first: client_ms is what the caller waited, server_ms what the callee took, gap_ms the difference — the time outside the " +
	"callee's handling, in the way between the two (the network, a proxy, the connection) or in the caller before it read the answer. " +
	"One trace is one request: before naming where the time went, compare with resource_graph include calls (edge_gaps, against the " +
	"window before) or a trace from before the slowdown."

// traceEdge is one caller → callee of a trace: its calls and their times added up.
type traceEdge struct {
	Caller   string  `json:"caller"`
	Callee   string  `json:"callee"`
	Calls    int     `json:"calls"`
	ClientMs float64 `json:"client_ms"`
	ServerMs float64 `json:"server_ms"`
	GapMs    float64 `json:"gap_ms"`
}

// traceEdges pairs each CLIENT span with the SERVER spans whose parent it is and adds them up by caller and callee (a
// namespace before the name when the trace spans several), the largest gap first, at most traceEdgesCap. A CLIENT span
// with no SERVER span here, a span whose parent is not here and PRODUCER/CONSUMER pairs are left out.
func traceEdges(ctx context.Context, spans []*traceSpan) []traceEdge {
	byID := map[string]*traceSpan{}
	namespaces := map[string]bool{}
	for _, s := range spans {
		if _, taken := byID[s.id]; s.id != "" && !taken {
			byID[s.id] = s
		}
		namespaces[s.namespace] = true
	}
	servers := map[*traceSpan][]*traceSpan{}
	for _, s := range spans {
		if p := byID[s.parent]; s.kind == "SERVER" && s.parent != "" && p != nil && p != s && p.kind == "CLIENT" {
			servers[p] = append(servers[p], s)
		}
	}
	var l tableLine
	name := func(s *traceSpan) string {
		n := l.words(s.service, spanNameChars)
		if len(namespaces) > 1 && s.namespace != "" {
			n = l.words(s.namespace, spanNameChars) + "/" + n
		}
		return n
	}
	sums := map[[2]string]*traceEdge{}
	for _, s := range spans {
		under := servers[s]
		if len(under) == 0 {
			continue
		}
		key := [2]string{name(s), name(under[0])}
		e := sums[key]
		if e == nil {
			e = &traceEdge{Caller: key[0], Callee: key[1]}
			sums[key] = e
		}
		e.Calls++
		e.ClientMs += s.ms
		for _, c := range under {
			e.ServerMs += c.ms
		}
	}
	countReadStats(ctx, l.masked)
	out := make([]traceEdge, 0, len(sums))
	for _, e := range sums {
		e.GapMs = math.Round((e.ClientMs-e.ServerMs)*10) / 10
		e.ClientMs, e.ServerMs = math.Round(e.ClientMs*10)/10, math.Round(e.ServerMs*10)/10
		out = append(out, *e)
	}
	sort.Slice(out, func(i, j int) bool {
		if out[i].GapMs != out[j].GapMs {
			return out[i].GapMs > out[j].GapMs
		}
		return out[i].Caller+"→"+out[i].Callee < out[j].Caller+"→"+out[j].Callee
	})
	if len(out) > traceEdgesCap {
		out = out[:traceEdgesCap]
	}
	return out
}

// addTraceEdges puts the edges of raw (k8s-service's spans) and their note on result; nothing when no CLIENT span has its
// SERVER span here or one of raw is no span. It answers the characters it added, as the model reads them.
func addTraceEdges(ctx context.Context, result map[string]interface{}, raw []interface{}) int {
	spans, ok := traceSpansOf(raw)
	if !ok {
		return 0
	}
	edges := traceEdges(ctx, spans)
	if len(edges) == 0 {
		return 0
	}
	result["edges"], result["edges_note"] = edges, traceEdgesNote
	text, _ := marshalJSON(edges)
	return len(text) + len(traceEdgesNote) + 2*len(`"edges": ,`)
}

// graphEdgeGapNote goes on after the calls note where k8s-service read the edge gaps (the traces source's edge_gap).
const graphEdgeGapNote = " edge_gaps lists the calls whose time grew against the window of the same length right before (at most 5, the largest " +
	"growth first), from the means of both sides: now and before, client_ms is what the caller waited (its client spans), server_ms what " +
	"the callee took (its server spans) and gap_ms the difference, the time each call spent outside the callee's handling. where: between " +
	"(the caller waits longer while the callee takes as long as before — the time is in the way between the two: the network, a proxy, " +
	"the connection, or the caller before it reads the answer), callee (the callee takes longer), both. For between, scope compares the " +
	"other calls of both ends: this_call (the caller's calls to others and the callee's other callers waited no longer, so only the way " +
	"between these two), caller_side (the caller's other calls waited longer too: the caller, its node or its way out), callee_side (the " +
	"callee's other callers too: the callee's way in, its node or a proxy before it), both_sides, not_compared (neither end has another " +
	"call read in both windows). before null: the edge had no call in the window before, so it is compared with itself only. The traces " +
	"source's edge_gap with read false says why there are none (no_metrics: this Prometheus has no means for these calls)."

// clientLatencyCandidates is the sentence of graphClientLatencyNote that edge_gaps answers where it was read.
const clientLatencyCandidates = "it does not show which is at fault, so name both ends as candidates, not as causes, and read a trace of that call to tell them apart"

// callsHaveEdgeGap: k8s-service asked for the means and says on the traces source what came of them.
func callsHaveEdgeGap(calls map[string]interface{}) bool {
	sources, _ := calls["sources"].([]interface{})
	for _, s := range sources {
		if m, ok := s.(map[string]interface{}); ok && m["edge_gap"] != nil {
			return true
		}
	}
	return false
}

// callsNote is the note of a calls answer: graphCallsNote, the client side's words where it was read, and the edge gaps'
// where they were, which then say what the client side alone does not.
func callsNote(calls map[string]interface{}) string {
	note := graphCallsNote
	gaps := callsHaveEdgeGap(calls)
	if callsHaveClientLatency(calls) {
		client := graphClientLatencyNote
		if gaps {
			client = strings.Replace(client, clientLatencyCandidates, "edge_gaps below says whether the time grew between the two", 1)
		}
		note += client
	}
	if gaps {
		note += graphEdgeGapNote
	}
	return note
}
