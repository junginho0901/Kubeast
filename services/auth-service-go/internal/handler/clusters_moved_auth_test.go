package handler

import (
	"context"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/junginho0901/kubeast/services/pkg/auth"
	"github.com/junginho0901/kubeast/services/pkg/cluster"
)

// A new address at another scheme, host or port is refused while a header is stored and the request names no auth. No
// registry is set, so a request that got past the check would not come back.
func TestUpdateClusterRefusesAnAddressThatWouldTakeTheStoredHeader(t *testing.T) {
	held := cluster.Meta{
		PrometheusURL: "http://prom.example.com:9090", PrometheusAuth: true,
		LogSearchURL: "loki+http://loki.example.com:3100", LogSearchAuth: true,
		TraceStoreAuth: true, // the URL was cleared before and the header stayed
	}
	for field, body := range map[string]string{
		"prometheus_url":  `{"prometheus_url":"http://other.example.com:9090"}`,
		"log_search_url":  `{"log_search_url":"loki+https://loki.example.com:3100"}`,
		"trace_store_url": `{"trace_store_url":"tempo+http://tempo.example.com:3200","trace_store_cluster_value":"c1"}`,
	} {
		store := &memAuditStore{}
		ch := &ClustersHandler{auditStore: store, getMeta: func(context.Context, cluster.ID) (*cluster.Meta, error) {
			m := held
			return &m, nil
		}}
		r := httptest.NewRequest(http.MethodPatch, "/api/v1/clusters/c1", strings.NewReader(body))
		r = r.WithContext(auth.WithPayload(r.Context(), auth.TokenPayload{
			UserID: "a1", Email: "a1@example.com", Perms: auth.PermissionMatrix{"*": {auth.PermClustersUpdate}},
		}))
		w := httptest.NewRecorder()
		ch.UpdateCluster(w, r)
		if w.Code != http.StatusBadRequest || !strings.Contains(w.Body.String(), field+": the stored credentials") {
			t.Errorf("%s: %d %s", body, w.Code, w.Body)
		}
		if strings.Contains(w.Body.String(), "example.com") {
			t.Errorf("%s: the answer repeats the address", field)
		}
	}
}
