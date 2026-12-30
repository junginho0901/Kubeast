package k8s_test

import (
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/config"
	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/handler"
	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/k8s"
)

// The workload pages tell their failures apart by status and code, and refuse a value they do not know with a 400.
func TestWorkloadPageHTTPAnswers(t *testing.T) {
	for _, c := range []struct {
		kind, query string
		status      int
		retryAfter  string
		body        string
	}{
		{"too-many", "", 422, "", `{"about":5,"code":"too_many_objects","detail":"more than 3 deployments to list; choose a namespace","max":3}`},
		{"busy", "", 503, "3", `{"code":"busy","detail":"too many clusters are being read at once; try again shortly"}`},
		{"slow", "", 504, "", `{"code":"slow","detail":"the cluster did not list the objects in time"}`},
		{"answered", "?sort=node_name", 400, "", `sort must be one of`},
		{"answered", "?state=idle", 400, "", `state must be one of healthy, degraded, unavailable`},
		{"answered", "?dir=up", 400, "", `dir must be asc or desc`},
		{"answered", "?limit=501", 400, "", `limit must be 1 to 500`},
		{"answered", "?limit=0", 400, "", `limit must be 1 to 500`},
		{"answered", "?state=healthy&sort=updated&dir=desc&limit=500", 200, "", `"total":1,"passive":true}`},
	} {
		t.Run(c.kind+c.query, func(t *testing.T) {
			svc, ctx := k8s.WorkloadPages(t, c.kind)
			rec := httptest.NewRecorder()
			handler.New(svc, config.Config{}, nil).GetDeploymentPage(rec, httptest.NewRequestWithContext(ctx, http.MethodGet, "/api/v1/deployments/page"+c.query, nil))
			got := strings.TrimSpace(rec.Body.String())
			ok := got == c.body
			if c.status == 400 || c.status == 200 {
				ok = strings.Contains(got, c.body)
			}
			if rec.Code != c.status || rec.Header().Get("Retry-After") != c.retryAfter || !ok {
				t.Errorf("%d, Retry-After %q, %s; want %d, %q, %s", rec.Code, rec.Header().Get("Retry-After"), got, c.status, c.retryAfter, c.body)
			}
		})
	}
}
