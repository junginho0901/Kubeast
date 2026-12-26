package main

import (
	"fmt"
	"net/http"
	"strings"
	"testing"
)

const insightSlow = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
const insightBase = "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb"

func insightTrace(path string) string {
	span := func(id, parent, service, name string, ms int, status string) string {
		return fmt.Sprintf(`{"spanId":%q,"parentSpanId":%q,"service":%q,"name":%q,"kind":"SERVER","status":%q,"durationMs":%d,`+
			`"start":"2026-12-10T00:00:00Z","attributes":{"error.type":"Timeout"}}`, id, parent, service, name, status, ms)
	}
	if strings.HasSuffix(path, insightSlow) {
		return `{"total":3,"hidden":0,"errors":1,"spans":[` + span("s1", "", "cart", "GET /cart", 900, "OK") + `,` +
			span("s2", "s1", "db", "SELECT", 800, "ERROR") + `,` + span("s3", "s1", "cache", "GET key", 5, "OK") + `]}`
	}
	return `{"total":2,"hidden":0,"errors":0,"spans":[` + span("b1", "", "cart", "GET /cart", 100, "OK") + `,` +
		span("b2", "b1", "db", "SELECT", 50, "OK") + `]}`
}

func TestTracesDiff_OffTheArgumentsAreIgnored(t *testing.T) {
	t.Setenv("AI_TRACE_INSIGHTS", "")
	seen := fakeK8sService(t, func(r *http.Request) (int, string) { return 200, `{"traces":10,"p50Ms":1}` })
	out, err := handleTracesCompare(ctxFor("c1"), map[string]interface{}{"traceql": "{ status = error }", "slow_trace_id": insightSlow, "base_trace_id": insightBase}, bearer())
	if err != nil || (*seen)[0].URL.Path != "/api/v1/traces/compare" || strings.Contains(out, "by_difference") {
		t.Fatalf("%s %v %s", (*seen)[0].URL.Path, err, out)
	}
}

func TestTracesDiff_WhereTwoTracesDiffer(t *testing.T) {
	t.Setenv("AI_TRACE_INSIGHTS", "true")
	seen := fakeK8sService(t, func(r *http.Request) (int, string) { return 200, insightTrace(r.URL.Path) })
	out, err := handleTracesCompare(ctxFor("c1"), map[string]interface{}{"slow_trace_id": insightSlow, "base_trace_id": insightBase, "namespace": "shop"}, bearer())
	if err != nil || len(*seen) != 2 || !strings.HasPrefix((*seen)[0].URL.Path, "/api/v1/namespaces/shop/traces/trace/") {
		t.Fatalf("%v %d %s", err, len(*seen), out)
	}
	m := decode(t, out)
	rows := m["by_difference"].([]interface{})
	first := rows[0].(map[string]interface{})
	if first["service"] != "cart" || first["diff_ms"] != float64(800) {
		t.Fatalf("largest difference first: %s", out)
	}
	only := m["only_in_slow"].([]interface{})
	if len(only) != 1 || !strings.Contains(only[0].(string), "cache") {
		t.Fatalf("only in slow: %s", out)
	}
	if _, err := handleTracesCompare(ctxFor("c1"), map[string]interface{}{"slow_trace_id": insightSlow}, bearer()); err == nil {
		t.Fatal("both ids are required")
	}
}

func TestTraceExceptions_CountsFailedSpansByWhatFailed(t *testing.T) {
	t.Setenv("AI_TRACE_INSIGHTS", "true")
	seen := fakeK8sService(t, func(r *http.Request) (int, string) {
		if strings.HasSuffix(r.URL.Path, "/traces/search") {
			return 200, `{"effectiveQuery":"q","traces":[{"traceId":"` + insightSlow + `"},{"traceId":"` + insightSlow + `"}]}`
		}
		return 200, insightTrace(r.URL.Path)
	})
	out, err := handleTracesSearch(ctxFor("c1"), map[string]interface{}{"traceql": "{ status = error }", "group": "exceptions"}, bearer())
	if err != nil || (*seen)[0].URL.Query().Get("limit") != "20" {
		t.Fatalf("%v %s", err, out)
	}
	m := decode(t, out)
	rows := m["by_count"].([]interface{})
	g := rows[0].(map[string]interface{})
	if m["failed_spans"] != float64(2) || len(rows) != 1 || g["service"] != "db" || g["failure"] != "Timeout" || g["traces"] != float64(1) || g["spans"] != float64(2) {
		t.Fatalf("groups: %s", out)
	}
}

