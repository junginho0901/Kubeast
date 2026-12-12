package cluster

import "strings"

// Trace store kinds a cluster's trace_store_url / trace_store_service must name with a prefix.
const (
	TraceStoreKindTempo          = "tempo"
	TraceStoreKindJaeger         = "jaeger"
	TraceStoreKindVictoriaTraces = "victoriatraces"
)

// SplitTraceStoreKind splits an optional exact lowercase "tempo+", "jaeger+" or "victoriatraces+" prefix off a stored value.
// Without a prefix it returns "", v. Nothing else is checked: an empty rest or a second prefix in rest is
// left to the caller (a second SplitTraceStoreKind on rest tells them apart), and a value without a prefix is
// refused by the caller, since a trace store value always names its kind.
func SplitTraceStoreKind(v string) (kind, rest string) {
	for _, k := range []string{TraceStoreKindTempo, TraceStoreKindJaeger, TraceStoreKindVictoriaTraces} {
		if strings.HasPrefix(v, k+"+") {
			return k, v[len(k)+1:]
		}
	}
	return "", v
}
