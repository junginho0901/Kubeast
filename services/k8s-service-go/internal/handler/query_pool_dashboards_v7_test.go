package handler

import (
	"context"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"github.com/junginho0901/kubeast/services/pkg/auth"
)

// A question cut by the person leaving is no answer of dashboards-service: it is not kept as a no, so the next read of
// the same dashboard asks again at once (V7 review, L3).
func TestAQuestionTheCallerCutShortIsNotKeptAsANo(t *testing.T) {
	d := newDashboardsService(t)
	reads := newDashboardReads(d.url, "kubeast.token")
	clock := time.Unix(1764800000, 0)
	reads.now = func() time.Time { return clock }
	p := auth.TokenPayload{UserID: "u1", Perms: auth.PermissionMatrix{"self": {"resource.dashboard.read"}}}
	ask := func(ctx context.Context) bool {
		r := httptest.NewRequest(http.MethodGet, "/api/v1/logsearch/query?dashboard=d1", nil).WithContext(ctx)
		r.Header.Set("Authorization", "Bearer token-of-u1")
		return reads.readable(r.WithContext(context.WithValue(r.Context(), auth.TokenPayloadContextKey(), p)), "d1", "self")
	}
	gone, cancel := context.WithCancel(context.Background())
	cancel()
	if ask(gone) {
		t.Fatal("a cut question read as a yes")
	}
	clock = clock.Add(time.Second)
	if !ask(context.Background()) {
		t.Fatal("the cut question was kept as a no")
	}
}

// A person who may not read pod logs makes the pool ask dashboards-service nothing (V7 review, L4).
func TestAPersonWhoMayNotReadLogsAsksDashboardsServiceNothing(t *testing.T) {
	_, pool, d := newPoolLogsForDashboards(t, QueryPoolOptions{LogReadsPerMinute: 1000, LogAuditWindow: 5 * time.Minute})
	noLogs := auth.TokenPayload{UserID: "n1", Perms: auth.PermissionMatrix{"*": {"resource.node.read"}}}
	for _, id := range []string{"r1", "r2", "d1"} {
		w := poolLog(pool.LogQL, logqlTarget("/api/v1/logsearch/query", `{app="web"}`, "&since=1h&dashboard="+id), noLogs)
		if w.Code != http.StatusForbidden {
			t.Fatalf("%s: %d %s, want 403", id, w.Code, w.Body)
		}
	}
	if d.questions() != 0 {
		t.Fatalf("dashboards-service was asked %d times", d.questions())
	}
}
