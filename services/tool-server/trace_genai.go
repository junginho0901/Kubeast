// What a model was asked and what it answered (GenAI spans: the prompt, the answer, the messages, the system
// instructions, the tool arguments and results) never reaches the AI. Every trace-store answer passes redactGenAI in
// tracesGet, the one place the trace tools read from, so the five traces_* tools and the trace insights share it.
// The model name, the operation, the token counts and the times stay. A removed value becomes genAIRedacted, so the
// AI knows there was content. Always on, no switch.
//
// Keys, by what each project's own documentation says holds content:
//   OpenTelemetry GenAI conventions v0.1.0 (2026-11-21), docs/registry/attributes/gen-ai.md
//   https://github.com/open-telemetry/semantic-conventions-genai/blob/v0.1.0/docs/registry/attributes/gen-ai.md
//   (earlier home https://opentelemetry.io/docs/specs/semconv/registry/attributes/gen-ai/, v1.41.0)
//   OpenInference https://openinf.dev/spec/attributes/semantic-conventions.html
//   OpenLLMetry (Traceloop) packages/opentelemetry-semantic-conventions-ai/opentelemetry/semconv_ai/__init__.py (main, 2026-12-11)
// Events (gen_ai.*.message, gen_ai.choice): semantic-conventions v1.36.0 docs/gen-ai/gen-ai-events.md
//   https://github.com/open-telemetry/semantic-conventions/blob/v1.36.0/docs/gen-ai/gen-ai-events.md
// GenAI events sent as log records are not read here: only the trace tools are covered.

package main

import (
	"bytes"
	"encoding/json"
	"strings"
)

const genAIRedacted = "[redacted: gen_ai content]"

// genAIContentKeys are attribute keys (also as a prefix: gen_ai.prompt.0.content) that hold content. A key ending in
// _ref (an address of stored content) is held back too, on purpose: it can be a signed address.
var genAIContentKeys = []string{
	// OpenTelemetry GenAI v0.1.0
	"gen_ai.input.messages", "gen_ai.output.messages", "gen_ai.system_instructions", "gen_ai.tool.definitions",
	"gen_ai.tool.call.arguments", "gen_ai.tool.call.result", "gen_ai.retrieval.query.text", "gen_ai.retrieval.documents",
	"gen_ai.memory.query.text", "gen_ai.memory.records", "gen_ai.evaluation.explanation", "gen_ai.prompt.variables",
	// older (deprecated) and earlier drafts, and OpenLLMetry's gen_ai.prompt.N.* and gen_ai.completion.N.*
	"gen_ai.prompt", "gen_ai.completion", "gen_ai.request.messages", "gen_ai.response.messages",
	// OpenLLMetry
	"traceloop.entity.input", "traceloop.entity.output", "traceloop.prompt.template", "traceloop.prompt.template_variables",
	"gen_ai.task.input", "gen_ai.task.output", "mcp.request.argument", "mcp.response.value",
	// OpenInference
	"input.value", "output.value", "llm.prompts", "llm.choices", "llm.prompt_template.template", "llm.prompt_template.variables",
	"llm.function_call", "tool.parameters", "document.content", "embedding.text", "reranker.query",
}

// genAINotContent are keys under those names that only name something.
var genAINotContent = []string{"gen_ai.prompt.name", "gen_ai.prompt.version", "gen_ai.output.type"}

// genAIMessageRoots hold message lists whose leaves are mixed (OpenInference: llm.input_messages.0.message.role stays,
// llm.input_messages.0.message.content goes; OpenLLMetry: gen_ai.prompt.0.role stays, gen_ai.prompt.0.content goes).
var genAIMessageRoots = []string{"llm.input_messages.", "llm.output_messages."}
var genAIMessageMeta = []string{".role", ".finish_reason"}

// genAIMessageContent are the leaves of those lists that hold content.
var genAIMessageContent = []string{".message.content", ".message.contents", "message_content.", "function_call_arguments_json", "function.arguments"}

// genAIContentEvents carry the content in their body or attributes.
var genAIContentEvents = []string{
	"gen_ai.system.message", "gen_ai.user.message", "gen_ai.assistant.message", "gen_ai.tool.message", "gen_ai.choice",
	"gen_ai.content.prompt", "gen_ai.content.completion", "gen_ai.client.inference.operation.details",
}