func TestTraceExceptions_OneUnreadableTraceLeavesOnlyItselfOut(t *testing.T) {
	t.Setenv("AI_TRACE_INSIGHTS", "true")
	fakeK8sService(t, func(r *http.Request) (int, string) {
		if strings.HasSuffix(r.URL.Path, "/traces/search") {
			return 200, `{"traces":[{"traceId":"` + insightBase + `"},{"traceId":"` + insightSlow + `"}]}`
		}
		if strings.HasSuffix(r.URL.Path, insightBase) {
			return 500, `{"detail":"boom"}`
		}
		return 200, insightTrace(r.URL.Path)
	})
	out, err := handleTracesSearch(ctxFor("c1"), map[string]interface{}{"traceql": "{ status = error }", "group": "exceptions"}, bearer())
	if err != nil {
		t.Fatal(err)
	}
	m := decode(t, out)
	if m["traces_unread"] != float64(1) || m["traces_read"] != float64(1) || m["failed_spans"] != float64(1) {
		t.Fatalf("one trace left out: %s", out)
	}
}

func TestTraceExceptions_OffGroupIsIgnored(t *testing.T) {
	t.Setenv("AI_TRACE_INSIGHTS", "false")
	fakeK8sService(t, func(r *http.Request) (int, string) { return 200, `{"traces":[]}` })
	out, err := handleTracesSearch(ctxFor("c1"), map[string]interface{}{"traceql": "{}", "group": "exceptions"}, bearer())
	if err != nil || strings.Contains(out, "by_count") {
		t.Fatalf("%v %s", err, out)
	}
}

func TestTraceExceptions_GroupsCarryEarliestAndLatestSpanAndSampleTheLatest(t *testing.T) {
	t.Setenv("AI_TRACE_INSIGHTS", "true")
	failing := func(id, start string) string {
		return `{"total":1,"hidden":0,"errors":1,"spans":[{"spanId":"` + id + `","parentSpanId":"","service":"db","name":"SELECT","kind":"SERVER","status":"ERROR","durationMs":5,"start":"` + start + `","attributes":{"error.type":"Timeout"}}]}`
	}
	fakeK8sService(t, func(r *http.Request) (int, string) {
		switch {
		case strings.HasSuffix(r.URL.Path, "/traces/search"):
			// the later trace is listed second: a sample taken from the list's first would be the earlier one
			return 200, `{"effectiveQuery":"q","traces":[{"traceId":"` + insightBase + `"},{"traceId":"` + insightSlow + `"}]}`
		case strings.HasSuffix(r.URL.Path, insightSlow):
			return 200, failing("a1", "2026-12-10T05:00:00Z")
		}
		return 200, failing("b1", "2026-12-10T01:00:00Z")
	})
	out, err := handleTracesSearch(ctxFor("c1"), map[string]interface{}{"traceql": "{ status = error }", "group": "exceptions"}, bearer())
	if err != nil {
		t.Fatal(err)
	}
	m := decode(t, out)
	g := m["by_count"].([]interface{})[0].(map[string]interface{})
	if g["earliest_span"] != "2026-12-10T01:00:00Z" || g["latest_span"] != "2026-12-10T05:00:00Z" || g["sample_trace_id"] != insightSlow {
		t.Fatalf("group: %s", out)
	}
	note := m["note"].(string)
	for _, want := range []string{"2 of the traces the filter found, which may not be the newest", "not when the failure began or ended; the sample is the trace of latest_span"} {
		if !strings.Contains(note, want) {
			t.Fatalf("note lacks %q: %s", want, note)
		}
	}
}

