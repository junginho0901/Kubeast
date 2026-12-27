package traces

import (
	"net/http"
	"testing"
)

// The store's authentication is for the address the installer wrote.
func TestTheInstallersTraceClientKeepsToItsPort(t *testing.T) {
	client := newTempo(Config{}).http
	first, _ := http.NewRequest(http.MethodGet, "http://store.example:9090/a", nil)
	first.Header.Set("Authorization", "Bearer fake-store-token")
	next, _ := http.NewRequest(http.MethodGet, "http://store.example:9091/a", nil)
	if client.CheckRedirect == nil || client.CheckRedirect(next, []*http.Request{first}) == nil {
		t.Error("the redirect to another port is followed")
	}
}
