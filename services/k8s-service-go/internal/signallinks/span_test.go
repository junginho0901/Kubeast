package signallinks

import (
	"encoding/json"
	"strings"
	"testing"
	"time"
)

// console is what auto reads on a cluster whose log store has the OTLP labels and whose console reads trace IDs from
// the trace_id label.
var console = Auto{
	Rules:          Rules{TraceIDLabels: []string{"trace_id"}, TraceURL: "https://tempo.example.com/trace/{{traceId}}", NamespaceLabel: "k8s_namespace_name", PodLabel: "k8s_pod_name"},
	ServiceLabel:   "service_name",
	ContainerLabel: "k8s_container_name",
}

var (
	// a trace ID and a span ID of the span, made of short words
	traceHex  = strings.Repeat("ab12", 8)
	spanHex   = strings.Repeat("cd34", 4)
	allStores = Stores{Traces: true, Logs: true}
	t0        = time.Date(2026, 12, 4, 10, 0, 0, 0, time.UTC)
	checkout  = Span{
		TraceID: strings.ToUpper(traceHex), SpanID: spanHex, Name: "POST /pay", Service: "checkout", Namespace: "shop",
		Pod: "checkout-7d9f-abcde", Start: t0, End: t0.Add(150 * time.Millisecond), Attributes: map[string]string{"http.route": "/pay"},
	}
	storeLabels = map[string]bool{"k8s_namespace_name": true, "k8s_pod_name": true, "k8s_container_name": true, "service_name": true}
)

func mustParse(t *testing.T, raw string) Config {
	t.Helper()
	c, err := Parse(raw)
	if err != nil {
		t.Fatal(err)
	}
	return c
}

// Each kind in each mode: off says nothing more, auto builds from the console's rules, manual from its own only, and a
// kind turned off is off for every cluster with the switch named.
func TestEveryKindInEveryMode(t *testing.T) {
	manualRules := `"manual":{"logs":{"tags":[{"key":"k8s.namespace.name","value":"k8s_namespace_name"},{"key":"service.name","value":"service_name"}],"filterBySpanId":true,"spanIdLabel":"span_id"},` +
		`"metrics":{"tags":[{"key":"service.name","value":"job"}],"queries":[{"name":"Requests","query":"sum(rate(http_requests_total{$__tags}[1m]))"}]}}`
	for _, tc := range []struct {
		name, raw string
		want      map[string]bool // kind → on
	}{
		{"off", `{"mode":"off"}`, map[string]bool{}},
		{"auto", `{"mode":"auto"}`, map[string]bool{KindSpanToLogs: true, KindSpanToMetrics: true, KindSpanToPod: true, KindPodToTraces: true}},
		{"manual", `{"mode":"manual",` + manualRules + `}`, map[string]bool{KindSpanToLogs: true, KindSpanToMetrics: true, KindSpanToPod: true, KindPodToTraces: true}},
		{"manual without tags", `{"mode":"manual"}`, map[string]bool{KindSpanToLogs: false, KindSpanToMetrics: true, KindSpanToPod: true, KindPodToTraces: true}},
		{"auto, kinds off", `{"mode":"auto","kinds":{"spanToLogs":false,"spanToMetrics":false,"spanToPod":false,"podToTraces":false}}`, map[string]bool{KindSpanToLogs: false, KindSpanToMetrics: false, KindSpanToPod: false, KindPodToTraces: false}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			c := mustParse(t, tc.raw)
			ch := Checks{LogLabels: storeLabels, SpanMetrics: []string{"traces_spanmetrics_calls_total"}}
			got := map[string]Answer{
				KindSpanToLogs:    c.SpanToLogs("self", console, allStores, checkout, ch),
				KindSpanToMetrics: c.SpanToMetrics("self", console, allStores, checkout, ch),
				KindSpanToPod:     c.SpanToPod("self", console, allStores, checkout, ch),
				KindPodToTraces:   c.PodToTraces("self", console, allStores, Pod{Namespace: "shop", Name: "checkout-7d9f-abcde", Service: "checkout"}, ch),
			}
			for kind, a := range got {
				on, reason := onOf(a)
				want, named := tc.want[kind]
				if tc.name == "off" {
					if on || !strings.Contains(reason, "signal links are off") {
						t.Errorf("%s: %+v", kind, a)
					}
					continue
				}
				if on != (named && want) {
					t.Errorf("%s: on %v, reason %q", kind, on, reason)
				}
				if strings.Contains(tc.name, "kinds off") && !strings.Contains(reason, "kinds."+kind) {
					t.Errorf("%s: the switch is not named: %q", kind, reason)
				}
			}
			if tc.name == "manual" {
				logs := got[KindSpanToLogs].Logs
				if logs.Query != `{k8s_namespace_name="shop", service_name="checkout"} | span_id="`+spanHex+`"` || logs.Filter != "spanId" || logs.Approximate {
					t.Errorf("manual logs: %+v", logs)
				}
				m := got[KindSpanToMetrics].Metrics
				if len(m.Queries) != 1 || m.Queries[0].Query != `sum(rate(http_requests_total{job="checkout"}[1m]))` {
					t.Errorf("manual metrics: %+v", m)
				}
			}
		})
	}
}

