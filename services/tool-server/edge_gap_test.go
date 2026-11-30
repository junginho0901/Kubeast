package main

import (
	"bytes"
	"encoding/json"
	"net/http"
	"reflect"
	"strconv"
	"strings"
	"testing"
	"unicode/utf8"
)

func withEdgeGap(t *testing.T, edges, table string) {
	t.Helper()
	withTraceTable(t, table)
	t.Setenv("AI_EDGE_GAP", edges)
}

// slowHopEdges are slowHopTrace's calls whose SERVER span is there, the largest gap first: the call to catalog waits
// 698.3 ms outside catalog's 3.1 ms; the call to quote and the database calls have no SERVER span and are not listed.
var slowHopEdges = []traceEdge{
	{Caller: "storefront", Callee: "catalog", Calls: 1, ClientMs: 701.4, ServerMs: 3.1, GapMs: 698.3},
	{Caller: "storefront", Callee: "currency", Calls: 1, ClientMs: 3.2, ServerMs: 0.4, GapMs: 2.8},
	{Caller: "storefront", Callee: "cart", Calls: 1, ClientMs: 4.8, ServerMs: 3.1, GapMs: 1.7},
	{Caller: "storefront", Callee: "flags", Calls: 1, ClientMs: 1.9, ServerMs: 0.3, GapMs: 1.6},
	{Caller: "edge", Callee: "storefront", Calls: 1, ClientMs: 730.5, ServerMs: 729, GapMs: 1.5},
}

func edgesOf(t *testing.T, out string) []traceEdge {
	t.Helper()
	var m struct {
		Edges []traceEdge `json:"edges"`
	}
	if err := json.Unmarshal([]byte(out), &m); err != nil {
		t.Fatal(err)
	}
	return m.Edges
}

// Off, traces_get answers the bytes it did, with and without the table, whatever the value says.
func TestTraceEdges_OffTheAnswerIsTheBytesItWas(t *testing.T) {
	for _, value := range []string{"", "false", "0", "off"} {
		withEdgeGap(t, value, "")
		if got := roundSHA(openTrace(t, traceReply(t, 0, slowHopTrace()))); got != slowHopAnswerSHA {
			t.Errorf("switch %q: %s, before %s", value, got, slowHopAnswerSHA)
		}
		if got := roundSHA(openTrace(t, traceReply(t, 12, longTrace(300)))); got != longTraceAnswerSHA {
			t.Errorf("switch %q: 300 spans %s, before %s", value, got, longTraceAnswerSHA)
		}
		withEdgeGap(t, value, "true")
		out := openTrace(t, traceReply(t, 0, slowHopTrace()))
		if strings.Contains(out, `"edges"`) || len(tableOf(t, out)) != 24 {
			t.Errorf("switch %q with the table: %s", value, out[:300])
		}
	}
}

// On, the spans' answer starts with the calls by caller → callee and their note, inside what the model reads.
func TestTraceEdges_TheSpansAnswerSaysWhereTheTimeWent(t *testing.T) {
	withEdgeGap(t, "true", "")
	out := openTrace(t, traceReply(t, 0, slowHopTrace()))
	if got := edgesOf(t, out); !reflect.DeepEqual(got, slowHopEdges) {
		t.Fatalf("edges %+v", got)
	}
	m := decode(t, out)
	if m["edges_note"] != traceEdgesNote || len(m["spans"].([]interface{})) != 24 {
		t.Fatalf("%v", m["edges_note"])
	}
	read := asTheModelReads(t, out)
	at, spans := strings.Index(read, `"edges_note"`), strings.Index(read, `"spans"`)
	if at < 0 || at > spans || utf8.RuneCountInString(read[:spans]) > modelResultChars {
		t.Fatalf("edges at %d, spans at %d", at, spans)
	}
}

