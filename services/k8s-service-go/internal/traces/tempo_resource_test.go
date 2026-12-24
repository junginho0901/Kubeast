package traces

import (
	"encoding/json"
	"strings"
	"testing"
)

const resourceHead = `{"trace":{"resourceSpans":[{"resource":{"attributes":[{"key":"service.name","value":{"stringValue":"web"}},{"key":"k8s.cluster.name","value":{"stringValue":"demo"}},{"key":"host.name","value":{"stringValue":"h-1"}},{"key":"k8s.node.name","value":{"stringValue":"n-1"}},{"key":"k8s.container.name","value":{"stringValue":"app"}},{"key":"process.command_line","value":{"stringValue":"secret --flag"}}]},"scopeSpans":[{"spans":[`
const resourceSpan = `{"spanId":"AKGhoaGhoQE=","name":"a","kind":"SPAN_KIND_SERVER","startTimeUnixNano":"1796690400000000000","endTimeUnixNano":"1796690400900000000","attributes":[],"status":{}}]}]}]}}`

// A span carries the three resource values the waterfall colours by, and no other resource attribute.
func TestTempoSpanCarriesHostNodeContainer(t *testing.T) {
	res := tempoTraceOf(t, resourceHead+resourceSpan)
	if len(res.Spans) != 1 {
		t.Fatalf("%+v", res.Spans)
	}
	s := res.Spans[0]
	if s.Host != "h-1" || s.Node != "n-1" || s.Container != "app" {
		t.Errorf("host %q node %q container %q", s.Host, s.Node, s.Container)
	}
	out, _ := json.Marshal(s)
	if strings.Contains(string(out), "secret") || len(s.Attributes) != 0 {
		t.Errorf("no other resource attribute is sent: %s", out)
	}
}

// A long resource value is held to resourceValueMax bytes, and a span of a resource without them leaves the fields out.
func TestTempoResourceValuesAreHeldAndOptional(t *testing.T) {
	long := strings.Repeat("h", 4096)
	res := tempoTraceOf(t, strings.Replace(resourceHead, `"h-1"`, `"`+long+`"`, 1)+resourceSpan)
	if got := len(res.Spans[0].Host); got != resourceValueMax {
		t.Errorf("host held to %d bytes, got %d", resourceValueMax, got)
	}
	bare := `{"trace":{"resourceSpans":[{"resource":{"attributes":[{"key":"service.name","value":{"stringValue":"web"}},{"key":"k8s.cluster.name","value":{"stringValue":"demo"}}]},"scopeSpans":[{"spans":[`
	out, _ := json.Marshal(tempoTraceOf(t, bare+resourceSpan).Spans[0])
	if strings.Contains(string(out), `"host"`) || strings.Contains(string(out), `"node"`) || strings.Contains(string(out), `"container"`) {
		t.Errorf("fields left out when the resource has none: %s", out)
	}
}
