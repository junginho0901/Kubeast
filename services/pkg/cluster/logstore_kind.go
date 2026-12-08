package cluster

import "strings"

// Log store kinds a cluster's log_search_url / log_search_service may name with a prefix.
const (
	LogStoreKindLoki         = "loki"
	LogStoreKindVictoriaLogs = "victorialogs"
)

// SplitLogStoreKind splits an optional exact lowercase "loki+" or "victorialogs+" prefix off a stored value.
// Without a prefix it returns "", v. Nothing else is checked: an empty rest or a second prefix in rest is
// left to the caller (a second SplitLogStoreKind on rest tells them apart).
func SplitLogStoreKind(v string) (kind, rest string) {
	for _, k := range []string{LogStoreKindLoki, LogStoreKindVictoriaLogs} {
		if strings.HasPrefix(v, k+"+") {
			return k, v[len(k)+1:]
		}
	}
	return "", v
}
