package k8s

import (
	"context"
	"net/http"
	"net/http/httptest"
	"slices"
	"strings"
	"sync/atomic"
	"testing"
	"time"
)

// A URL store holding several clusters, read for a cluster with no cluster value, says so with its answers. It is asked
// once in ten minutes, and nothing is said when it cannot be read.
func TestStoreOfSeveralClustersIsSaidWithAnswers(t *testing.T) {
	t.Setenv("PROMETHEUS_ENABLED", "")
	for _, c := range []struct {
		name, value, groups string
		status              int
		warns               bool
		asked               int32
	}{
		{"two clusters", "", `{"metric":{"cluster":"a"},"value":[1,"3"]},{"metric":{"cluster":"b"},"value":[1,"2"]}`, 200, true, 1},
		{"one labelled and one not", "", `{"metric":{"cluster":"a"},"value":[1,"3"]},{"metric":{},"value":[1,"2"]}`, 200, true, 1},
		{"one cluster", "", `{"metric":{"cluster":"a"},"value":[1,"3"]}`, 200, false, 1},
		{"no kube_node_info", "", ``, 200, false, 1},
		{"not readable", "", ``, 503, false, 1},
		{"cluster value set", "a", `{"metric":{"cluster":"a"},"value":[1,"3"]},{"metric":{"cluster":"b"},"value":[1,"2"]}`, 200, false, 0},
	} {
		var asked atomic.Int32
		store := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			result := ""
			if strings.HasPrefix(r.URL.Query().Get("query"), "count by (cluster) (kube_node_info") {
				asked.Add(1)
				result = c.groups
				w.WriteHeader(c.status)
			}
			_, _ = w.Write([]byte(`{"status":"success","data":{"resultType":"vector","result":[` + result + `]}}`))
		}))
		s := storeCluster(t)
		bundle := s.defaultBundle.Load()
		bundle.promExt, bundle.prom = &promExternal{baseURL: store.URL, labelValue: c.value}, &promCache{}
		for range 2 {
			cut, err := s.PrometheusInstantCut(context.Background(), "up", time.Time{}, false, 10)
			if err != nil || slices.Contains(cut.Warnings, PrometheusStoreMixedWarning) != c.warns {
				t.Errorf("%s: %v %v", c.name, err, cut.Warnings)
			}
		}
		if got := s.PrometheusStoreNotes(context.Background()); slices.Contains(got, PrometheusStoreMixedWarning) != c.warns {
			t.Errorf("%s: notes %v", c.name, got)
		}
		if asked.Load() != c.asked {
			t.Errorf("%s: asked %d", c.name, asked.Load())
		}
		store.Close()
	}
}

func TestAPersonHeldToNamespacesDoesNotSendTheClusterCount(t *testing.T) {
	t.Setenv("PROMETHEUS_ENABLED", "")
	store := httptest.NewServer(http.HandlerFunc(func(_ http.ResponseWriter, r *http.Request) {
		t.Errorf("asked: %s", r.URL.Query().Get("query"))
	}))
	defer store.Close()
	s := storeCluster(t)
	bundle := s.defaultBundle.Load()
	bundle.promExt, bundle.prom = &promExternal{baseURL: store.URL}, &promCache{}
	if got := s.PrometheusSharedWarning(WithPromNamespaces(context.Background(), []string{"shop"})); got != "" {
		t.Errorf("warning: %q", got)
	}
}
