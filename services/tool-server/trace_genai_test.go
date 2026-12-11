package main

import (
	"net/http"
	"sort"
	"strings"
	"testing"
)

const genAISecret = "SECRET-TEXT-9d1"

// A span as the trace store gives it: content under the old and the new keys, an event, and the meta that stays.
const genAISpan = `{"spanId":"a1","name":"chat gpt","durationMs":40,"attributes":{` +
	`"gen_ai.request.model":"gpt-x","gen_ai.usage.input_tokens":"12","gen_ai.operation.name":"chat","gen_ai.prompt.name":"greeting",` +
	`"gen_ai.prompt.0.content":"` + genAISecret + `","gen_ai.completion.0.content":"` + genAISecret + `",` +
	`"gen_ai.input.messages":"` + genAISecret + `","gen_ai.output.messages":"` + genAISecret + `","gen_ai.system_instructions":"` + genAISecret + `",` +
	`"gen_ai.tool.call.arguments":"` + genAISecret + `","gen_ai.tool.call.result":"` + genAISecret + `","http.method":"GET"},` +
	`"events":[{"name":"gen_ai.user.message","body":{"content":"` + genAISecret + `"}},{"name":"exception","attributes":{"message":"boom"}}]}`

// the answer of the trace store for each path, with content in it
func genAIStore(r *http.Request) (int, string) {
	p := r.URL.Path
	switch {
	case strings.HasSuffix(p, "/traces/search"):
		return 200, `{"effectiveQuery":"{}","traces":[{"traceId":"t1","spans":[` + genAISpan + `]}]}`
	case strings.Contains(p, "/traces/trace/"):
		return 200, `{"total":1,"hidden":0,"errors":0,"spans":[` + genAISpan + `]}`
	case strings.HasSuffix(p, "/traces/tags"):
		if r.URL.Query().Get("tag") == "span.gen_ai.prompt.0.content" {
			return 200, `{"tag":"span.gen_ai.prompt.0.content","values":["` + genAISecret + `","` + genAISecret + ` 2"]}`
		}
		return 200, `{"tag":"` + r.URL.Query().Get("tag") + `","values":["gpt-x"]}`
	case strings.HasSuffix(p, "/traces/metrics"):
		return 200, `{"series":[{"metric":{"span.gen_ai.input.messages":"` + genAISecret + `","gen_ai.request.model":"gpt-x"},"points":[{"t":1,"v":2}]}]}`
	case strings.HasSuffix(p, "/traces/compare"):
		return 200, `{"traces":1,"p50Ms":40,"slowest":[{"traceId":"t1","durationMs":40,"spans":[` + genAISpan + `]}],"fastest":[],"typical":[]}`
	}
	return 404, `{}`
}

// every tool that reads traces, with arguments that reach the store
var genAITraceTools = map[string]struct {
	args map[string]interface{}
	env  map[string]string
}{
	"traces_search":  {args: map[string]interface{}{"traceql": "{ status = error }"}},
	"traces_get":     {args: map[string]interface{}{"trace_id": "4bf92f3577b34da6a3ce929d0e0e4736"}},
	"traces_tags":    {args: map[string]interface{}{"tag": "span.gen_ai.prompt.0.content"}},
	"traces_metrics": {args: map[string]interface{}{"traceql": "{ } | rate() by (span.gen_ai.input.messages)"}},
	"traces_compare": {args: map[string]interface{}{"traceql": "{ kind = server }"}},
}

func genAIMustHold(t *testing.T, name, out string, meta ...string) {
	t.Helper()
	if strings.Contains(out, genAISecret) {
		t.Errorf("%s: content reached the answer: %s", name, out)
	}
	for _, m := range meta {
		if !strings.Contains(out, m) {
			t.Errorf("%s: %q is gone from %s", name, m, out)
		}
	}
}

