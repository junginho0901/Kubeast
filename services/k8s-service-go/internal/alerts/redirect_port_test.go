package alerts

import (
	"net/http"
	"testing"
)

// The store's authentication is for the address the installer wrote.
func TestTheInstallersAlertClientKeepsToItsPort(t *testing.T) {
	t.Setenv("ALERT_STORE_URL", "http://store.example:9090")
	t.Setenv("ALERT_STORE_CLUSTERS", "default=alpha")
	s, err := New(LoadConfig())
	if err != nil {
		t.Fatal(err)
	}
	client := s.http
	first, _ := http.NewRequest(http.MethodGet, "http://store.example:9090/a", nil)
	first.Header.Set("Authorization", "Bearer fake-store-token")
	next, _ := http.NewRequest(http.MethodGet, "http://store.example:9091/a", nil)
	if client.CheckRedirect == nil || client.CheckRedirect(next, []*http.Request{first}) == nil {
		t.Error("the redirect to another port is followed")
	}
}
