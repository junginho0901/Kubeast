package main

import (
	"fmt"
	"net/http"
	"strings"
	"testing"
	"time"
)

func TestTracesSearch_ScopedPathCapsAndHints(t *testing.T) {
	spans := make([]string, 8)
	for i := range spans {
		spans[i] = fmt.Sprintf(`{"spanId":"s%d","durationMs":%d}`, i, i)
	}
	seen := fakeK8sService(t, func(r *http.Request) (int, string) {
		return 200, `{"effectiveQuery":"{ ( status = error ) && resource.k8s.cluster.name = \"kubeast\" }","traces":[{"traceId":"t1","matched":8,"spans":[` + strings.Join(spans, ",") + `]}]}`
	})
	out, err := handleTracesSearch(ctxFor("c1"), map[string]interface{}{"traceql": " { status = error } ", "namespace": "shop", "limit": 500, "since": "30m"}, bearer())
	if err != nil {
		t.Fatal(err)
	}
	r := (*seen)[0]
	q := r.URL.Query()
	if r.URL.Path != "/api/v1/namespaces/shop/traces/search" || q.Get("q") != "{ status = error }" || q.Get("limit") != "20" || q.Get("cluster") != "c1" || r.Header.Get("Authorization") != "Bearer user-token" {
		t.Fatalf("request: %s %s", r.URL.Path, r.URL.RawQuery)
	}
	m := decode(t, out)
	tr := m["traces"].([]interface{})[0].(map[string]interface{})
	if m["returned"] != float64(1) || len(tr["spans"].([]interface{})) != matchedSpansCap || !strings.Contains(m["effective_query"].(string), "kubeast") {
		t.Fatalf("result: %s", out)
	}
	fakeK8sService(t, func(r *http.Request) (int, string) { return 200, `{"traces":[]}` })
	out, _ = handleTracesSearch(ctxFor("c1"), map[string]interface{}{"traceql": "{}"}, bearer())
	if m := decode(t, out); !strings.Contains(m["hint"].(string), "traces_tags") {
		t.Fatalf("empty: %s", out)
	}
	if _, err := handleTracesSearch(ctxFor("c1"), map[string]interface{}{}, bearer()); err == nil {
		t.Fatal("a missing traceql is a bad request")
	}
}

func TestTracesGet_HiddenSpansAndCut(t *testing.T) {
	spans := make([]string, 120)
	for i := range spans {
		spans[i] = fmt.Sprintf(`{"spanId":"%016x","name":"op"}`, i)
	}
	seen := fakeK8sService(t, func(r *http.Request) (int, string) {
		return 200, `{"traceId":"4bf92f3577b34da6a3ce929d0e0e4736","total":130,"hidden":10,"errors":2,"spans":[` + strings.Join(spans, ",") + `]}`
	})
	out, err := handleTracesGet(ctxFor("c1"), map[string]interface{}{"trace_id": "4bf92f3577b34da6a3ce929d0e0e4736"}, bearer())
	if err != nil {
		t.Fatal(err)
	}
	if (*seen)[0].URL.Path != "/api/v1/traces/trace/4bf92f3577b34da6a3ce929d0e0e4736" || (*seen)[0].URL.Query().Get("start") != "" {
		t.Fatalf("request: %s %s", (*seen)[0].URL.Path, (*seen)[0].URL.RawQuery)
	}
	m := decode(t, out)
	if m["shown"] != float64(traceSpansCap) || m["hidden"] != float64(10) || m["truncated"] != true || !strings.Contains(m["note"].(string), "10 of 130") {
		t.Fatalf("result: %s", out)
	}
	fakeK8sService(t, func(r *http.Request) (int, string) { return 404, `{"detail":"trace not found"}` })
	out, err = handleTracesGet(ctxFor("c1"), map[string]interface{}{"trace_id": "4bf92f3577b34da6"}, bearer())
	if m := decode(t, out); err != nil || m["status"] != "not_found" {
		t.Fatalf("not found: %s %v", out, err)
	}
}