func TestGenAIContentNeverReachesATraceTool(t *testing.T) {
	registry := buildToolRegistry()
	var names []string
	for n := range registry {
		if strings.Contains(n, "trace") {
			names = append(names, n)
		}
	}
	sort.Strings(names)
	for _, n := range names {
		if _, ok := genAITraceTools[n]; !ok {
			t.Fatalf("%s reads traces but this test does not run it: add it to genAITraceTools (and to the redaction in tracesGet)", n)
		}
	}
	if len(names) != len(genAITraceTools) {
		t.Fatalf("registered %v, tested %d", names, len(genAITraceTools))
	}
	metas := map[string][]string{
		"traces_search":  {"gpt-x", "gen_ai.usage.input_tokens", "greeting", genAIRedacted, "boom"},
		"traces_get":     {"gpt-x", "gen_ai.usage.input_tokens", "greeting", genAIRedacted, "boom"},
		"traces_tags":    {genAIRedacted},
		"traces_metrics": {"gen_ai.request.model", genAIRedacted},
		"traces_compare": {"gpt-x", genAIRedacted},
	}
	for _, n := range names {
		fakeK8sService(t, genAIStore)
		out, err := registry[n].Handler(ctxFor("c1"), genAITraceTools[n].args, bearer())
		if err != nil {
			t.Fatalf("%s: %v", n, err)
		}
		genAIMustHold(t, n, out, metas[n]...)
	}
}

func TestGenAIContentNeverReachesTheTraceInsightsOrTheSpanTable(t *testing.T) {
	t.Setenv("AI_TRACE_INSIGHTS", "true")
	t.Setenv("AI_TRACE_SPAN_TABLE", "true")
	t.Setenv("AI_EDGE_GAP", "true")
	fakeK8sService(t, genAIStore)
	for name, args := range map[string]map[string]interface{}{
		"exceptions": {"traceql": "{ status = error }", "group": "exceptions"},
		"get-table":  {"trace_id": "4bf92f3577b34da6a3ce929d0e0e4736"},
	} {
		h := handleTracesSearch
		if name == "get-table" {
			h = handleTracesGet
		}
		out, err := h(ctxFor("c1"), args, bearer())
		if err != nil {
			t.Fatalf("%s: %v", name, err)
		}
		genAIMustHold(t, name, out)
	}
	out, err := handleTracesCompare(ctxFor("c1"), map[string]interface{}{"slow_trace_id": "4bf92f3577b34da6a3ce929d0e0e4736", "base_trace_id": "4bf92f3577b34da6a3ce929d0e0e4737"}, bearer())
	if err != nil {
		t.Fatal(err)
	}
	genAIMustHold(t, "diff", out)
}

func TestGenAIKeys(t *testing.T) {
	for _, k := range []string{"gen_ai.prompt", "gen_ai.prompt.0.content", "gen_ai.completion.1.content", "gen_ai.input.messages", "gen_ai.output.messages",
		"gen_ai.system_instructions", "gen_ai.tool.call.arguments", "gen_ai.tool.call.result", "gen_ai.tool.definitions", "span.gen_ai.input.messages", ".gen_ai.prompt", "GEN_AI.PROMPT.0.content"} {
		if !genAIContentKey(k) {
			t.Errorf("%s is content", k)
		}
	}
	for _, k := range []string{"gen_ai.request.model", "gen_ai.response.model", "gen_ai.usage.input_tokens", "gen_ai.usage.output_tokens", "gen_ai.operation.name",
		"gen_ai.provider.name", "gen_ai.prompt.name", "gen_ai.tool.name", "gen_ai.tool.call.id", "http.method", "gen_ai.response.finish_reasons"} {
		if genAIContentKey(k) {
			t.Errorf("%s is not content", k)
		}
	}
}

func TestRedactGenAIBodyLeavesWhatHasNoContentAsItCame(t *testing.T) {
	in := []byte(`{"a": 1,  "b":[{"c":"d"}]}`)
	if got := redactGenAIBody(in); string(got) != string(in) {
		t.Errorf("changed: %s", got)
	}
	if got := redactGenAIBody([]byte("not json")); string(got) != "not json" {
		t.Errorf("changed: %s", got)
	}
}

func TestRedactGenAIAttributeList(t *testing.T) {
	out := string(redactGenAIBody([]byte(`{"tags":[{"key":"gen_ai.completion","value":"` + genAISecret + `"},{"key":"gen_ai.request.model","value":"m"}]}`)))
	if strings.Contains(out, genAISecret) || !strings.Contains(out, `"m"`) || !strings.Contains(out, genAIRedacted) {
		t.Errorf("%s", out)
	}
}