func onOf(a Answer) (bool, string) {
	switch {
	case a.Logs != nil:
		return a.Logs.On, a.Logs.Reason
	case a.Metrics != nil:
		return a.Metrics.On, a.Metrics.Reason
	case a.Pod != nil:
		return a.Pod.On, a.Pod.Reason
	case a.Traces != nil:
		return a.Traces.On, a.Traces.Reason
	}
	return false, ""
}

// ③ in auto: the span's namespace, pod, service labels; the trace ID filter (the console reads trace IDs from labels),
// the window the span and two seconds each side.
func TestASpansLogsAreItsPodsLinesOfItsTraceInItsTime(t *testing.T) {
	c := mustParse(t, `{"mode":"auto"}`)
	l := c.SpanToLogs("self", console, allStores, checkout, Checks{LogLabels: storeLabels}).Logs
	want := `{k8s_namespace_name="shop", k8s_pod_name="checkout-7d9f-abcde", service_name="checkout"} | trace_id="` + traceHex + `"`
	if !l.On || l.Query != want || l.Filter != "traceId" || l.Approximate || l.Title != "Logs for this span" {
		t.Fatalf("%+v", l)
	}
	if !l.Start.Equal(t0.Add(-2*time.Second)) || !l.End.Equal(t0.Add(150*time.Millisecond+2*time.Second)) {
		t.Fatalf("window %s %s", l.Start, l.End)
	}
	// a console that reads the ID from the text: a line filter of the ID, any case
	pattern := console
	pattern.TraceIDLabels, pattern.TraceIDPattern = nil, `trace_id=(\w+)`
	if l := c.SpanToLogs("self", pattern, allStores, checkout, Checks{LogLabels: storeLabels}).Logs; !strings.HasSuffix(l.Query, ` |~ "(?i)`+traceHex+`"`) || l.Filter != "traceId" {
		t.Fatalf("pattern: %+v", l)
	}
	// the pod as structured metadata: matched after the selector, never asked of the label names
	meta := console
	meta.PodInMetadata = true
	if l := c.SpanToLogs("self", meta, allStores, checkout, Checks{LogLabels: map[string]bool{"k8s_namespace_name": true}}).Logs; l.Query != `{k8s_namespace_name="shop"} | k8s_pod_name="checkout-7d9f-abcde" | trace_id="`+traceHex+`"` {
		t.Fatalf("pod in metadata: %+v", l)
	}
}