func TestTracesMetrics_RangeShapeForTheChart(t *testing.T) {
	pts := make([]string, 300)
	for i := range pts {
		pts[i] = fmt.Sprintf(`{"t":%d,"v":%d}`, 1760443200+i*15, i)
	}
	seen := fakeK8sService(t, func(r *http.Request) (int, string) {
		return 200, `{"effectiveQuery":"x","series":[{"metric":{"resource.service.name":"cart"},"points":[` + strings.Join(pts, ",") + `]}]}`
	})
	out, err := handleTracesMetrics(ctxFor("c1"), map[string]interface{}{"traceql": `{ status = error } | rate() by (resource.service.name)`, "since": "2h"}, bearer())
	if err != nil {
		t.Fatal(err)
	}
	if (*seen)[0].URL.Path != "/api/v1/traces/metrics" || (*seen)[0].URL.Query().Get("step") != "60" {
		t.Fatalf("request: %s", (*seen)[0].URL.RawQuery)
	}
	m := decode(t, out)
	res := m["results"].([]interface{})[0].(map[string]interface{})
	if m["range"] != true || m["kind"] != "metric" || len(res["points"].([]interface{})) != promPointsCap || m["truncated"] != true {
		t.Fatalf("result: %d points, %s", len(res["points"].([]interface{})), m["hint"])
	}
	// the store's end cutoff: points that stop well before the window's end are said, points up to it are not
	for gap, said := range map[int64]bool{300: true, 40: false} {
		last := time.Now().Unix() - gap
		fakeK8sService(t, func(r *http.Request) (int, string) {
			return 200, fmt.Sprintf(`{"series":[{"metric":{},"points":[{"t":%d,"v":1},{"t":%d,"v":2}]}]}`, last-15, last)
		})
		out, _ = handleTracesMetrics(ctxFor("c1"), map[string]interface{}{"traceql": `{} | count_over_time()`, "since": "30m"}, bearer())
		note, _ := decode(t, out)["note"].(string)
		if strings.Contains(note, "traces_search") != said {
			t.Fatalf("gap %ds: note %q", gap, note)
		}
	}
}

func TestTracesTagsAndCompare(t *testing.T) {
	seen := fakeK8sService(t, func(r *http.Request) (int, string) {
		if strings.HasSuffix(r.URL.Path, "/traces/compare") {
			return 200, `{"traces":10,"p50Ms":500,"slowest":[{"traceId":"t10","durationMs":1000,"spans":[{"spanId":"a"},{"spanId":"b"},{"spanId":"c"}]}],"fastest":[],"typical":[]}`
		}
		return 200, `{"tag":"resource.service.name","values":[]}`
	})
	out, err := handleTracesTags(ctxFor("c1"), map[string]interface{}{"tag": "resource.service.name", "namespace": "shop"}, bearer())
	if err != nil || (*seen)[0].URL.Path != "/api/v1/namespaces/shop/traces/tags" || (*seen)[0].URL.Query().Get("tag") != "resource.service.name" {
		t.Fatalf("tags: %v %s", err, (*seen)[0].URL.RawQuery)
	}
	if m := decode(t, out); !strings.Contains(m["hint"].(string), "widen") {
		t.Fatalf("tags: %s", out)
	}
	out, err = handleTracesCompare(ctxFor("c1"), map[string]interface{}{"traceql": `{ kind = server }`, "limit": 50}, bearer())
	if err != nil || (*seen)[1].URL.Query().Get("limit") != "50" {
		t.Fatalf("compare: %v", err)
	}
	m := decode(t, out)
	slow := m["slowest"].([]interface{})[0].(map[string]interface{})
	if len(slow["spans"].([]interface{})) != 2 || !strings.Contains(m["note"].(string), "traces_get") {
		t.Fatalf("compare: %s", out)
	}
}

