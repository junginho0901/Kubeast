package handler

import (
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/junginho0901/kubeast/services/pkg/protectedns"
)

// A resource type that cannot be told, the cluster's API list not having been read, is guarded as a Secret's.
func TestAProtectedReadOfAnUnknownTypeIsASecretRead(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.WriteHeader(http.StatusInternalServerError)
	}))
	t.Cleanup(srv.Close)
	h := metricsHandler(t, srv.URL)
	var got protectedns.Act
	readMetrics(h, "/api/v1/resources/yaml", func(_ http.ResponseWriter, r *http.Request) {
		r.URL.RawQuery = "resource_type=secrets"
		got = h.protectedAct(r, "/api/v1/resources/yaml")
	})
	if got != protectedns.ActSecretRead {
		t.Errorf("act = %v", got)
	}
}