// Safety: a label the store does not hold is dropped and named; without a namespace condition and a pod or service
// condition no query is made and the reason says why; logs without a trace ID are approximate.
func TestTheSafetyRules(t *testing.T) {
	c := mustParse(t, `{"mode":"auto"}`)
	for _, tc := range []struct {
		name   string
		span   Span
		labels map[string]bool
		auto   Auto
		on     bool
		words  string
	}{
		{"the namespace label is missing in the store", checkout, map[string]bool{"k8s_pod_name": true, "service_name": true}, console, false, "the log store holds no label k8s_namespace_name"},
		{"no pod or service label in the store", checkout, map[string]bool{"k8s_namespace_name": true}, console, false, "holds no label k8s_pod_name or service_name"},
		{"a span without a namespace", Span{TraceID: checkout.TraceID, Pod: "p", Service: "s", Start: t0, End: t0}, storeLabels, console, false, "the span has no k8s.namespace.name"},
		{"a span with neither pod nor service", Span{TraceID: checkout.TraceID, Namespace: "shop", Start: t0, End: t0}, storeLabels, console, false, "neither k8s.pod.name nor service.name"},
		{"a namespace that is not a name", Span{Namespace: `shop"} or {x=~".+`, Pod: "p", Start: t0, End: t0}, storeLabels, console, false, "not a namespace name"},
		{"the container label is missing: dropped, the link stands", checkout, map[string]bool{"k8s_namespace_name": true, "k8s_pod_name": true, "service_name": true}, console, true, ""},
	} {
		t.Run(tc.name, func(t *testing.T) {
			s := tc.span
			s.Attributes = map[string]string{AttrContainer: "app"}
			l := c.SpanToLogs("self", tc.auto, allStores, s, Checks{LogLabels: tc.labels}).Logs
			if l.On != tc.on || (tc.words != "" && !strings.Contains(l.Reason, tc.words)) {
				t.Fatalf("%+v", l)
			}
			if !l.On && (l.Query != "" || !strings.Contains(l.Reason, "no query of every namespace")) {
				t.Fatalf("an off link carries a query or no reason: %+v", l)
			}
			if tc.on && (strings.Contains(l.Query, "k8s_container_name") || len(l.Dropped) != 1 || l.Dropped[0] != "k8s_container_name") {
				t.Fatalf("dropped: %+v", l)
			}
		})
	}
	// no trace ID read from the logs: the pod's lines of the span's time, said to be approximate
	noIDs := console
	noIDs.TraceIDLabels = nil
	l := c.SpanToLogs("self", noIDs, allStores, checkout, Checks{LogLabels: storeLabels}).Logs
	if !l.On || !l.Approximate || l.Filter != "none" || !strings.Contains(l.Note, "carry no trace ID") || strings.Contains(l.Query, "|") {
		t.Fatalf("approximate: %+v", l)
	}
	// a span without a trace ID where the logs carry them: approximate too, said so
	s := checkout
	s.TraceID = "not-hex"
	if l := c.SpanToLogs("self", console, allStores, s, Checks{LogLabels: storeLabels}).Logs; !l.Approximate || !strings.Contains(l.Note, "span has no trace ID") {
		t.Fatalf("no trace ID: %+v", l)
	}
	// the person's own reads: their reason, nothing built
	if l := c.SpanToLogs("self", console, allStores, checkout, Checks{Logs: "the cluster does not let you read pod logs in shop"}).Logs; l.On || l.Reason != "the cluster does not let you read pod logs in shop" {
		t.Fatalf("no permission: %+v", l)
	}
	// no log store: off before anything is read
	if r := c.Off(KindSpanToLogs, "self", console, Stores{Traces: true}); !strings.Contains(r, "features.logSearch") || c.LogLabelsNeeded("self", console, Stores{Traces: true}, checkout) {
		t.Fatalf("store off: %q", r)
	}
}

// Every value of a span goes into a query as a quoted literal: none ends its string or adds a matcher.
func TestASpansValuesStayInsideTheirStrings(t *testing.T) {
	c := mustParse(t, `{"mode":"manual","manual":{"logs":{"tags":[{"key":"k8s.namespace.name","value":"k8s_namespace_name"},{"key":"service.name","value":"service_name"}],`+
		`"query":"{${__tags}} |= \"${__span.name}\" | route=\"${__span.tags.http.route}\" | trace_id=\"${__trace.traceId}\""}}}`)
	s := checkout
	s.Service = `x", k8s_namespace_name=~".+`
	s.Name = `a" or 1=1 #`
	s.Attributes = map[string]string{"http.route": "/p\"\\\n"}
	l := c.SpanToLogs("self", console, allStores, s, Checks{LogLabels: storeLabels}).Logs
	want := `{k8s_namespace_name="shop", service_name="x\", k8s_namespace_name=~\".+"} |= "a\" or 1=1 #" | route="/p\"\\\n" | trace_id="` + traceHex + `"`
	if !l.On || l.Query != want || l.Approximate {
		t.Fatalf("%+v\nwant %s", l, want)
	}
	if strings.Count(l.Query, "{") != 1 {
		t.Fatalf("a second selector: %s", l.Query)
	}
	m := c.SpanToMetrics("self", console, allStores, s, Checks{}).Metrics
	for _, q := range m.Queries {
		if strings.Count(q.Query, `resource.service.name = "x\", k8s_namespace_name=~\".+"`) != 1 && q.Store == "tempo" {
			t.Fatalf("tempo: %s", q.Query)
		}
	}
}

