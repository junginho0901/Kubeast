// Where a call's time went, with AI_EDGE_GAP (chart ai.edgeGap, off by default): traces_get adds the calls of the trace by
// caller → callee from the spans it already read, and resource_graph's calls note reads k8s-service's edge_gaps. Off, both
// answers are as they were.

package main

import (
	"context"
	"encoding/json"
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
	names := map[[2]string]string{} // each name masked and counted once
	name := func(s *traceSpan) string {
		key := [2]string{s.namespace, s.service}
		if n, ok := names[key]; ok {
			return n
		}
		n := l.words(s.service, spanNameChars)
		if len(namespaces) > 1 && s.namespace != "" {
			n = l.words(s.namespace, spanNameChars) + "/" + n
		}
		names[key] = n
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
	// as ai-service's indented JSON writes them, one level down
	text, _ := json.MarshalIndent(edges, "  ", "  ")
	return len(text) + len(traceEdgesNote) + 2*len(`  "edges_note": ,`+"\n")
}

// graphEdgeGapNote is the edge gaps' note where k8s-service asked for them (the traces source's edge_gap): they and it go at
// the top of resource_graph's answer, before the calls note, so a cut answer keeps them.
const graphEdgeGapNote = "edge_gaps: the calls whose mean time grew against the window of the same length right before (at most 5, the largest " +
	"growth first), now and before: client_ms what the caller waited (client spans), server_ms what the callee took (server spans), gap_ms " +
	"the difference. where: between (the gap grew, the callee took as long as before: the time is in the way between the two — network, " +
	"proxy, connection — or in the caller before it read the answer), callee, both; callee_calls_grew names the callee's own calls that " +
	"grew too, whose time is in the callee's: follow them. scope, for a gap that grew: this_call (the caller's " +
	"other calls and the callee's other callers did not grow: only the way between these two), caller_side (the caller's other calls grew " +
	"too), callee_side (the callee's other callers too), both_sides, not_compared (no other call of either end in both windows). before " +
	"null: no call in the window before. An empty list: no call grew by 50 ms and to twice what it was. No list: the traces source's " +
	"edge_gap with read false says why (no_metrics: no such series)."

// clientLatencyCandidates is the sentence of graphClientLatencyNote that edge_gaps answers where it was read.
const clientLatencyCandidates = "it does not show which is at fault, so name both ends as candidates, not as causes, and read a trace of that call to tell them apart"

// edgeGapRead: what the traces source says of the means (nil when k8s-service did not ask for them), and whether they
// were read.
func edgeGapRead(calls map[string]interface{}) (asked, read bool) {
	sources, _ := calls["sources"].([]interface{})
	for _, s := range sources {
		if m, ok := s.(map[string]interface{}); ok {
			if state, ok := m["edge_gap"].(map[string]interface{}); ok {
				return true, state["read"] == true
			}
		}
	}
	return false, false
}

// liftEdgeGaps moves the calls' edge_gaps to the top of reply with their note, an empty list where the means were read and
// no call grew, none where they were not read (the source says why); nothing where they were not asked for.
func liftEdgeGaps(reply, calls map[string]interface{}) {
	asked, read := edgeGapRead(calls)
	if !asked {
		return
	}
	gaps, _ := calls["edge_gaps"].([]interface{})
	delete(calls, "edge_gaps")
	if read {
		if gaps == nil {
			gaps = []interface{}{}
		}
		reply["edge_gaps"] = gaps
	}
	reply["edge_gaps_note"] = graphEdgeGapNote
}

// callsNote is the note of a calls answer: graphCallsNote, and the client side's words where it was read, which leave which
// end it is to the edge gaps where those were asked for.
func callsNote(calls map[string]interface{}) string {
	note := graphCallsNote
	if callsHaveClientLatency(calls) {
		client := graphClientLatencyNote
		if asked, _ := edgeGapRead(calls); asked {
			client = strings.Replace(client, clientLatencyCandidates, "edge_gaps at the top says whether the time grew between the two", 1)
		}
		note += client
	}
	return note
}
