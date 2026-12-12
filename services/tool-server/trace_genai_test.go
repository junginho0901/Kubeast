package main

import (
	"net/http"
	"os"
	"path/filepath"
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
	`"gen_ai.tool.call.arguments":"` + genAISecret + `","gen_ai.tool.call.result":"` + genAISecret + `","http.method":"GET",` +
	`"gen_ai.memory.query.text":"` + genAISecret + `","gen_ai.memory.records":"` + genAISecret + `","gen_ai.evaluation.explanation":"` + genAISecret + `","gen_ai.prompt.variables":"` + genAISecret + `",` +
	`"gen_ai.output.type":"json","gen_ai.prompt.version":"v7","gen_ai.prompt.0.role":"user",` +
	`"input.value":"` + genAISecret + `","output.value":"` + genAISecret + `","input.mime_type":"text/plain","llm.model_name":"oi-model","llm.token_count.prompt":"5",` +
	`"llm.input_messages.0.message.content":"` + genAISecret + `","llm.input_messages.0.message.role":"user",` +
	`"llm.output_messages.0.message.contents.0.message_content.text":"` + genAISecret + `","llm.prompts.0.prompt.text":"` + genAISecret + `",` +
	`"retrieval.documents.0.document.content":"` + genAISecret + `","retrieval.documents.0.document.id":"doc-1",` +
	`"traceloop.entity.input":"` + genAISecret + `","traceloop.entity.output":"` + genAISecret + `","traceloop.entity.name":"flow-1","traceloop.prompt.template_variables":"` + genAISecret + `"},` +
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
		if tag := r.URL.Query().Get("tag"); genAIContentKey(tag) {
			return 200, `{"tag":"` + tag + `","values":["` + genAISecret + `","` + genAISecret + ` 2"]}`
		}
		return 200, `{"tag":"` + r.URL.Query().Get("tag") + `","values":["gpt-x"]}`
	case strings.HasSuffix(p, "/traces/metrics"):
		return 200, `{"series":[{"metric":{"span.gen_ai.input.messages":"` + genAISecret + `","span.gen_ai.memory.records":"` + genAISecret + `","span.input.value":"` + genAISecret + `","gen_ai.output.type":"json","gen_ai.request.model":"gpt-x"},"points":[{"t":1,"v":2}]}]}`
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
		"traces_search":  {"gpt-x", "gen_ai.usage.input_tokens", "greeting", genAIRedacted, "boom", "oi-model", "llm.token_count.prompt", "gen_ai.output.type", `"v7"`, "doc-1", "flow-1", "input.mime_type", "message.role"},
		"traces_get":     {"gpt-x", "gen_ai.usage.input_tokens", "greeting", genAIRedacted, "boom", "oi-model", "llm.token_count.prompt", "gen_ai.output.type", `"v7"`, "doc-1", "flow-1", "input.mime_type", "message.role"},
		"traces_tags":    {genAIRedacted},
		"traces_metrics": {"gen_ai.request.model", genAIRedacted, "gen_ai.output.type", `"json"`},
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
		"gen_ai.system_instructions", "gen_ai.tool.call.arguments", "gen_ai.memory.query.text", "gen_ai.memory.records", "gen_ai.evaluation.explanation", "gen_ai.prompt.variables",
		"input.value", "output.value", "llm.prompts.0.prompt.text", "llm.input_messages.0.message.content", "llm.output_messages.1.message.contents.0.message_content.text",
		"llm.input_messages.0.message.tool_calls.0.tool_call.function.arguments", "retrieval.documents.2.document.content", "embedding.embeddings.0.embedding.text", "reranker.query", "llm.prompt_template.variables",
		"traceloop.entity.input", "traceloop.entity.output", "gen_ai.task.input", "mcp.request.argument", "gen_ai.input.messages.0.parts.0.content", "gen_ai.tool.call.result", "gen_ai.tool.definitions", "span.gen_ai.input.messages", ".gen_ai.prompt", "GEN_AI.PROMPT.0.content"} {
		if !genAIContentKey(k) {
			t.Errorf("%s is content", k)
		}
	}
	for _, k := range []string{"gen_ai.request.model", "gen_ai.response.model", "gen_ai.usage.input_tokens", "gen_ai.usage.output_tokens", "gen_ai.operation.name",
		"gen_ai.provider.name", "gen_ai.prompt.name", "gen_ai.prompt.version", "gen_ai.output.type", "gen_ai.prompt.0.role", "gen_ai.completion.0.finish_reason",
		"input.mime_type", "output.mime_type", "llm.model_name", "llm.token_count.prompt", "llm.input_messages.0.message.role", "llm.input_messages.0.message.tool_calls.0.tool_call.function.name", "retrieval.documents.0.document.id", "traceloop.entity.name", "traceloop.prompt.version", "gen_ai.task.name", "gen_ai.tool.name", "gen_ai.tool.call.id", "http.method", "gen_ai.response.finish_reasons"} {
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

// Each content key, one by one, as a tag's values, a series label and a span attribute.
func TestGenAIEveryContentKeyIsRedactedInEachShape(t *testing.T) {
	for _, k := range []string{"gen_ai.memory.query.text", "gen_ai.memory.records", "gen_ai.evaluation.explanation", "gen_ai.prompt.variables",
		"input.value", "output.value", "llm.prompts.0.prompt.text", "llm.input_messages.0.message.content", "traceloop.entity.input", "traceloop.entity.output"} {
		for _, shape := range []string{
			`{"tag":"span.` + k + `","values":["` + genAISecret + `"]}`,
			`{"series":[{"metric":{"span.` + k + `":"` + genAISecret + `","gen_ai.request.model":"m"}}]}`,
			`{"spans":[{"attributes":{"` + k + `":"` + genAISecret + `","gen_ai.usage.input_tokens":"3"}}]}`,
		} {
			out := string(redactGenAIBody([]byte(shape)))
			if strings.Contains(out, genAISecret) {
				t.Errorf("%s: content stays in %s", k, out)
			}
			if !strings.Contains(out, genAIRedacted) {
				t.Errorf("%s: no mark in %s", k, out)
			}
		}
	}
}

// The trace store is read through tracesGet and nowhere else: a source that names a /traces path outside a tracesGet call,
// or reads a trace path through k8sServiceGet itself, would skip the filter.
func TestTraceStoreIsReadOnlyThroughTracesGet(t *testing.T) {
	files, err := filepath.Glob("*.go")
	if err != nil || len(files) == 0 {
		t.Fatal(err)
	}
	for _, f := range files {
		if strings.HasSuffix(f, "_test.go") {
			continue
		}
		src, _ := os.ReadFile(f)
		for i, line := range strings.Split(string(src), "\n") {
			code := line
			if c := strings.Index(code, "//"); c >= 0 && !strings.Contains(code[:c], `"`) {
				code = code[:c]
			}
			if strings.Contains(code, `"/traces`) && !strings.Contains(code, "tracesGet(") {
				t.Errorf("%s:%d names a trace path outside tracesGet: %s", f, i+1, strings.TrimSpace(line))
			}
			if strings.Contains(code, "k8sServiceGet") && strings.Contains(strings.ToLower(code), "trace") && f != "handlers_traces.go" {
				t.Errorf("%s:%d reads traces through k8sServiceGet: %s", f, i+1, strings.TrimSpace(line))
			}
		}
	}
}
