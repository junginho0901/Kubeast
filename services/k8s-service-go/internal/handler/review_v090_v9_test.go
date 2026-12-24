package handler

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/junginho0901/kubeast/services/pkg/auth"
)

// A dashboard of every cluster is stored and answered by dashboards-service with scope.cluster "*": its model refuses
// an empty one (dashboards-service internal/model/validate.go:157, `is required (a cluster ID or "*")`) and its import
// writes "*" when none is asked (internal/api/transfer.go:141-144). A log read on the pool made for such a dashboard,
// which the person may read, is one made for a dashboard they may read, as dashboardReads says ("whose scope is the
// read's cluster or any"): one folded row a window and the pool's own minute. dashboardReads.ask takes "" or the
// read's cluster only (query_pool_dashboards.go:135), so the read keeps the console's rules: a row a read and the log
// search's 5 a minute. A reader of the whole cluster and a grant limited to namespaces are both asked.
func TestReviewV9_ALogReadForADashboardOfEveryClusterTakesThePoolsRules(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/api/v1/dashboards/d-every/scope" || !strings.HasPrefix(r.Header.Get("Authorization"), "Bearer token-of-") {
			w.WriteHeader(http.StatusNotFound)
			_, _ = w.Write([]byte(`{"detail":"Not found"}`))
			return
		}
		_ = json.NewEncoder(w).Encode(map[string]interface{}{"id": "d-every", "scope": map[string]string{"cluster": "*"}})
	}))
	t.Cleanup(srv.Close)
	for _, p := range []auth.TokenPayload{logqlUser, logsHeldToAppsWeb} {
		f, pool := newPoolLogs(t, QueryPoolOptions{NamespaceScope: true, LogReadsPerMinute: 1000, LogAuditWindow: 5 * time.Minute, DashboardsURL: srv.URL})
		target := logqlTarget("/api/v1/logsearch/query", `{app="web"}`, "&since=1h&dashboard=d-every")
		for i := 0; i < 8; i++ {
			if w := poolLog(pool.LogQL, target, p); w.Code != http.StatusOK {
				t.Fatalf("%s read %d of a dashboard of every cluster: %d %s, want 200 under the pool's minute (the log search's own is 5)", p.UserID, i+1, w.Code, w.Body)
			}
		}
		if len(f.store.rows) != 1 || !strings.Contains(string(f.store.rows[0].After), `"dashboard":"d-every"`) {
			t.Fatalf("%s: %d rows for 8 reads, want one row of the fold naming the dashboard", p.UserID, len(f.store.rows))
		}
	}
}
