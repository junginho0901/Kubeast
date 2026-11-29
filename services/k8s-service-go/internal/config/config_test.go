package config

import "testing"

// REDIS_HOST set to nothing (chart redis.enabled false) is no Redis; absent is the local default.
func TestRedisHostEmptyMeansNoRedis(t *testing.T) {
	t.Setenv("REDIS_HOST", "")
	if got := Load().RedisHost; got != "" {
		t.Fatalf("empty REDIS_HOST must stay empty, got %q", got)
	}
	t.Setenv("REDIS_HOST", "redis")
	if got := Load().RedisHost; got != "redis" {
		t.Fatalf("got %q", got)
	}
}

// The server's cap on its terminals and followed logs is the chart's default (multicluster.maxStreamsPerServer) when
// unset, so compose, which sets none, gets the same; 0 is no cap, not the default.
func TestTheServersStreamCapIsTheChartsDefaultUnlessSet(t *testing.T) {
	t.Setenv("MAX_STREAMS_PER_SERVER", "")
	if got := Load().MaxStreamsPerServer; got != 443 {
		t.Fatalf("unset MAX_STREAMS_PER_SERVER = %d, want 443", got)
	}
	t.Setenv("MAX_STREAMS_PER_SERVER", "0")
	if got := Load().MaxStreamsPerServer; got != 0 {
		t.Fatalf("MAX_STREAMS_PER_SERVER=0 = %d, want 0 (no cap)", got)
	}
	t.Setenv("MAX_STREAMS_PER_SERVER", "50")
	if got := Load().MaxStreamsPerServer; got != 50 {
		t.Fatalf("MAX_STREAMS_PER_SERVER=50 = %d", got)
	}
}

// Kubeast's own Helm upgrade and rollback leave 10 revisions unless set, as the chart's default; 0 is every revision.
func TestTheHelmRevisionsKeptAreTheChartsDefaultUnlessSet(t *testing.T) {
	for value, want := range map[string]int{"": 10, "0": 0, "3": 3, "25": 25} {
		t.Setenv("HELM_MAX_HISTORY", value)
		if got := Load().HelmMaxHistory; got != want {
			t.Errorf("HELM_MAX_HISTORY=%q gives %d, want %d", value, got, want)
		}
	}
}

// A read of a cluster waits 20 s for its response headers unless set, as the chart's multicluster.clusterHeaderWaitSec, so
// compose, which sets none, gets the same; 0 is no limit, not the default.
func TestTheClusterHeaderWaitIsTheChartsDefaultUnlessSet(t *testing.T) {
	for value, want := range map[string]int{"": 20, "0": 0, "10": 10} {
		t.Setenv("MC_CLUSTER_HEADER_WAIT_SEC", value)
		if got := Load().ClusterHeaderWaitSec; got != want {
			t.Errorf("MC_CLUSTER_HEADER_WAIT_SEC=%q gives %d, want %d", value, got, want)
		}
	}
}
