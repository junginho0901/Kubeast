// What a model was asked and what it answered (GenAI spans: the prompt, the answer, the messages, the system
// instructions, the tool arguments and results) never reaches the AI. Every trace-store answer passes redactGenAI in
// tracesGet, the one place the trace tools read from, so the five traces_* tools and the trace insights share it.
// The model name, the operation, the token counts and the times stay. A removed value becomes genAIRedacted, so the
// AI knows there was content. Always on, no switch.
//
// Keys: OpenTelemetry GenAI semantic conventions v1.41.0
//   https://opentelemetry.io/docs/specs/semconv/registry/attributes/gen-ai/
//   https://github.com/open-telemetry/semantic-conventions-genai (the conventions moved there)
// Events (gen_ai.*.message, gen_ai.choice): semantic-conventions v1.36.0 docs/gen-ai/gen-ai-events.md
//   https://github.com/open-telemetry/semantic-conventions/blob/v1.36.0/docs/gen-ai/gen-ai-events.md

package main

import (
	"bytes"
	"encoding/json"
	"strings"
)

const genAIRedacted = "[redacted: gen_ai content]"

// genAIContentKeys are attribute keys (also as a prefix: gen_ai.prompt.0.content) that hold content.
var genAIContentKeys = []string{
	// current
	"gen_ai.input.messages", "gen_ai.output.messages", "gen_ai.system_instructions", "gen_ai.tool.definitions",
	"gen_ai.tool.call.arguments", "gen_ai.tool.call.result", "gen_ai.retrieval.query.text", "gen_ai.retrieval.documents",
	// older (deprecated) and earlier drafts
	"gen_ai.prompt", "gen_ai.completion", "gen_ai.request.messages", "gen_ai.response.messages",
	"gen_ai.input.", "gen_ai.output.",
}

// genAINotContent are keys under those names that only name something.
var genAINotContent = []string{"gen_ai.prompt.name"}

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
	for _, p := range genAIContentKeys {
		if strings.HasSuffix(p, ".") {
			if strings.HasPrefix(k, p) {
				return true
			}
		} else if k == p || strings.HasPrefix(k, p+".") || strings.HasPrefix(k, p+"[") || strings.HasPrefix(k, p+"_") {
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
