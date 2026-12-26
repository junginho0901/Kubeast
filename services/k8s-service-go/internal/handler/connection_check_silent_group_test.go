package handler

import (
	"context"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/connectioncheck"
	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/k8s"
	"github.com/junginho0901/kubeast/services/pkg/auth"
)

// A metrics API that is registered and does not answer is not "not served", and nothing is to be installed.
func TestConnectionCheck_ASilentMetricsAPIIsNotMissing(t *testing.T) {
	api := &fakeAPI{stores: true}
	silent := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		switch r.URL.Path {
		case "/apis":
			_, _ = io.WriteString(w, `{"kind":"APIGroupList","apiVersion":"v1","groups":[{"name":"metrics.k8s.io","versions":[{"groupVersion":"metrics.k8s.io/v1beta1","version":"v1beta1"}],"preferredVersion":{"groupVersion":"metrics.k8s.io/v1beta1","version":"v1beta1"}}]}`)
		case "/apis/metrics.k8s.io/v1beta1":
			w.WriteHeader(http.StatusServiceUnavailable)
		default:
			api.ServeHTTP(w, r)
		}
	}))
	t.Cleanup(silent.Close)
	blob := strings.Replace(middlewareKubeconfig, "https://127.0.0.1:6443", silent.URL, 1)
	svc, err := k8s.NewService(context.Background(), canIRegistry{blob: blob}, false, nil, k8s.ServiceOptions{})
	if err != nil {
		t.Fatal(err)
	}
	h := &Handler{svc: svc}
	forgetConnectionChecks()
	row := checkRow(decodeCheck(t, askConnectionCheck(h, auth.PermClustersCreate)), "metrics_server")
	if row.State != connectioncheck.Warn || row.Fix != nil || strings.Contains(row.Detail, "not served") {
		t.Fatalf("row = %+v", row)
	}
}
