package signallinks

import (
	"strings"
	"testing"
)

// On a cluster whose log store is VictoriaLogs the span's logs link is a LogsQL query: the stream filter, the trace ID
// as a field filter, the store named so the page opens the right explorer.
func TestASpansLogsOnVictoriaLogsAreALogsQLQuery(t *testing.T) {
	c := mustParse(t, `{"mode":"auto"}`)
	vl := console
	vl.LogsQL = true
	l := c.SpanToLogs("self", vl, allStores, checkout, Checks{LogLabels: storeLabels}).Logs
	want := `{"k8s_namespace_name"="shop","k8s_pod_name"="checkout-7d9f-abcde","service_name"="checkout"} ("trace_id":="` + traceHex + `")`
	if !l.On || l.Query != want || l.Filter != "traceId" || l.Approximate || l.Store != StoreVictoriaLogs {
		t.Fatalf("%+v", l)
	}

	// the pod as a field of the line: matched as a field filter after the stream filter
	meta := vl
	meta.PodInMetadata = true
	l = c.SpanToLogs("self", meta, allStores, checkout, Checks{LogLabels: map[string]bool{"k8s_namespace_name": true}}).Logs
	if want := `{"k8s_namespace_name"="shop"} "k8s_pod_name":="checkout-7d9f-abcde" ("trace_id":="` + traceHex + `")`; l.Query != want {
		t.Fatalf("pod in metadata: %+v", l)
	}

	// a console that reads the ID from the text: a case-blind phrase filter of the ID
	pattern := vl
	pattern.TraceIDLabels, pattern.TraceIDPattern = nil, `trace_id=(\w+)`
	if l := c.SpanToLogs("self", pattern, allStores, checkout, Checks{LogLabels: storeLabels}).Logs; !strings.HasSuffix(l.Query, ` _msg:~"(?i)`+traceHex+`"`) || l.Filter != "traceId" {
		t.Fatalf("pattern: %+v", l)
	}

	// no trace ID known: the span ID where the rules say the logs carry it
	byID := vl
	byID.TraceIDLabels = nil
	manual := mustParse(t, `{"mode":"manual","manual":{"logs":{"tags":[{"key":"k8s.namespace.name","value":"k8s_namespace_name"},{"key":"service.name","value":"service_name"}],"filterBySpanId":true,"spanIdLabel":"span_id"}}}`)
	if l := manual.SpanToLogs("self", byID, allStores, checkout, Checks{LogLabels: storeLabels}).Logs; !l.On || l.Filter != "spanId" || !strings.HasSuffix(l.Query, ` "span_id":="`+spanHex+`"`) || l.Store != StoreVictoriaLogs {
		t.Fatalf("span ID: %+v", l)
	}
}

// A link on a Loki store is the bytes it was: LogQL, with no store named.
func TestASpansLogsOnLokiNameNoStore(t *testing.T) {
	c := mustParse(t, `{"mode":"auto"}`)
	l := c.SpanToLogs("self", console, allStores, checkout, Checks{LogLabels: storeLabels}).Logs
	want := `{k8s_namespace_name="shop", k8s_pod_name="checkout-7d9f-abcde", service_name="checkout"} | trace_id="` + traceHex + `"`
	if l.Query != want || l.Store != "" {
		t.Fatalf("%+v", l)
	}
}

// A link that has no query leaves no store: the reason is all it says.
func TestAnEmptyLogsLinkOnVictoriaLogsNamesNoStore(t *testing.T) {
	c := mustParse(t, `{"mode":"auto"}`)
	vl := console
	vl.LogsQL = true
	l := c.SpanToLogs("self", vl, allStores, checkout, Checks{Logs: "the cluster does not let you read pod logs in shop"}).Logs
	if l.On || l.Store != "" || l.Query != "" {
		t.Fatalf("%+v", l)
	}
}