func TestTraceExceptions_ASpanWithoutAStartTimeGivesNoTimes(t *testing.T) {
	t.Setenv("AI_TRACE_INSIGHTS", "true")
	failing := func(start string) string {
		return `{"total":1,"hidden":0,"errors":1,"spans":[{"spanId":"a","parentSpanId":"","service":"db","name":"SELECT","kind":"SERVER","status":"ERROR","durationMs":5,"start":"` + start + `","attributes":{"error.type":"Timeout"}}]}`
	}
	for _, c := range []struct{ a, b, earliest string }{
		{"1970-01-01T00:00:00Z", "2026-12-10T05:00:00Z", "2026-12-10T05:00:00Z"},
		{"1970-01-01T00:00:00Z", "1970-01-01T00:00:00Z", ""},
	} {
		fakeK8sService(t, func(r *http.Request) (int, string) {
			switch {
			case strings.HasSuffix(r.URL.Path, "/traces/search"):
				return 200, `{"effectiveQuery":"q","traces":[{"traceId":"` + insightSlow + `"},{"traceId":"` + insightBase + `"}]}`
			case strings.HasSuffix(r.URL.Path, insightSlow):
				return 200, failing(c.a)
			}
			return 200, failing(c.b)
		})
		out, err := handleTracesSearch(ctxFor("c1"), map[string]interface{}{"traceql": "{ status = error }", "group": "exceptions"}, bearer())
		if err != nil {
			t.Fatal(err)
		}
		g := decode(t, out)["by_count"].([]interface{})[0].(map[string]interface{})
		got, has := g["earliest_span"]
		if c.earliest == "" && has || c.earliest != "" && got != c.earliest || strings.Contains(out, "1970") {
			t.Fatalf("%+v: %s", c, out)
		}
	}
}

func TestTraceExceptions_NoTraceReadSaysNothingOfFailedSpansInThem(t *testing.T) {
	t.Setenv("AI_TRACE_INSIGHTS", "true")
	fakeK8sService(t, func(r *http.Request) (int, string) {
		if strings.HasSuffix(r.URL.Path, "/traces/search") {
			return 200, `{"effectiveQuery":"q","traces":[{"traceId":"` + insightSlow + `"}]}`
		}
		return 404, `{"error":"gone"}`
	})
	out, err := handleTracesSearch(ctxFor("c1"), map[string]interface{}{"traceql": "{ status = error }", "group": "exceptions"}, bearer())
	if err != nil || strings.Contains(out, "None of the traces read") || decode(t, out)["traces_unread"] != float64(1) {
		t.Fatalf("%v %s", err, out)
	}
}

// A trace cut at the span cap, or given in part by the store, says nothing of a call it was not read to hold.
func TestTracesDiff_ATraceReadInPartClaimsNoAbsentCall(t *testing.T) {
	t.Setenv("AI_TRACE_INSIGHTS", "true")
	for name, flags := range map[string]string{
		"cut":     `"total":1200,"hidden":0,"truncated":true`,
		"partial": `"total":1,"hidden":0,"partial":true`,
	} {
		t.Run(name, func(t *testing.T) {
			fakeK8sService(t, func(r *http.Request) (int, string) {
				if strings.HasSuffix(r.URL.Path, insightSlow) {
					return 200, `{` + flags + `,"spans":[{"spanId":"s1","service":"cart","name":"GET /cart","durationMs":900}]}`
				}
				return 200, insightTrace(r.URL.Path)
			})
			out, err := handleTracesCompare(ctxFor("c1"), map[string]interface{}{"slow_trace_id": insightSlow, "base_trace_id": insightBase}, bearer())
			if err != nil {
				t.Fatal(err)
			}
			m := decode(t, out)
			if m["only_in_base"] != nil || m["incomplete"].(map[string]interface{})["slow"] == nil {
				t.Fatalf("an absent call is claimed: %s", out)
			}
			for _, r := range m["by_difference"].([]interface{}) {
				row := r.(map[string]interface{})
				if row["service"] == "db" && (row["slow_spans"] != nil || row["diff_ms"] != nil || row["base_ms"] != float64(50)) {
					t.Fatalf("the unread side has figures: %s", out)
				}
			}
		})
	}
}

