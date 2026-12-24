package k8s

import (
	"testing"
	"time"
)

// The metrics store's read limit is 15 s. The dashboards' client waits 20 s (frontend QUERY_TIMEOUT_MS: this limit plus 5 s)
// and the gateway 60 s, so a read that takes 10-15 s is answered and not ended by the client first.
func TestTheMetricsStoreReadLimitIs15Seconds(t *testing.T) {
	if promHTTP.Timeout != 15*time.Second || registeredPromHTTP.Timeout != 15*time.Second {
		t.Fatalf("limits %v and %v, want 15s both: change frontend QUERY_TIMEOUT_MS with them", promHTTP.Timeout, registeredPromHTTP.Timeout)
	}
}
