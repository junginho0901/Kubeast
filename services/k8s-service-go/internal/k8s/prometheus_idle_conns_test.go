package k8s

import (
	"net/http"
	"testing"
)

// The client of an unregistered metrics store keeps 32 idle connections per host, as the registered one does.
func TestPromHTTPKeepsIdleConnectionsPerStoreHost(t *testing.T) {
	tr, ok := promHTTP.Transport.(*http.Transport)
	if !ok || tr.MaxIdleConnsPerHost != 32 {
		t.Fatalf("promHTTP transport = %#v, want an *http.Transport with 32 idle connections per host", promHTTP.Transport)
	}
}