// ④ in auto: TraceQL metrics of the service and route, cAdvisor of the pod, the span metrics only when the store holds
// them; a group without its reads or its condition is left out with why, and the window is two minutes each side.
func TestASpansMetrics(t *testing.T) {
	c := mustParse(t, `{"mode":"auto"}`)
	m := c.SpanToMetrics("self", console, allStores, checkout, Checks{SpanMetrics: []string{"traces_spanmetrics_calls_total", "traces_spanmetrics_latency_bucket"}}).Metrics
	names := []string{}
	for _, q := range m.Queries {
		names = append(names, q.Store+":"+q.Name)
	}
	want := "tempo:Request rate,tempo:Error rate,tempo:Duration p95,prometheus:Pod CPU (cores),prometheus:Pod memory (working set),prometheus:Span calls,prometheus:Span duration p95"
	if !m.On || strings.Join(names, ",") != want {
		t.Fatalf("%s", strings.Join(names, ","))
	}
	if m.Queries[0].Query != `{resource.service.name = "checkout" && span.http.route = "/pay"} | rate()` ||
		m.Queries[1].Query != `{resource.service.name = "checkout" && span.http.route = "/pay" && status = error} | rate()` ||
		m.Queries[3].Query != `sum by (container) (rate(container_cpu_usage_seconds_total{namespace="shop", pod="checkout-7d9f-abcde", container!="", container!="POD"}[2m]))` ||
		m.Queries[5].Query != `sum(rate(traces_spanmetrics_calls_total{service="checkout", span_name="POST /pay"}[2m]))` {
		t.Fatalf("%+v", m.Queries)
	}
	if !m.Start.Equal(t0.Add(-2*time.Minute)) || !m.End.Equal(t0.Add(150*time.Millisecond+2*time.Minute)) {
		t.Fatalf("window %s %s", m.Start, m.End)
	}
	// the OpenTelemetry Collector's connector, by its names
	otel := c.SpanToMetrics("self", console, allStores, checkout, Checks{SpanMetrics: []string{"traces_span_metrics_calls_total", "traces_span_metrics_duration_milliseconds_bucket"}}).Metrics
	if last := otel.Queries[len(otel.Queries)-1].Query; last != `histogram_quantile(0.95, sum by (le) (rate(traces_span_metrics_duration_milliseconds_bucket{service_name="checkout", span_name="POST /pay"}[2m])))` {
		t.Fatalf("otel: %s", last)
	}
	// no Prometheus reads for the person, no trace reads here: the groups left out say why, none left is no link
	none := c.SpanToMetrics("self", console, allStores, checkout, Checks{Metrics: "cluster-wide Prometheus reads only", Traces: "the query pool reads no traces"}).Metrics
	if none.On || len(none.Queries) != 0 || len(none.Off) != 2 || !strings.Contains(none.Reason, "cluster-wide Prometheus reads only") {
		t.Fatalf("none: %+v", none)
	}
	// without a span metrics family no such query; without a pod no cAdvisor query
	s := checkout
	s.Pod = ""
	part := c.SpanToMetrics("self", console, allStores, s, Checks{}).Metrics
	if len(part.Queries) != 3 || len(part.Off) != 1 || part.Off[0].Name != "Pod CPU and memory" {
		t.Fatalf("part: %+v", part)
	}
}