// A trace the store gave only part of may hold the failed span: the answer does not say none of them does.
func TestTraceExceptions_ATraceReadInPartIsNotSaidToHoldNoFailedSpan(t *testing.T) {
	t.Setenv("AI_TRACE_INSIGHTS", "true")
	fakeK8sService(t, func(r *http.Request) (int, string) {
		if strings.HasSuffix(r.URL.Path, "/traces/search") {
			return 200, `{"traces":[{"traceId":"` + insightSlow + `"}]}`
		}
		return 200, `{"total":1,"partial":true,"spans":[{"spanId":"s1","service":"cart","name":"GET /cart","status":"OK"}]}`
	})
	out, err := handleTracesSearch(ctxFor("c1"), map[string]interface{}{"traceql": "{}", "group": "exceptions"}, bearer())
	if err != nil || strings.Contains(out, "None of the traces read") || !strings.Contains(out, "read only in part") {
		t.Fatalf("%v %s", err, out)
	}
}

// Spans of another namespace do not take the comparison of what is shown away: hidden says they are not shown.
func TestTracesDiff_SpansNotShownKeepTheComparison(t *testing.T) {
	t.Setenv("AI_TRACE_INSIGHTS", "true")
	fakeK8sService(t, func(r *http.Request) (int, string) {
		if strings.HasSuffix(r.URL.Path, insightSlow) {
			return 200, `{"total":2,"hidden":1,"spans":[{"spanId":"s1","service":"cart","name":"GET /cart","durationMs":900}]}`
		}
		return 200, insightTrace(r.URL.Path)
	})
	out, err := handleTracesCompare(ctxFor("c1"), map[string]interface{}{"slow_trace_id": insightSlow, "base_trace_id": insightBase, "namespace": "shop"}, bearer())
	if err != nil {
		t.Fatal(err)
	}
	m := decode(t, out)
	only, _ := m["only_in_base"].([]interface{})
	if len(only) != 1 || m["incomplete"] != nil || m["hidden"].(map[string]interface{})["slow"] != float64(1) || !strings.Contains(m["note"].(string), "is not shown") {
		t.Fatalf("%s", out)
	}
}

// The base trace read in part: what only the slow one was read to hold is not claimed, its row has no base figures, and
// the answer says how to read it.
func TestTracesDiff_ABaseReadInPartClaimsNoAbsentCall(t *testing.T) {
	t.Setenv("AI_TRACE_INSIGHTS", "true")
	fakeK8sService(t, func(r *http.Request) (int, string) {
		if strings.HasSuffix(r.URL.Path, insightBase) {
			return 200, `{"total":900,"truncated":true,"spans":[{"spanId":"b1","service":"cart","name":"GET /cart","durationMs":100}]}`
		}
		return 200, insightTrace(r.URL.Path)
	})
	out, err := handleTracesCompare(ctxFor("c1"), map[string]interface{}{"slow_trace_id": insightSlow, "base_trace_id": insightBase}, bearer())
	if err != nil {
		t.Fatal(err)
	}
	m := decode(t, out)
	note, _ := m["incomplete_note"].(string)
	if m["only_in_slow"] != nil || !strings.Contains(note, "do not say the call is absent") || m["incomplete"].(map[string]interface{})["base"] == nil {
		t.Fatalf("%s", out)
	}
	for _, r := range m["by_difference"].([]interface{}) {
		row := r.(map[string]interface{})
		if _, has := row["base_ms"]; row["service"] == "db" && (has || row["diff_ms"] != nil || row["slow_ms"] != float64(800)) {
			t.Fatalf("the unread side has figures: %s", out)
		}
	}
}

// A trace with spans of another namespace may hold the failed span there.
func TestTraceExceptions_ATraceWithSpansNotShownIsNotSaidToHoldNoFailedSpan(t *testing.T) {
	t.Setenv("AI_TRACE_INSIGHTS", "true")
	fakeK8sService(t, func(r *http.Request) (int, string) {
		if strings.HasSuffix(r.URL.Path, "/traces/search") {
			return 200, `{"traces":[{"traceId":"` + insightSlow + `"}]}`
		}
		return 200, `{"total":4,"hidden":3,"spans":[{"spanId":"s1","service":"cart","name":"GET /cart","status":"OK"}]}`
	})
	out, err := handleTracesSearch(ctxFor("c1"), map[string]interface{}{"traceql": "{}", "group": "exceptions", "namespace": "shop"}, bearer())
	if err != nil || strings.Contains(out, "None of the traces read") || !strings.Contains(out, "read only in part") {
		t.Fatalf("%v %s", err, out)
	}
}