var genAIEventContentFields = []string{"body", "content", "attributes", "message", "fields", "tool_calls"}

var genAIScopes = []string{"span.", "resource.", "event.", "link.", "instrumentation.", "scope."}

func genAIContentKey(key string) bool {
	k := strings.TrimPrefix(strings.ToLower(strings.TrimSpace(key)), ".")
	for _, s := range genAIScopes {
		if strings.HasPrefix(k, s) {
			k = k[len(s):]
			break
		}
	}
	for _, n := range genAINotContent {
		if k == n {
			return false
		}
	}
	for _, r := range genAIMessageRoots {
		if strings.HasPrefix(k, r) {
			for _, c := range genAIMessageContent {
				if strings.Contains(k, c) {
					return true
				}
			}
			return false
		}
	}
	for _, x := range genAIContentSuffixes {
		if strings.HasSuffix(k, x) {
			return true
		}
	}
	for _, p := range genAIContentKeys {
		if k == p || strings.HasPrefix(k, p+".") || strings.HasPrefix(k, p+"[") || strings.HasPrefix(k, p+"_") {
			if (p == "gen_ai.prompt" || p == "gen_ai.completion") && genAIMetaLeaf(k) {
				return false
			}
			return true
		}
	}
	return false
}

// genAIContentSuffixes are OpenInference leaves under a numbered list (retrieval.documents.0.document.content).
var genAIContentSuffixes = []string{".document.content", ".embedding.text", ".message.content", ".tool.parameters", ".tool.json_schema",
	".message_content.text", ".prompt.text", ".completion.text", ".tool_call.function.arguments", ".message.function_call_arguments_json"}

func genAIMetaLeaf(k string) bool {
	for _, m := range genAIMessageMeta {
		if strings.HasSuffix(k, m) {
			return true
		}
	}
	return false
}

func genAIContentEvent(name string) bool {
	n := strings.ToLower(strings.TrimSpace(name))
	for _, e := range genAIContentEvents {
		if n == e {
			return true
		}
	}
	return false
}

// redactGenAI replaces the content in v (any decoded JSON) with genAIRedacted and says how many values it replaced.
func redactGenAI(v interface{}) int {
	n := 0
	switch x := v.(type) {
	case []interface{}:
		for _, e := range x {
			n += redactGenAI(e)
		}
	case map[string]interface{}:
		// an attribute list: {"key": "gen_ai.prompt", "value": ...}
		if k, ok := x["key"].(string); ok && genAIContentKey(k) {
			for _, f := range []string{"value", "stringValue", "values"} {
				if _, has := x[f]; has {
					x[f] = genAIRedacted
					n++
				}
			}
		}
		// an event of content
		for _, f := range []string{"name", "eventName", "event"} {
			if s, ok := x[f].(string); ok && genAIContentEvent(s) {
				for _, c := range genAIEventContentFields {
					if _, has := x[c]; has {
						x[c] = genAIRedacted
						n++
					}
				}
			}
		}
		// the values of a content attribute (traces_tags with tag=...)
		if t, ok := x["tag"].(string); ok && genAIContentKey(t) {
			if vals, ok := x["values"].([]interface{}); ok && len(vals) > 0 {
				x["values"] = []interface{}{genAIRedacted}
				n++
			}
		}
		for k, e := range x {
			if genAIContentKey(k) {
				if s, isStr := e.(string); !isStr || s != genAIRedacted {
					x[k] = genAIRedacted
					n++
				}
				continue
			}
			n += redactGenAI(e)
		}
	}
	return n
}

// redactGenAIBody is a trace-store reply without the content. A reply that is not JSON is returned as it came.
func redactGenAIBody(body []byte) []byte {
	var v interface{}
	dec := json.NewDecoder(bytes.NewReader(body))
	dec.UseNumber()
	if err := dec.Decode(&v); err != nil {
		return body
	}
	if redactGenAI(v) == 0 {
		return body
	}
	out, err := json.Marshal(v)
	if err != nil {
		return body
	}
	return out
}
