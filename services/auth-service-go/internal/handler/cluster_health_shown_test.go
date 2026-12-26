package handler

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/junginho0901/kubeast/services/auth-service-go/internal/config"
	"github.com/junginho0901/kubeast/services/pkg/auth"
	"github.com/junginho0901/kubeast/services/pkg/cluster"
)

// With no health check running, a stored "healthy" is the one written at registration or by an old Test, and a stored
// "disconnected" is what the checker left before it was turned off.
func TestListClustersHealthWithChecksOff(t *testing.T) {
	stored := []string{"healthy", "unreachable", "unknown", "disconnected"}
	for _, c := range []struct {
		interval string
		want     []string
	}{
		{"0", []string{"unknown", "unreachable", "unknown", "unknown"}},
		{"-1", []string{"unknown", "unreachable", "unknown", "unknown"}},
		{"60", stored},
		{"", stored},
	} {
		t.Setenv("MC_HEALTHCHECK_INTERVAL_SEC", c.interval)
		h := &ClustersHandler{cfg: config.Load(), listMeta: func(context.Context) ([]cluster.Meta, error) {
			out := []cluster.Meta{}
			for _, s := range stored {
				out = append(out, cluster.Meta{ID: cluster.ID("c-" + s), HealthStatus: s})
			}
			return out, nil
		}}
		r := httptest.NewRequest(http.MethodGet, "/api/v1/clusters", nil)
		r = r.WithContext(auth.WithPayload(r.Context(), auth.TokenPayload{Perms: map[string][]string{"*": {"*"}}}))
		w := httptest.NewRecorder()
		h.ListClusters(w, r)
		var got struct {
			Items []cluster.Meta `json:"items"`
		}
		if err := json.Unmarshal(w.Body.Bytes(), &got); err != nil || len(got.Items) != len(c.want) {
			t.Fatalf("interval %q: %d %s", c.interval, w.Code, w.Body.String())
		}
		for i, m := range got.Items {
			if m.HealthStatus != c.want[i] {
				t.Errorf("interval %q, stored %q: shown %q, want %q", c.interval, stored[i], m.HealthStatus, c.want[i])
			}
		}
	}
}