// ⑤ and ⑦: the pod's drawer and the service's traces, each with the reasons of a span or a pod that cannot give them.
func TestThePodsDrawerAndTheServicesTraces(t *testing.T) {
	c := mustParse(t, `{"mode":"auto"}`)
	if p := c.SpanToPod("self", console, allStores, checkout, Checks{}).Pod; !p.On || p.Namespace != "shop" || p.Pod != "checkout-7d9f-abcde" {
		t.Fatalf("%+v", p)
	}
	for _, s := range []Span{{Namespace: "shop"}, {Namespace: "shop", Pod: "../../secrets"}, {Namespace: "Shop", Pod: "p"}} {
		if p := c.SpanToPod("self", console, allStores, s, Checks{}).Pod; p.On || p.Reason == "" || p.Pod != "" {
			t.Fatalf("%+v: %+v", s, p)
		}
	}
	if p := c.SpanToPod("self", console, allStores, checkout, Checks{Pod: "the namespace shop is outside your grant"}).Pod; p.On || !strings.Contains(p.Reason, "outside your grant") {
		t.Fatalf("grant: %+v", p)
	}
	tr := c.PodToTraces("self", console, allStores, Pod{Namespace: "shop", Name: "checkout-1", Service: `checkout"}`}, Checks{}).Traces
	if !tr.On || tr.Query != `{resource.service.name = "checkout\"}" && resource.k8s.namespace.name = "shop"}` || tr.RangeSeconds != 3600 {
		t.Fatalf("%+v", tr)
	}
	if tr := c.PodToTraces("self", console, Stores{Logs: true}, Pod{Namespace: "shop", Service: "checkout"}, Checks{}).Traces; tr.On || !strings.Contains(tr.Reason, "features.traceStore") {
		t.Fatalf("no trace reads: %+v", tr)
	}
	if tr := c.PodToTraces("self", console, allStores, Pod{Namespace: "shop"}, Checks{}).Traces; tr.On || !strings.Contains(tr.Reason, "no service name") {
		t.Fatalf("no service: %+v", tr)
	}
}

// ① opens in Kubeast's trace view when the pool reads the cluster's traces, without an address of the console's; with
// neither it is off and says both.
func TestALinesTraceOpensInKubeastsViewWhenThePoolReadsTraces(t *testing.T) {
	c := mustParse(t, `{"mode":"auto"}`)
	noURL := console
	noURL.TraceURL = ""
	l := c.For("self", noURL, allStores)
	if !l.LogToTrace.On || !l.LogToTrace.View || l.LogToTrace.URL != "" {
		t.Fatalf("%+v", l.LogToTrace)
	}
	if l := c.For("self", console, allStores); !l.LogToTrace.View || l.LogToTrace.URL != console.TraceURL {
		t.Fatalf("both: %+v", l.LogToTrace)
	}
	if l := c.For("self", noURL, Stores{Logs: true}); l.LogToTrace.On || !strings.Contains(l.LogToTrace.Reason, "features.traceStore") {
		t.Fatalf("neither: %+v", l.LogToTrace)
	}
	// the kinds of the cluster, and exemplars' switch, which another part reads
	b, _ := json.Marshal(mustParse(t, `{"mode":"auto","kinds":{"exemplarToTrace":false}}`).For("self", console, Stores{Logs: true}))
	for _, part := range []string{`"spanToLogs":{"on":true}`, `"podToTraces":{"on":false,"reason":"the query pool reads no traces of this cluster (features.traceStore)"}`, `"exemplarToTrace":{"on":false,"reason":"turned off (modules.dashboards.signalLinks.kinds.exemplarToTrace)"}`} {
		if !strings.Contains(string(b), part) {
			t.Fatalf("%s lacks %s", b, part)
		}
	}
	if b, _ := json.Marshal(c.For("self", console, allStores)); !strings.Contains(string(b), `"exemplarToTrace":{"on":true}`) {
		t.Fatalf("exemplars default to on with the mode: %s", b)
	}
}

