package handler

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/go-chi/chi/v5"

	"github.com/junginho0901/kubeast/services/pkg/auth"
	"github.com/junginho0901/kubeast/services/pkg/cluster"
)

// A caller that says which address it showed is answered 409 when the cluster holds another, before anything is
// changed. No registry is set, so a request that got past the check would not come back.
func TestUpdateRefusesCredentialsForAnAddressThatChanged(t *testing.T) {
	const secret = "s3cret-value"
	held := cluster.Meta{
		PrometheusURL: "http://new.example.com:9090", LogSearchURL: "loki+http://new.example.com:3100",
		TraceStoreURL: "tempo+http://new.example.com:3200", TraceStoreClusterValue: "c1",
	}
	bearer := `{"type":"bearer","token":"` + secret + `"}`
	for field, body := range map[string]string{
		"prometheus_url":  `{"prometheus_url_seen":"http://old.example.com:9090","prometheus_auth":` + bearer + `,"kubeconfig":"x"}`,
		"log_search_url":  `{"log_search_url_seen":"","log_search_auth":` + bearer + `}`,
		"trace_store_url": `{"trace_store_url_seen":"tempo+http://old.example.com:3200","trace_store_auth":` + bearer + `}`,
		"url":             `{"url_seen":"http://old.example.com:9090","auth":` + bearer + `}`,
	} {
		store := &memAuditStore{}
		ch := &ClustersHandler{auditStore: store,
			getMeta: func(context.Context, cluster.ID) (*cluster.Meta, error) { m := held; return &m, nil },
			getStore: func(context.Context, cluster.ID, cluster.Signal, string) (*cluster.Store, error) {
				return &cluster.Store{ClusterID: "c1", Signal: cluster.SignalMetrics, Name: "default", URL: held.PrometheusURL}, nil
			}}
		r := httptest.NewRequest(http.MethodPatch, "/api/v1/clusters/c1", strings.NewReader(body))
		route := chi.NewRouteContext()
		route.URLParams.Add("id", "c1")
		ctx := context.WithValue(r.Context(), chi.RouteCtxKey, route)
		r = r.WithContext(auth.WithPayload(ctx, auth.TokenPayload{
			UserID: "a1", Email: "a1@example.com", Perms: auth.PermissionMatrix{"*": {auth.PermClustersUpdate}},
		}))
		w := httptest.NewRecorder()
		if field == "url" {
			ch.UpdateClusterStore(w, r)
		} else {
			ch.UpdateCluster(w, r)
		}
		if w.Code != http.StatusConflict || !strings.Contains(w.Body.String(), `"code":"store_address_changed"`) {
			t.Errorf("%s: %d %s", field, w.Code, w.Body)
		}
		rows, _ := json.Marshal(store.written)
		if said := w.Body.String() + string(rows); strings.Contains(said, secret) || strings.Contains(w.Body.String(), "example.com") {
			t.Errorf("%s: the answer or the audit row holds the credentials or an address", field)
		}
	}
}

// A kubeconfig rotated by the same request is already saved: the answer says so instead of "nothing was saved".
func TestAddressChangedAnswerSaysAReplacedKubeconfig(t *testing.T) {
	for replaced, want := range map[bool]string{false: "nothing was saved", true: "new kubeconfig was saved"} {
		w := httptest.NewRecorder()
		answerAddressChanged(w, replaced)
		if w.Code != http.StatusConflict || !strings.Contains(w.Body.String(), want) ||
			strings.Contains(w.Body.String(), `"kubeconfig_replaced":"true"`) != replaced {
			t.Errorf("replaced %v: %d %s", replaced, w.Code, w.Body)
		}
	}
}
