package handler

import (
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"testing"

	apierrors "k8s.io/apimachinery/pkg/api/errors"

	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/alerts"
	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/k8s"
	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/logsearch"
	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/profiles"
	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/traces"
	"github.com/junginho0901/kubeast/services/pkg/auth"
)

// The console reads a 401 as the person's sign-in being over, so only the console's own refusals are one: what a
// cluster or a connected store refuses is a 502.
func TestOnlyTheConsolesOwnRefusalIsA401(t *testing.T) {
	h := &Handler{}
	noSignIn := httptest.NewRequest(http.MethodGet, "/", nil)
	for _, tc := range []struct {
		name string
		err  error
		want int
	}{
		{"no sign-in on a permission check", h.requirePermission(noSignIn, "admin.clusters.update"), http.StatusUnauthorized},
		{"no sign-in on a cluster permission check", h.requirePermissionForCluster(noSignIn, "resource.pod.read"), http.StatusUnauthorized},
		{"no sign-in on a restart", h.requireRestartPermission(noSignIn, "deployments"), http.StatusUnauthorized},
		{"no person to act as", k8s.ErrNoUser, http.StatusUnauthorized},
		{"cluster refuses the credentials", apierrors.NewUnauthorized("token expired"), http.StatusBadGateway},
		{"cluster refuses them, wrapped", fmt.Errorf("list pods: %w", apierrors.NewUnauthorized("Unauthorized")), http.StatusBadGateway},
		{"chart registry refuses", errors.New("GET https://registry.example/v2/: unauthorized: authentication required"), http.StatusBadGateway},
	} {
		if got := statusForError(tc.err); got != tc.want {
			t.Errorf("%s: statusForError(%v) = %d, want %d", tc.name, tc.err, got, tc.want)
		}
	}
	for name, got := range map[string]int{
		"logs":            logReadStatus(&logsearch.StoreError{Status: http.StatusUnauthorized}),
		"traces":          traceReadStatus(&traces.StoreError{Status: http.StatusUnauthorized}),
		"profiles":        profileReadStatus(&profiles.StoreError{Status: http.StatusUnauthorized}),
		"network monitor": nfmStatus(errors.New("UnrecognizedClientException: the security token is expired")),
	} {
		if got != http.StatusBadGateway {
			t.Errorf("%s store refusing: %d, want 502", name, got)
		}
	}
	w := httptest.NewRecorder()
	alertStoreError(w, &alerts.StoreError{Status: http.StatusUnauthorized})
	if w.Code != http.StatusBadGateway {
		t.Errorf("alert store refusing: %d, want 502", w.Code)
	}
}

// A registered cluster whose API server refuses the credentials Kubeast holds (an expired token): the reads say which
// cluster and carry a code the console puts in the person's language, and nothing of the server's address or words.
func TestAClusterRefusingItsCredentialsIsNamedNotASignOut(t *testing.T) {
	api := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(http.StatusUnauthorized)
		_, _ = w.Write([]byte(`{"kind":"Status","apiVersion":"v1","status":"Failure","message":"Unauthorized","reason":"Unauthorized","code":401}`))
	}))
	defer api.Close()
	h := metricsHandler(t, api.URL)
	everything := auth.TokenPayload{UserID: "u1", Perms: auth.PermissionMatrix{"*": {"*"}}}
	for target, read := range map[string]http.HandlerFunc{
		"/api/v1/cluster/overview": h.GetOverview,
		"/api/v1/cluster-counts":   h.GetClusterCounts,
		"/api/v1/namespaces":       h.GetNamespaces,
	} {
		req := httptest.NewRequest(http.MethodGet, target+"?cluster=c1", nil)
		req = req.WithContext(auth.WithPayload(req.Context(), everything))
		w := httptest.NewRecorder()
		h.ClusterMiddleware(read).ServeHTTP(w, req)
		var body map[string]string
		_ = json.Unmarshal(w.Body.Bytes(), &body)
		want := map[string]string{
			"code":    "cluster_credentials_refused",
			"cluster": "c1",
			"detail":  "cluster c1 refused Kubeast's credentials: an administrator has to replace its kubeconfig or token (Admin → Clusters)",
		}
		if w.Code != http.StatusBadGateway || fmt.Sprint(body) != fmt.Sprint(want) {
			t.Errorf("%s: %d %s", target, w.Code, w.Body)
		}
	}
}
