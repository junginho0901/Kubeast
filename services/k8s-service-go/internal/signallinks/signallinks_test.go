package signallinks

import (
	"encoding/json"
	"strings"
	"testing"
)

var consoleRules = Rules{
	TraceIDLabels: []string{"trace_id"}, TraceIDPattern: `trace_id=(\w+)`, TraceURL: "https://tempo.example.com/trace/{{traceId}}",
	NamespaceLabel: "k8s_namespace_name", PodLabel: "k8s_pod_name",
}

// Unset, empty and off are off for every cluster, and the links say only the mode.
func TestOffIsTheDefaultAndSaysNothingMore(t *testing.T) {
	for _, raw := range []string{"", "  ", `{}`, `{"mode":"off"}`} {
		c, err := Parse(raw)
		if err != nil || c.Set() {
			t.Fatalf("%q: %+v %v", raw, c, err)
		}
		b, _ := json.Marshal(c.For("any", Auto{Rules: consoleRules}, Stores{}))
		if string(b) != `{"mode":"off"}` {
			t.Fatalf("%q: %s", raw, b)
		}
	}
}

// A value the server cannot hold to the rules is off, with the reason.
func TestAValueThatBreaksTheRulesIsOff(t *testing.T) {
	for raw, words := range map[string]string{
		`{"mode":"on"}`:                                                 "off, manual or auto",
		`{"clusters":{"a":"always"}}`:                                   "cluster a",
		`{"kinds":{"spanToLog":false}}`:                                 "not a kind",
		`{"kinds":{"spanToLogs":"no"}}`:                                 "SIGNAL_LINKS",
		`{"mode":"manual","manual":{"podLabel":"k8s-pod"}}`:             "not a label name",
		`{"mode":"manual","manual":{"traceIdPattern":"("}}`:             "traceIdPattern",
		`{"mode":"manual","manual":{"traceIdPattern":"\\w+"}}`:          "capture group",
		`{"mode":"manual","manual":{"traceUrl":"javascript:alert(1)"}}`: "http(s)",
		// the console's placeholder only, and never in the host: the ID names no place a link goes
		`{"mode":"manual","manual":{"traceUrl":"https://tempo.example.com/trace/{traceId}"}}`: "{{traceId}} after its host",
		`{"mode":"manual","manual":{"traceUrl":"https://{{traceId}}.example.com/"}}`:          "{{traceId}} after its host",
		`{"mode":"manual","manual":{"traceUrl":"https://tempo.example.com{{traceId}}/x"}}`:    "{{traceId}} after its host",
		`{"mode":"manual","manual":{"traceUrl":"https://tempo.example.com/trace"}}`:           "{{traceId}} after its host",
		`{"mode":`: "SIGNAL_LINKS",
	} {
		c, err := Parse(raw)
		if err == nil || !strings.Contains(err.Error(), words) || c.Set() {
			t.Errorf("%s: %+v %v, want an error with %q", raw, c, err, words)
		}
	}
}

// auto takes the console's rules with each manual part written laid over them; manual takes its own only; a kind
// named false is off for every cluster, and a link missing a part says which and where it is set.
func TestTheModesAndKinds(t *testing.T) {
	c, err := Parse(`{"mode":"auto","clusters":{"m":"manual","o":"off"},"manual":{"podLabel":"pod","traceUrl":"https://jaeger.example.com/trace?id={{traceId}}"}}`)
	if err != nil || !c.Set() {
		t.Fatal(err)
	}
	auto := c.For("x", Auto{Rules: consoleRules}, Stores{})
	if auto.Mode != ModeAuto || !auto.LogToTrace.On || auto.LogToTrace.URL != "https://jaeger.example.com/trace?id={{traceId}}" || auto.LogToTrace.Pattern != consoleRules.TraceIDPattern ||
		!auto.LogToPod.On || auto.LogToPod.PodLabel != "pod" || auto.LogToPod.NamespaceLabel != "k8s_namespace_name" {
		t.Fatalf("auto: %+v %+v %+v", auto, auto.LogToTrace, auto.LogToPod)
	}
	// an on trace link says the word the ID takes the place of and what an ID is, the console's rule
	if auto.LogToTrace.Placeholder != "{{traceId}}" || auto.LogToTrace.IDPattern != IDPattern {
		t.Fatalf("the ID's rule: %+v", auto.LogToTrace)
	}
	// the console's own trace address (auto) is the same word: it opens as it is
	console := (Config{Mode: ModeAuto}).For("x", Auto{Rules: consoleRules}, Stores{})
	if !console.LogToTrace.On || console.LogToTrace.URL != consoleRules.TraceURL {
		t.Fatalf("the console's address: %+v", console.LogToTrace)
	}
	// an address of the console's without the word past its host is no link
	if l := (Config{Mode: ModeAuto}).For("x", Auto{Rules: Rules{TraceIDLabels: []string{"t"}, TraceURL: "https://{{traceId}}.example.com/"}}, Stores{}); l.LogToTrace.On || !strings.Contains(l.LogToTrace.Reason, "after its host") {
		t.Fatalf("a placeholder in the host: %+v", l.LogToTrace)
	}
	// manual reads none of the console's rules: the trace link has an address and no ID rule, the pod link no namespace
	manual := c.For("m", Auto{Rules: consoleRules}, Stores{})
	if manual.Mode != ModeManual || manual.LogToTrace.On || !strings.Contains(manual.LogToTrace.Reason, "manual.traceIdLabels or traceIdPattern") ||
		manual.LogToPod.On || !strings.Contains(manual.LogToPod.Reason, "modules.dashboards.signalLinks.manual.namespaceLabel and podLabel") {
		t.Fatalf("manual: %+v %+v", manual.LogToTrace, manual.LogToPod)
	}
	if off := c.For("o", Auto{Rules: consoleRules}, Stores{}); off.Mode != ModeOff || off.LogToTrace != nil || off.LogToPod != nil {
		t.Fatalf("off: %+v", off)
	}
	// auto where the console has no trace ID rule: the manual address stands alone, which is no link, and says none
	noTrace := c.For("x", Auto{Rules: Rules{NamespaceLabel: "ns", PodLabel: "pod"}}, Stores{})
	if noTrace.LogToTrace.On || !strings.Contains(noTrace.LogToTrace.Reason, "no label or pattern") || noTrace.LogToTrace.URL != "" {
		t.Fatalf("no trace ID rule: %+v", noTrace.LogToTrace)
	}

	k, _ := Parse(`{"mode":"auto","kinds":{"logToPod":false,"logToTrace":true}}`)
	l := k.For("x", Auto{Rules: consoleRules}, Stores{})
	if !l.LogToTrace.On || l.LogToPod.On || !strings.Contains(l.LogToPod.Reason, "kinds.logToPod") || l.LogToPod.PodLabel != "" {
		t.Fatalf("kinds: %+v %+v", l.LogToTrace, l.LogToPod)
	}
	if none := k.For("x", Auto{}, Stores{}); none.LogToTrace.On || !strings.Contains(none.LogToTrace.Reason, "features.tracing.traceUrl") {
		t.Fatalf("auto without the console's trace links: %+v", none.LogToTrace)
	}
}
