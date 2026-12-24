package handler

import "testing"

// The query cache's counts and sizes are in the pool's registry from the start, and carry no person, cluster or query label.
func TestThePoolsRegistryHoldsTheQueryCacheMetrics(t *testing.T) {
	got := poolCounts(t)
	for _, name := range []string{"kubeast_query_pool_cache_events_total/", "kubeast_query_pool_cache_bytes/", "kubeast_query_pool_cache_entries/"} {
		if _, ok := got[name]; !ok {
			t.Errorf("no %s in the pool's metrics: %v", name, got)
		}
	}
}