// On with the table, the calls come before the table's lines, which give up the characters they take: the whole answer
// stays inside what the model reads, and the slow call keeps its line.
func TestTraceEdges_TheTableGivesUpTheirRoom(t *testing.T) {
	withEdgeGap(t, "true", "true")
	for name, spans := range map[string][]made{"24 spans": slowHopTrace(), "300 spans in pairs": pairedLongTrace(300)} {
		out := openTrace(t, traceReply(t, 0, spans))
		read := asTheModelReads(t, out)
		if n := utf8.RuneCountInString(read); n > modelResultChars {
			t.Errorf("%s: the model reads %d of %d characters", name, modelResultChars, n)
		}
		m := decode(t, out)
		if m["edges_note"] != traceEdgesNote || strings.Index(read, `"edges"`) > strings.Index(read, `"table"`) || len(edgesOf(t, out)) != traceEdgesCap {
			t.Errorf("%s: %s", name, read[:400])
		}
		slow := map[string]string{"24 spans": "grpc.shop.ProductCatalogService", "300 spans in pairs": "call svc-3 number 122"}[name]
		if lineWith(tableOf(t, out), slow) == "" {
			t.Errorf("%s: the slow call's line is gone: %s", name, read)
		}
	}
	if got := edgesOf(t, openTrace(t, traceReply(t, 0, slowHopTrace()))); !reflect.DeepEqual(got, slowHopEdges) {
		t.Errorf("edges %+v", got)
	}
	// a trace with no pair keeps every character of the table
	withEdgeGap(t, "", "true")
	without := openTrace(t, traceReply(t, 0, longTrace(300)))
	withEdgeGap(t, "true", "true")
	if with := openTrace(t, traceReply(t, 0, longTrace(300))); with != without {
		t.Errorf("no pair: the table changed")
	}
}

// pairedLongTrace: a root and n-1 spans in CLIENT → SERVER pairs to seven services, names as long as instrumentation makes
// them; the 122nd call, to svc-3, waits 900 ms outside its server's 2 ms.
func pairedLongTrace(n int) []made {
	spans := []made{{id: "root", service: "storefront", kind: "SERVER", name: "POST /checkout", at: 0, ms: 5000}}
	for i := 1; len(spans)+1 < n; i++ {
		c, s, svc := "c"+strconv.Itoa(i), "s"+strconv.Itoa(i), "svc-"+strconv.Itoa(i%7)
		ms := 3.0
		if i == 122 {
			ms = 902
		}
		spans = append(spans,
			made{id: c, parent: "root", service: "storefront", kind: "CLIENT", name: "call " + svc + " number " + strconv.Itoa(i) + " grpc.shop.InventoryService/ReserveLinesForCheckoutWithHold", at: float64(i) * 10, ms: ms},
			made{id: s, parent: c, service: svc, kind: "SERVER", name: "shop.InventoryService/ReserveLinesForCheckoutWithHold reservation " + strconv.Itoa(i), at: float64(i)*10 + 0.5, ms: 2})
	}
	return spans
}