// The written rules are checked: tags, shifts, placeholders and queries that read one span only.
func TestTheWrittenRulesAreChecked(t *testing.T) {
	for raw, words := range map[string]string{
		`{"mode":"manual","manual":{"logs":{"tags":[{"key":"bad key"}]}}}`:                            "not an attribute name",
		`{"mode":"manual","manual":{"logs":{"tags":[{"key":"k8s.pod.name","value":"k8s.pod"}]}}}`:     "not a label name",
		`{"mode":"manual","manual":{"logs":{"spanStartTimeShift":"2 seconds"}}}`:                      "not a duration",
		`{"mode":"manual","manual":{"metrics":{"spanEndTimeShift":"2h"}}}`:                            "more than 1h0m0s",
		`{"mode":"manual","manual":{"logs":{"query":"{job=\"x\"}"}}}`:                                 "must hold ${__tags} or the trace or span ID",
		`{"mode":"manual","manual":{"logs":{"query":"{${__tags}} ${__span.secret}"}}}`:                "is not a placeholder",
		`{"mode":"manual","manual":{"logs":{"query":"{${namespace}}"}}}`:                              "is not a placeholder",
		`{"mode":"manual","manual":{"metrics":{"queries":[{"name":"up","query":"up"}]}}}`:             "must hold $__tags or a span placeholder",
		`{"mode":"manual","manual":{"metrics":{"queries":[{"name":"","query":"x{$__tags}"}]}}}`:       "a name of 1 to",
		`{"mode":"manual","manual":{"logs":{"spanIdLabel":"span-id"}}}`:                               "not a label name",
		`{"mode":"manual","manual":{"logs":{"query":"{${__tags}} | x=\"${__span.tags[\"a b\"]}\""}}}`: "is not a placeholder",
	} {
		if c, err := Parse(raw); err == nil || !strings.Contains(err.Error(), words) || c.Set() {
			t.Errorf("%s: %v, want %q", raw, err, words)
		}
	}
	ok := `{"mode":"manual","manual":{"logs":{"tags":[{"key":"k8s.namespace.name","value":"k8s_namespace_name"},{"key":"k8s.pod.name","value":"k8s_pod_name"}],"query":"{${__tags}} | span_id=\"${__span.spanId}\" | x=\"${__span.tags[\"http.status\"]}\"","spanStartTimeShift":"-5s"},` +
		`"metrics":{"queries":[{"name":"Calls","query":"sum(rate(calls{$__tags, op=\"${__span.name}\"}[1m]))"}],"spanEndTimeShift":"5m"}}}`
	c := mustParse(t, ok)
	s := checkout
	s.Attributes = map[string]string{"http.status": "500"}
	l := c.SpanToLogs("self", console, allStores, s, Checks{LogLabels: storeLabels}).Logs
	if !l.On || !strings.HasSuffix(l.Query, `| span_id="`+spanHex+`" | x="500"`) || !l.Start.Equal(t0.Add(-5*time.Second)) {
		t.Fatalf("%+v", l)
	}
	// a placeholder the span has no value for makes no query
	s.Attributes = nil
	if l := c.SpanToLogs("self", console, allStores, s, Checks{LogLabels: storeLabels}).Logs; l.On || !strings.Contains(l.Reason, `${__span.tags["http.status"]}`) {
		t.Fatalf("missing: %+v", l)
	}
}

// manual laid over auto: the parts written take the place of auto's, field by field.
func TestManualIsLaidOverAuto(t *testing.T) {
	c := mustParse(t, `{"mode":"auto","manual":{"logs":{"spanEndTimeShift":"10s","title":"Lines"},"metrics":{"queries":[{"name":"Mine","query":"m{$__tags}"}]}}}`)
	l := c.SpanToLogs("self", console, allStores, checkout, Checks{LogLabels: storeLabels}).Logs
	if !l.On || l.Title != "Lines" || !l.End.Equal(t0.Add(150*time.Millisecond+10*time.Second)) || !l.Start.Equal(t0.Add(-2*time.Second)) || l.Filter != "traceId" {
		t.Fatalf("%+v", l)
	}
	m := c.SpanToMetrics("self", console, allStores, checkout, Checks{}).Metrics
	if len(m.Queries) != 1 || m.Queries[0].Query != `m{namespace="shop", pod="checkout-7d9f-abcde"}` {
		t.Fatalf("%+v", m)
	}
}

// LabelOf: an empty value is Loki's OTLP name of the attribute.
func TestLabelOf(t *testing.T) {
	for in, want := range map[Tag]string{{Key: "service.name"}: "service_name", {Key: "k8s.pod.name", Value: "pod"}: "pod", {Key: "1st-attr"}: "_st_attr", {Key: "a.b-c"}: "a_b_c"} {
		if got := LabelOf(in); got != want {
			t.Errorf("%+v: %s, want %s", in, got, want)
		}
	}
}
