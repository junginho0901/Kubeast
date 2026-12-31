package k8s_test

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/config"
	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/handler"
	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/k8s"
	"github.com/junginho0901/kubeast/services/pkg/auth"
)

// A cluster that refuses Kubeast's credentials is a 502 with its own code on a passive read too, never a sign-out.
func TestPassivePodPageSaysAClusterRefusedTheCredentials(t *testing.T) {
	svc, ctx := k8s.PassivePods(t, "refused")
	rec := httptest.NewRecorder()
	rec.Header().Set(auth.HeaderAccess, auth.Access{Cluster: "default"}.Header()) // as ClusterMiddleware stamps it
	handler.New(svc, config.Config{}, nil).GetPodPage(rec, httptest.NewRequestWithContext(ctx, http.MethodGet, "/api/v1/pods/page?passive=1&limit=50", nil))
	var body map[string]string
	if err := json.Unmarshal(rec.Body.Bytes(), &body); err != nil {
		t.Fatal(err)
	}
	if rec.Code != http.StatusBadGateway || body["code"] != "cluster_credentials_refused" || body["cluster"] != "default" {
		t.Errorf("%d %s", rec.Code, rec.Body)
	}
}

// GET /api/v1/pods/page?passive=1 tells its three failures apart by status and code.
func TestPassivePodPageHTTPAnswers(t *testing.T) {
	for _, c := range []struct {
		kind       string
		status     int
		retryAfter string
		body       string
	}{
		{"too-many", 422, "", `{"about":5,"code":"too_many_pods","detail":"more than 3 pods to list; choose a namespace","max":3}`},
		{"too-many-no-count", 422, "", `{"code":"too_many_pods","detail":"more than 3 pods to list; choose a namespace","max":3}`},
		{"busy", 503, "3", `{"code":"busy","detail":"too many clusters are being read at once; try again shortly"}`},
		{"slow", 504, "", `{"code":"slow","detail":"the cluster did not list its pods in time"}`},
	} {
		t.Run(c.kind, func(t *testing.T) {
			svc, ctx := k8s.PassivePods(t, c.kind)
			rec := httptest.NewRecorder()
			handler.New(svc, config.Config{}, nil).GetPodPage(rec, httptest.NewRequestWithContext(ctx, http.MethodGet, "/api/v1/pods/page?passive=1&limit=50", nil))
			if got := strings.TrimSpace(rec.Body.String()); rec.Code != c.status || rec.Header().Get("Retry-After") != c.retryAfter || got != c.body {
				t.Errorf("%d, Retry-After %q, %s; want %d, %q, %s", rec.Code, rec.Header().Get("Retry-After"), got, c.status, c.retryAfter, c.body)
			}
		})
	}
	// only passive=1 is a passive read
	svc, ctx := k8s.PassivePods(t, "answered")
	for query, passive := range map[string]bool{"passive=1": true, "passive=0": false, "passive=true": false, "": false} {
		rec := httptest.NewRecorder()
		handler.New(svc, config.Config{}, nil).GetPodPage(rec, httptest.NewRequestWithContext(ctx, http.MethodGet, "/api/v1/pods/page?"+query, nil))
		body := rec.Body.String()
		if rec.Code != http.StatusOK || strings.Contains(body, `"passive":true`) != passive || strings.Contains(body, `"health":"`) != passive {
			t.Errorf("%q: %d %s", query, rec.Code, body)
		}
	}
}
