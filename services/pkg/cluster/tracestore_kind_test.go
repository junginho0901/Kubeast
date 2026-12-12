package cluster

import "testing"

func TestSplitTraceStoreKind(t *testing.T) {
	for _, c := range []struct{ in, kind, rest string }{
		{"", "", ""},
		{"https://a", "", "https://a"},
		{"tempo+http://a", TraceStoreKindTempo, "http://a"},
		{"jaeger+ns/s:1", TraceStoreKindJaeger, "ns/s:1"},
		{"victoriatraces+http://a", TraceStoreKindVictoriaTraces, "http://a"},
		{"Tempo+http://a", "", "Tempo+http://a"},
		{"JAEGER+ns/s:1", "", "JAEGER+ns/s:1"},
		{"VictoriaTraces+http://a", "", "VictoriaTraces+http://a"},
		{"+", "", "+"},
		{"tempo+", TraceStoreKindTempo, ""},
		{"jaeger+", TraceStoreKindJaeger, ""},
		{"victoriatraces+", TraceStoreKindVictoriaTraces, ""},
		{"foo+https://a", "", "foo+https://a"},
		{"tempo", "", "tempo"},
		{"jaeger", "", "jaeger"},
		{"victoriatraces", "", "victoriatraces"},
		{"tempox//a", "", "tempox//a"},
		{"tempo+jaeger+http://a", TraceStoreKindTempo, "jaeger+http://a"},
		{"victoriatraces+tempo+http://a", TraceStoreKindVictoriaTraces, "tempo+http://a"},
		{"jaeger+tracing/jaeger-query:16686", TraceStoreKindJaeger, "tracing/jaeger-query:16686"},
		// the log store prefixes are not trace store prefixes
		{"victorialogs+http://a", "", "victorialogs+http://a"},
		{"loki+http://a", "", "loki+http://a"},
		{"tracing/jaeger-query:16686", "", "tracing/jaeger-query:16686"},
	} {
		kind, rest := SplitTraceStoreKind(c.in)
		if kind != c.kind || rest != c.rest {
			t.Errorf("%q: got (%q, %q), want (%q, %q)", c.in, kind, rest, c.kind, c.rest)
		}
	}
	// a second prefix is visible to the caller by splitting rest again
	_, rest := SplitTraceStoreKind("tempo+jaeger+http://a")
	if k2, _ := SplitTraceStoreKind(rest); k2 != TraceStoreKindJaeger {
		t.Errorf("second prefix not visible: %q", k2)
	}
}
