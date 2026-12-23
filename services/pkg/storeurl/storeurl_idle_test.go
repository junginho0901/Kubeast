package storeurl

import (
	"net/http"
	"testing"
	"time"
)

// A store client keeps IdleConnsPerHost idle connections per host, not Go's default of 2.
func TestClientKeepsIdleConnectionsPerStoreHost(t *testing.T) {
	tr := Client(time.Second).Transport.(checkedTransport).next.(*http.Transport)
	if tr.MaxIdleConnsPerHost != 32 || IdleConnsPerHost != 32 {
		t.Fatalf("MaxIdleConnsPerHost = %d (const %d), want 32", tr.MaxIdleConnsPerHost, IdleConnsPerHost)
	}
}
