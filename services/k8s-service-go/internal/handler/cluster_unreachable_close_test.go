package handler

import (
	"context"
	"io"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/k8s"
	"github.com/junginho0901/kubeast/services/pkg/auth"
)

// The gateway keeps its connection to one replica: the answer of a replica that cannot reach the cluster
// ends that connection, so that the next try can reach another replica.
func TestClusterMiddlewareUnreachableAnswerEndsTheConnection(t *testing.T) {
	svc, err := k8s.NewService(context.Background(), middlewareRegistry{}, false, nil, k8s.ServiceOptions{BreakerFails: 1, BreakerOpen: time.Minute})
	if err != nil {
		t.Fatal(err)
	}
	h := &Handler{svc: svc}
	mw := h.ClusterMiddleware(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) { _, _ = w.Write([]byte("[]")) }))
	p := auth.TokenPayload{UserID: "u1", Perms: auth.PermissionMatrix{"known": {"resource.*.read"}}}
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		mw.ServeHTTP(w, r.WithContext(auth.WithPayload(r.Context(), p)))
	}))
	defer srv.Close()
	ask := func() (status int, ends bool) {
		resp, err := srv.Client().Get(srv.URL + "/api/v1/namespaces/shop/pods?cluster=known")
		if err != nil {
			t.Fatal(err)
		}
		defer resp.Body.Close()
		_, _ = io.Copy(io.Discard, resp.Body)
		return resp.StatusCode, resp.Close
	}
	if status, ends := ask(); status != http.StatusOK || ends {
		t.Fatalf("reachable: status %d, connection ends %v", status, ends)
	}
	svc.MarkClusterDown("known")
	if status, ends := ask(); status != http.StatusServiceUnavailable || !ends {
		t.Fatalf("unreachable: status %d, connection ends %v", status, ends)
	}
}