func TestTraces_RefusedQueryAndMissingStore(t *testing.T) {
	fakeK8sService(t, func(r *http.Request) (int, string) {
		return 400, `{"detail":"invalid TraceQL: \"rootServiceName\" reads spans outside your scope (the root span, the parent or tree positions)"}`
	})
	if _, err := handleTracesSearch(ctxFor("c1"), map[string]interface{}{"traceql": `{ rootServiceName = "gw" }`}, bearer()); err == nil || !strings.Contains(err.Error(), "Filter on the spans themselves") {
		t.Fatalf("refused query: %v", err)
	}
	fakeK8sService(t, func(r *http.Request) (int, string) {
		return 404, `{"detail":"trace store is not configured for this cluster"}`
	})
	out, err := handleTracesSearch(ctxFor("c1"), map[string]interface{}{"traceql": `{}`}, bearer())
	if m := decode(t, out); err != nil || m["status"] != "unavailable" || !strings.Contains(m["alternative"].(string), "loki_query") {
		t.Fatalf("missing store: %s %v", out, err)
	}
	for args, ok := range map[string]bool{"4bf92f3577b34da6": true, "c536060df7a6cb71dd28c7fb0886d34": true, "xyz": false, "4bf92f3577b34da6a3ce929d0e0e47360": false} {
		if err := validateToolArgs(map[string]interface{}{"trace_id": args}); (err == nil) != ok {
			t.Fatalf("trace_id %q: %v", args, err)
		}
	}
	if err := validateToolArgs(map[string]interface{}{"scope": "parent"}); err == nil {
		t.Fatal("scope parent passed")
	}
	if err := validateToolArgs(map[string]interface{}{"traceql": "{}\n"}); err == nil {
		t.Fatal("a control character in traceql passed")
	}
}

func TestTraces_AlternativeMatchesTheReason(t *testing.T) {
	for _, c := range []struct{ detail, want, notWant string }{
		{"trace store not configured for this cluster", "No trace store is configured", "does not serve"},
		{"Jaeger's services carry no cluster: the list of a cluster's own Service may name another cluster's services: not served by this trace store", "does not serve this read", "No trace store is configured"},
		{"the trace store's Service tracing/jaeger is not in this cluster: not served by this trace store", "No trace store is configured", "does not serve"},
		{"no listed Jaeger Service answered: not served by this trace store", "No trace store is configured", "does not serve"},
	} {
		fakeK8sService(t, func(r *http.Request) (int, string) { return 404, `{"detail":"` + c.detail + `"}` })
		out, err := handleTracesTags(ctxFor("c1"), map[string]interface{}{}, bearer())
		if err != nil {
			t.Fatal(err)
		}
		m := decode(t, out)
		alt, _ := m["alternative"].(string)
		if m["status"] != "unavailable" || m["reason"] != c.detail || !strings.Contains(alt, c.want) || strings.Contains(alt, c.notWant) {
			t.Fatalf("%s: %s", c.detail, out)
		}
		if c.want == "No trace store is configured" && alt != tracesAlternative {
			t.Fatalf("missing-store text changed: %s", alt)
		}
		if c.want == "does not serve this read" && !strings.Contains(alt, "resource.service.name") {
			t.Fatalf("no usable way named: %s", alt)
		}
	}
}

func TestTracesSearch_FullPageDoesNotSayNewest(t *testing.T) {
	two := `{"traceId":"` + strings.Repeat("a", 32) + `","matched":1,"spans":[]},{"traceId":"` + strings.Repeat("b", 32) + `","matched":1,"spans":[]}`
	fakeK8sService(t, func(r *http.Request) (int, string) {
		return 200, fmt.Sprintf(`{"effectiveQuery":"q","traces":[%s]}`, two)
	})
	out, err := handleTracesSearch(ctxFor("c1"), map[string]interface{}{"traceql": "{ status = error }", "limit": 2}, bearer())
	hint, _ := decode(t, out)["hint"].(string)
	if err != nil || !strings.Contains(hint, "2 matches, not always the newest") || strings.Contains(hint, "The 2 newest") {
		t.Fatalf("%v %s", err, out)
	}
}

