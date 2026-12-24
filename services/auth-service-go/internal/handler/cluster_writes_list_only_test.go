package handler

import (
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/junginho0901/kubeast/services/pkg/auth"
)

// A holder of admin.clusters.list alone (the Stores window's reader) sees the registry and can change nothing in it: each
// write route of a cluster asks its own permission in the handler, so the Admin > Clusters buttons that write are only a
// convenience of the screen (the page hides them without the permission) and not what keeps the registry safe.
func TestClusterWrites_ListOnlyHolderIsRefused(t *testing.T) {
	store := &memAuditStore{}
	ch := &ClustersHandler{auditStore: store}
	cases := []struct {
		name, method, path, perm string
		call                     http.HandlerFunc
	}{
		{"register", http.MethodPost, "/api/v1/clusters", auth.PermClustersCreate, ch.RegisterCluster},
		{"update", http.MethodPatch, "/api/v1/clusters/c1", auth.PermClustersUpdate, ch.UpdateCluster},
		{"delete", http.MethodDelete, "/api/v1/clusters/c1", auth.PermClustersDelete, ch.DeleteCluster},
		{"add a store", http.MethodPost, "/api/v1/clusters/c1/stores", auth.PermClustersUpdate, ch.CreateClusterStore},
		{"change a store", http.MethodPatch, "/api/v1/clusters/c1/stores/logs/main", auth.PermClustersUpdate, ch.UpdateClusterStore},
		{"delete a store", http.MethodDelete, "/api/v1/clusters/c1/stores/logs/main", auth.PermClustersUpdate, ch.DeleteClusterStore},
	}
	for _, c := range cases {
		store.written = nil
		r := httptest.NewRequest(c.method, c.path, nil)
		r = r.WithContext(auth.WithPayload(r.Context(), auth.TokenPayload{
			UserID: "l1", Email: "l1@example.com",
			Perms: auth.PermissionMatrix{"*": {auth.PermClustersList, "menu.dashboard"}},
		}))
		w := httptest.NewRecorder()
		c.call(w, r)
		if w.Code != http.StatusForbidden {
			t.Errorf("%s: status %d, want 403", c.name, w.Code)
			continue
		}
		if len(store.written) != 1 || store.written[0].TargetID != c.perm {
			t.Errorf("%s: want one denied row for %s, got %d rows", c.name, c.perm, len(store.written))
		}
	}
}