// A CLIENT span with two SERVER spans under it (sent again) counts one call with both servers' time; a SERVER span under a
// SERVER or an INTERNAL span pairs with nothing, nor does a CLIENT span whose SERVER span is outside the trace; ends in two
// namespaces are named with their namespace.
func TestTraceEdges_WhatPairs(t *testing.T) {
	withEdgeGap(t, "true", "")
	spans := []made{
		{id: "r", service: "web", kind: "SERVER", name: "GET /", ms: 900},
		{id: "c", parent: "r", service: "web", kind: "CLIENT", name: "call api", at: 1, ms: 800},
		{id: "s1", parent: "c", service: "api", kind: "SERVER", name: "api first", at: 2, ms: 5},
		{id: "s2", parent: "c", service: "api", kind: "SERVER", name: "api again", at: 400, ms: 7},
		{id: "i", parent: "r", service: "web", kind: "INTERNAL", name: "render", at: 810, ms: 20},
		{id: "x", parent: "i", service: "cache", kind: "SERVER", name: "under internal", at: 811, ms: 3},
		{id: "y", parent: "r", service: "db", kind: "SERVER", name: "under server", at: 812, ms: 3},
		{id: "z", parent: "r", service: "web", kind: "CLIENT", name: "to elsewhere", at: 830, ms: 30},
	}
	reply := traceReply(t, 1, spans)
	var m map[string]interface{}
	if err := json.Unmarshal([]byte(reply), &m); err != nil {
		t.Fatal(err)
	}
	for _, s := range m["spans"].([]interface{}) {
		if span := s.(map[string]interface{}); span["service"] == "api" {
			span["namespace"] = "backend"
		}
	}
	raw, _ := json.Marshal(m)
	got := edgesOf(t, openTrace(t, string(raw)))
	want := []traceEdge{{Caller: "shop/web", Callee: "backend/api", Calls: 1, ClientMs: 800, ServerMs: 12, GapMs: 788}}
	if !reflect.DeepEqual(got, want) {
		t.Fatalf("%+v", got)
	}
	// no pair at all: no edges and no note
	out := openTrace(t, traceReply(t, 0, spans[:1]))
	if strings.Contains(out, `"edges`) {
		t.Fatalf("%s", out)
	}
}

// At most traceEdgesCap, the largest gap first, a tie by its names.
func TestTraceEdges_Cap(t *testing.T) {
	withEdgeGap(t, "true", "")
	spans := []made{{id: "r", service: "web", kind: "SERVER", name: "GET /", ms: 900}}
	for i := 0; i < traceEdgesCap+3; i++ {
		n := strconv.Itoa(i)
		spans = append(spans, made{id: "c" + n, parent: "r", service: "web", kind: "CLIENT", name: "call", at: float64(i), ms: 10 + float64(i)},
			made{id: "s" + n, parent: "c" + n, service: "svc-" + n, kind: "SERVER", name: "serve", at: float64(i), ms: 1})
	}
	got := edgesOf(t, openTrace(t, traceReply(t, 0, spans)))
	if len(got) != traceEdgesCap || got[0].Callee != "svc-7" || got[0].GapMs != 16 || got[traceEdgesCap-1].Callee != "svc-3" {
		t.Fatalf("%+v", got)
	}
}

// resource_graph's calls note: where the edge gaps were asked for the client side's candidate sentence gives way to them;
// otherwise it is the note it was. The gaps' own note is not in it.
func TestCallsNoteWithEdgeGaps(t *testing.T) {
	src := func(client, gap string) map[string]interface{} {
		var calls map[string]interface{}
		if err := json.Unmarshal([]byte(`{"sources":[{"source":"traces","read":true`+client+gap+`}]}`), &calls); err != nil {
			t.Fatal(err)
		}
		return calls
	}
	client, gap := `,"client_p90":{"read":true}`, `,"edge_gap":{"read":false,"reason":"no_metrics"}`
	if got := callsNote(src("", "")); got != graphCallsNote {
		t.Errorf("neither: %s", got)
	}
	if got := callsNote(src(client, "")); got != graphCallsNote+graphClientLatencyNote {
		t.Errorf("client side only: %s", got)
	}
	if got := callsNote(src("", gap)); got != graphCallsNote {
		t.Errorf("gaps only: %s", got)
	}
	both := callsNote(src(client, gap))
	if strings.Count(graphClientLatencyNote, clientLatencyCandidates) != 1 || strings.Contains(both, "name both ends as candidates") ||
		both != graphCallsNote+strings.Replace(graphClientLatencyNote, clientLatencyCandidates, "edge_gaps at the top says whether the time grew between the two", 1) {
		t.Errorf("both: %s", both)
	}
	for _, words := range []string{"edge_gaps", "window of the same length right before", "client_ms", "server_ms", "gap_ms", "between", "callee",
		"both", "callee_calls_grew", "this_call", "caller_side", "callee_side", "both_sides", "not_compared", "before null", "An empty list", "edge_gap with read false", "no_metrics"} {
		if !strings.Contains(graphEdgeGapNote, words) {
			t.Errorf("the note says nothing of %q", words)
		}
	}
}