// A point timed before the window start stays in the answer (a store that times a point at its step's start puts window
// data in it) and the answer counts them; with the details off the answer is what it was.
func TestTracesMetrics_PointsBeforeTheWindowAreCountedAndKept(t *testing.T) {
	const start, end = int64(1760443200), int64(1760443200 + 900)
	fakeK8sService(t, func(r *http.Request) (int, string) {
		return 200, fmt.Sprintf(`{"series":[{"metric":{"a":"1"},"points":[{"t":%d,"v":0.134},{"t":%d,"v":0.537}]},{"metric":{"a":"2"},"points":[{"t":%d,"v":1}]}]}`, start-300, end, start)
	})
	args := map[string]interface{}{"traceql": `{} | rate()`, "since_time": time.Unix(start, 0).UTC().Format(time.RFC3339), "until_time": time.Unix(end, 0).UTC().Format(time.RFC3339), "step": 900}
	t.Setenv("AI_TOOL_RESULT_DETAILS", "true")
	out, err := handleTracesMetrics(ctxFor("c1"), args, bearer())
	if err != nil {
		t.Fatal(err)
	}
	m := decode(t, out)
	first := m["results"].([]interface{})[0].(map[string]interface{})["points"].([]interface{})
	second := m["results"].([]interface{})[1].(map[string]interface{})["points"].([]interface{})
	if len(first) != 2 || first[0].(map[string]interface{})["t"].(float64) != float64(start-300) || len(second) != 1 {
		t.Fatalf("points %v %v", first, second)
	}
	if cut, _ := m["cut"].(string); !strings.Contains(cut, "1 points timed before the window start; they may count") {
		t.Fatalf("cut %q", cut)
	}
	t.Setenv("AI_TOOL_RESULT_DETAILS", "false")
	out, _ = handleTracesMetrics(ctxFor("c1"), args, bearer())
	m = decode(t, out)
	if n := len(m["results"].([]interface{})[0].(map[string]interface{})["points"].([]interface{})); n != 2 || m["cut"] != nil {
		t.Fatalf("details off: %d points, %v", n, m["cut"])
	}
}

// Matches left out for the scope are counted, not told as none.
func TestTracesSearch_HiddenMatchesAreCounted(t *testing.T) {
	fakeK8sService(t, func(r *http.Request) (int, string) { return 200, `{"traces":[],"hidden":4}` })
	out, err := handleTracesSearch(ctxFor("c1"), map[string]interface{}{"traceql": "{}", "namespace": "shop"}, bearer())
	if err != nil {
		t.Fatal(err)
	}
	m := decode(t, out)
	if m["hidden_spans"] != float64(4) || strings.Contains(m["hint"].(string), "No trace matched.") || m["empty_why"] != nil || !strings.Contains(m["note"].(string), "4 matched spans") {
		t.Fatalf("result: %s", out)
	}
}

// The count is told beside the traces that are shown, and is not worded as a refusal of the caller.
func TestTracesSearch_HiddenBesideShownTraces(t *testing.T) {
	fakeK8sService(t, func(r *http.Request) (int, string) { return 200, `{"traces":[{"traceId":"t1"}],"hidden":2}` })
	out, err := handleTracesSearch(ctxFor("c1"), map[string]interface{}{"traceql": "{}", "namespace": "shop"}, bearer())
	if err != nil {
		t.Fatal(err)
	}
	m := decode(t, out)
	if m["returned"] != float64(1) || m["hidden_spans"] != float64(2) || !strings.Contains(m["note"].(string), "searched scope") || strings.Contains(out, "your scope") {
		t.Fatalf("result: %s", out)
	}
}
