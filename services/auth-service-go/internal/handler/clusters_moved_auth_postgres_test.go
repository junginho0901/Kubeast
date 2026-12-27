package handler

import (
	"context"
	"errors"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/go-chi/chi/v5"

	"github.com/junginho0901/kubeast/services/pkg/auth"
	"github.com/junginho0901/kubeast/services/pkg/cluster"
)

// These run against the PostgreSQL named by DBMIGRATE_TEST_DATABASE_URL (skipped when unset).

func patchStoreAs(h *ClustersHandler, id cluster.ID, signal, name, body string) *httptest.ResponseRecorder {
	r := httptest.NewRequest(http.MethodPatch, "/api/v1/clusters/"+string(id)+"/stores/"+signal+"/"+name, strings.NewReader(body))
	r = r.WithContext(auth.WithPayload(r.Context(), auth.TokenPayload{
		UserID: "a1", Email: "admin@example.com", Perms: auth.PermissionMatrix{"*": {auth.PermClustersUpdate}},
	}))
	rc := chi.NewRouteContext()
	rc.URLParams.Add("id", string(id))
	rc.URLParams.Add("signal", signal)
	rc.URLParams.Add("name", name)
	r = r.WithContext(context.WithValue(r.Context(), chi.RouteCtxKey, rc))
	w := httptest.NewRecorder()
	h.UpdateClusterStore(w, r)
	return w
}

func wantStatus(t *testing.T, what string, w *httptest.ResponseRecorder, status int) {
	t.Helper()
	if w.Code != status {
		t.Errorf("%s: %d %s, want %d", what, w.Code, w.Body, status)
	}
}

// The old columns: a new host is refused, also after the URL was cleared; a path, another spelling of the address, and a
// new or removed header go through.
func TestUpdateCluster_StoredHeaderDoesNotFollowTheAddress(t *testing.T) {
	h, _, _, id := labelNamesHandler(t)
	wantStatus(t, "set", patchClusterAs(h, id, `{"prometheus_url":"http://prom.example.com:9090","prometheus_auth":{"type":"bearer","token":"t"}}`), 200)
	wantStatus(t, "other host", patchClusterAs(h, id, `{"prometheus_url":"http://other.example.com:9090"}`), 400)
	wantStatus(t, "path", patchClusterAs(h, id, `{"prometheus_url":"http://prom.example.com:9090/select"}`), 200)
	wantStatus(t, "spelling", patchClusterAs(h, id, `{"prometheus_url":"http://PROM.example.com.:9090/select"}`), 200)
	wantStatus(t, "clear", patchClusterAs(h, id, `{"prometheus_url":""}`), 200)
	wantStatus(t, "name again", patchClusterAs(h, id, `{"prometheus_url":"http://other.example.com:9090"}`), 400)
	wantStatus(t, "with a header", patchClusterAs(h, id, `{"prometheus_url":"http://other.example.com:9090","prometheus_auth":{"type":"bearer","token":"u"}}`), 200)
	wantStatus(t, "without one", patchClusterAs(h, id, `{"prometheus_url":"http://third.example.com:9090","prometheus_auth":{"type":"none"}}`), 200)
	wantStatus(t, "no header stored", patchClusterAs(h, id, `{"prometheus_url":"http://fourth.example.com:9090"}`), 200)
}

// The transaction refuses it too, when the cluster the handler read says there is no header.
func TestUpdateCluster_StoredHeaderCheckedInTheRowChange(t *testing.T) {
	h, _, _, id := labelNamesHandler(t)
	wantStatus(t, "set", patchClusterAs(h, id, `{"log_search_url":"loki+http://loki.example.com:3100","log_search_auth":{"type":"bearer","token":"t"}}`), 200)
	h.getMeta = func(context.Context, cluster.ID) (*cluster.Meta, error) { return &cluster.Meta{}, nil }
	wantStatus(t, "stale read", patchClusterAs(h, id, `{"log_search_url":"loki+http://other.example.com:3100"}`), 400)
}

// The store table: the same.
func TestUpdateClusterStore_StoredHeaderDoesNotFollowTheAddress(t *testing.T) {
	h, _, _, id := labelNamesHandler(t)
	wantStatus(t, "set", patchClusterAs(h, id, `{"prometheus_url":"http://prom.example.com:9090","prometheus_auth":{"type":"bearer","token":"t"}}`), 200)
	wantStatus(t, "other port", patchStoreAs(h, id, "metrics", "default", `{"url":"http://prom.example.com:9091"}`), 400)
	wantStatus(t, "path", patchStoreAs(h, id, "metrics", "default", `{"url":"http://prom.example.com:9090/x"}`), 200)
	// Two requests that overlap: the one that read the store first is refused (the row's version), not written over it.
	read, err := h.registry.GetStore(context.Background(), id, cluster.SignalMetrics, "default")
	if err != nil {
		t.Fatal(err)
	}
	wantStatus(t, "in between", patchStoreAs(h, id, "metrics", "default", `{"auth":{"type":"bearer","token":"v"}}`), 200)
	read.URL = "http://other.example.com:9090"
	if _, err := h.registry.ReplaceStore(context.Background(), *read, cluster.SecretWrites{}); !errors.Is(err, cluster.ErrStoreChanged) {
		t.Errorf("a change of a store read before: %v, want ErrStoreChanged", err)
	}
	wantStatus(t, "with a header", patchStoreAs(h, id, "metrics", "default", `{"url":"http://other.example.com:9090","auth":{"type":"bearer","token":"u"}}`), 200)
	wantStatus(t, "removed", patchStoreAs(h, id, "metrics", "default", `{"url":"http://third.example.com:9090","auth":{"type":"none"}}`), 200)
}

// An auth sent alone is refused when the address changed after the request read the cluster.
func TestUpdateCluster_AuthAloneIsForTheAddressItRead(t *testing.T) {
	h, _, _, id := labelNamesHandler(t)
	wantStatus(t, "address", patchClusterAs(h, id, `{"prometheus_url":"http://other.example.com:9090"}`), 200)
	h.getMeta = func(context.Context, cluster.ID) (*cluster.Meta, error) {
		return &cluster.Meta{PrometheusURL: "http://prom.example.com:9090"}, nil
	}
	wantStatus(t, "auth alone", patchClusterAs(h, id, `{"prometheus_auth":{"type":"bearer","token":"t"}}`), 409)
}

// The address the caller showed is held to the row and to the store, and a right one saves.
func TestUpdateCluster_SeenAddress(t *testing.T) {
	h, _, _, id := labelNamesHandler(t)
	wantStatus(t, "address", patchClusterAs(h, id, `{"prometheus_url":"http://prom.example.com:9090"}`), 200)
	wantStatus(t, "old seen", patchClusterAs(h, id, `{"prometheus_url_seen":"http://old.example.com:9090","prometheus_auth":{"type":"bearer","token":"t"}}`), 409)
	wantStatus(t, "old seen, store", patchStoreAs(h, id, "metrics", "default", `{"url_seen":"http://old.example.com:9090","auth":{"type":"bearer","token":"t"}}`), 409)
	wantStatus(t, "seen as held", patchClusterAs(h, id, `{"prometheus_url_seen":"http://prom.example.com:9090","prometheus_auth":{"type":"bearer","token":"t"}}`), 200)
}
