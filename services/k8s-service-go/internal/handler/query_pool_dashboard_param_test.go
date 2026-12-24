package handler

import (
	"fmt"
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/junginho0901/kubeast/services/pkg/auth"
	"github.com/junginho0901/kubeast/services/pkg/cluster"
)

// A store shared with no cluster value is answered 409 on every route that reads a metrics or log store.
func TestASharedStoreWithoutAValueIsAnswered409(t *testing.T) {
	wrapped := fmt.Errorf("read: %w", cluster.ErrSharedStoreNoValue)
	if got := statusForError(wrapped); got != http.StatusConflict {
		t.Errorf("metrics: %d", got)
	}
	if got := logAnswerStatus(http.StatusBadGateway, wrapped); got != http.StatusConflict {
		t.Errorf("logs: %d", got)
	}
}

// ?dashboard= only picks the pool's own minute and audit folding for a log read, and only for a dashboard the person
// may read: a dashboard they may not read (or none) leaves the read on the console's footing, and a person without
// resource.pod.read is not helped by it either. It never widens what the read may see.
func TestTheDashboardParamOfALogReadNeverReachesPastWhatThePersonMayRead(t *testing.T) {
	dashboards := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		if r.URL.Path == "/api/v1/dashboards/d1/scope" {
			_, _ = w.Write([]byte(`{"id":"d1","scope":{"cluster":"self"}}`))
			return
		}
		w.WriteHeader(http.StatusNotFound)
		_, _ = w.Write([]byte(`{"detail":"No dashboard has this id"}`))
	}))
	t.Cleanup(dashboards.Close)
	pool := NewQueryPool(&Handler{}, QueryPoolOptions{LogReadsPerMinute: 1, DashboardsURL: dashboards.URL})
	ask := func(id string, who auth.TokenPayload) *QueryPool {
		r := logSearchRequestAs("/api/v1/logsearch/query?dashboard="+id, "self", "", who)
		r.Header.Set("Authorization", "Bearer t")
		return pool.forLogRead(r)
	}

	if got := ask("d1", podReader); got.dashboard != "d1" {
		t.Errorf("a dashboard the person may read: %q", got.dashboard)
	}
	if got := ask("d9", podReader); got.dashboard != "" {
		t.Errorf("a dashboard the person may not read was taken: %q", got.dashboard)
	}
	noLogs := auth.TokenPayload{UserID: "u2", Perms: auth.PermissionMatrix{"*": {"resource.node.read"}}}
	if got := ask("d1", noLogs); got.dashboard != "" {
		t.Errorf("a person without resource.pod.read was given the dashboard's footing: %q", got.dashboard)
	}
	if got := ask("", podReader); got.dashboard != "" {
		t.Errorf("no dashboard named: %q", got.dashboard)
	}
	if got := ask("d1", podReader); got == pool {
		t.Error("the pool itself was handed out and then changed for one request")
	}
}
