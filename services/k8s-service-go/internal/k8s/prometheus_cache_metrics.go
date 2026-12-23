package k8s

import (
	"context"

	"github.com/prometheus/client_golang/prometheus"
)

// What the server's query cache did, for the query pool's registry: reads it served (hit), reads it made (miss), callers
// that waited on another's read of the same key (join) and answers it kept (store), by the cache (answers, cut) and the
// kind of store the read is for (proxy: the cluster's Service through the API server, external: a URL). The bytes and
// entries it holds now are gauges per cache. Never by person, cluster or query.
var promCacheEvents = prometheus.NewCounterVec(prometheus.CounterOpts{
	Name:        "kubeast_query_pool_cache_events_total",
	Help:        "Query cache events since start-up: hit (served from the cache), miss (the store was read), join (waited for another caller's read of the same query), store (an answer kept), by cache (answers, cut) and store kind (proxy, external, unknown).",
	ConstLabels: prometheus.Labels{"service": "k8s"},
}, []string{"cache", "kind", "event"})

var promCacheBytes = prometheus.NewGaugeVec(prometheus.GaugeOpts{
	Name:        "kubeast_query_pool_cache_bytes",
	Help:        "Bytes the query cache holds now, as the cache counts them (promCacheEntryBytes), by cache (answers, cut).",
	ConstLabels: prometheus.Labels{"service": "k8s"},
}, []string{"cache"})

var promCacheEntries = prometheus.NewGaugeVec(prometheus.GaugeOpts{
	Name:        "kubeast_query_pool_cache_entries",
	Help:        "Answers the query cache holds now, by cache (answers, cut).",
	ConstLabels: prometheus.Labels{"service": "k8s"},
}, []string{"cache"})

func init() {
	for _, cache := range []string{"answers", "cut"} {
		promCacheBytes.WithLabelValues(cache)
		promCacheEntries.WithLabelValues(cache)
		for _, kind := range []string{"proxy", "external", "unknown"} {
			for _, event := range []string{"hit", "miss", "join", "store"} {
				promCacheEvents.WithLabelValues(cache, kind, event)
			}
		}
	}
}

// PromCacheCollectors are the query cache's metrics, for the registry of a server of role query.
func PromCacheCollectors() []prometheus.Collector {
	return []prometheus.Collector{promCacheEvents, promCacheBytes, promCacheEntries}
}

type promKindCtxKey struct{}

// withPromKind says on the context of a read which kind of store it is for, for the cache's events.
func withPromKind(ctx context.Context, src *promSource) context.Context {
	kind := "unknown"
	if src != nil {
		kind = "proxy"
		if src.ext != nil {
			kind = "external"
		}
	}
	return context.WithValue(ctx, promKindCtxKey{}, kind)
}

func observePromCache(ctx context.Context, cache, event string) {
	kind, _ := ctx.Value(promKindCtxKey{}).(string)
	if kind == "" {
		kind = "unknown"
	}
	promCacheEvents.WithLabelValues(cache, kind, event).Inc()
}

// observePromRead counts how a read the cache answered went: a hit when the store was not read for anyone, a miss for the
// caller that took the read's count, a join for the others who waited on it.
func observePromRead(ctx context.Context, cache string, ran, counted bool) {
	switch {
	case !ran:
		observePromCache(ctx, cache, "hit")
	case counted:
		observePromCache(ctx, cache, "miss")
	default:
		observePromCache(ctx, cache, "join")
	}
}