// resource_graph puts the edge gaps and their note at the top of its answer, before the calls note, so the model reads them
// whatever the rest holds; an empty list where none grew, none where they were not read; nothing where not asked for.
func TestResourceGraphPutsTheEdgeGapsFirst(t *testing.T) {
	var edges []string
	for i := 0; i < graphCallsCap; i++ {
		edges = append(edges, `{"from":{"id":"Deployment/shop/web"},"to":{"id":"Deployment/shop/svc-`+strconv.Itoa(i)+`"},"sources":["traces"],"requests":100,"p90_ms":3}`)
	}
	gap := `{"from":"Deployment/shop/web","to":"Deployment/shop/api","now":{"client_ms":705,"server_ms":4,"gap_ms":701},` +
		`"before":{"client_ms":5,"server_ms":4,"gap_ms":1},"where":"between","scope":"this_call","caller_other_calls":{"read":1,"gap_grew":0},` +
		`"callee_other_callers":{"read":1,"gap_grew":0}}`
	get := func(state, gaps string) (string, map[string]interface{}) {
		body := `{"nodes":[{"id":"Pod/shop/p","kind":"Pod","name":"p"}],"edges":[],"calls":{"available":true,"sources":[{"source":"traces","read":true,` +
			`"client_p90":{"read":true,"series":40}` + state + `}],"paths":[],"suspects":[],"edges_total":40,"edges":[` + strings.Join(edges, ",") + `]` + gaps + `}}`
		fakeK8sService(t, func(*http.Request) (int, string) { return 200, body })
		out, err := handleResourceGraph(ctxFor("c1"), map[string]interface{}{"namespace": "shop", "include": []interface{}{"calls"}}, bearer())
		if err != nil {
			t.Fatal(err)
		}
		return out, decode(t, out)
	}
	out, m := get(`,"edge_gap":{"read":true,"series":40}`, `,"edge_gaps":[`+gap+`]`)
	at, note, calls := strings.Index(out, `"edge_gaps":[`), strings.Index(out, `"calls_note"`), strings.Index(out, `"calls":{`)
	if m["edge_gaps_note"] != graphEdgeGapNote || len(m["edge_gaps"].([]interface{})) != 1 || at < 0 || at > note || at > calls ||
		strings.Contains(out[calls:], `"edge_gaps"`) {
		t.Fatalf("edge_gaps at %d, the calls note at %d, the calls at %d: %s", at, note, calls, out[:600])
	}
	// indented in the answer's own key order, as ai-service's json.dumps keeps it (asTheModelReads sorts the keys)
	var read bytes.Buffer
	if err := json.Indent(&read, []byte(out), "", "  "); err != nil {
		t.Fatal(err)
	}
	if first := []rune(read.String()); len(first) < 1000 || !strings.Contains(string(first[:min(len(first), modelResultChars)]), `"gap_ms": 701`) {
		t.Fatalf("the gap is not inside what the model reads: %s", read.String()[:min(read.Len(), 3000)])
	}
	// read, none grew: an empty list
	_, m = get(`,"edge_gap":{"read":true,"series":40}`, "")
	if list, ok := m["edge_gaps"].([]interface{}); !ok || len(list) != 0 || m["edge_gaps_note"] != graphEdgeGapNote {
		t.Fatalf("none grew: %v", m["edge_gaps"])
	}
	// not read: no list, the note, and the source says why
	_, m = get(`,"edge_gap":{"read":false,"reason":"no_metrics"}`, "")
	if _, ok := m["edge_gaps"]; ok || m["edge_gaps_note"] != graphEdgeGapNote {
		t.Fatalf("not read: %v", m)
	}
	// not asked for: as before
	out, m = get("", "")
	if strings.Contains(out, "edge_gaps") || m["calls_note"] != graphCallsNote+graphClientLatencyNote {
		t.Fatalf("not asked: %s", out[:400])
	}
}
