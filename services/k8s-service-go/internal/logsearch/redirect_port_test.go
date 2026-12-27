package logsearch

import (
	"context"
	"net/http"
	"net/http/httptest"
	"net/url"
	"testing"
	"time"

	"github.com/junginho0901/kubeast/services/pkg/storeurl"
)

// The store's authentication is for the address the installer wrote.
func TestTheInstallersLogClientKeepsToItsPort(t *testing.T) {
	client := newLoki(Config{}).http
	first, _ := http.NewRequest(http.MethodGet, "http://store.example:9090/a", nil)
	first.Header.Set("Authorization", "Bearer fake-store-token")
	next, _ := http.NewRequest(http.MethodGet, "http://store.example:9091/a", nil)
	if client.CheckRedirect == nil || client.CheckRedirect(next, []*http.Request{first}) == nil {
		t.Error("the redirect to another port is followed")
	}
}

// With no authentication or tenant, a read that asks for sources follows a redirect to another port as any other does.
func TestASourcesReadWithNothingStoredFollowsToAnotherPort(t *testing.T) {
	t.Setenv(storeurl.AllowedHostsEnv, "127.0.0.1")
	second := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {}))
	t.Cleanup(second.Close)
	first := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		http.Redirect(w, r, second.URL+r.URL.Path, http.StatusTemporaryRedirect)
	}))
	t.Cleanup(first.Close)
	l := newLoki(Config{Timeout: 5 * time.Second})
	for name, store := range map[string]Store{"chart values": {URL: first.URL}, "registered": {URL: first.URL, Registered: true}} {
		resp, err := l.sendSources(context.Background(), store, "/loki/api/v1/query_range", url.Values{})
		if err != nil {
			t.Errorf("%s: %v", name, err)
			continue
		}
		_ = resp.Body.Close()
	}
}
