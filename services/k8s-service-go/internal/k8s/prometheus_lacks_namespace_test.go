package k8s

import (
	"context"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"

	"github.com/junginho0901/kubeast/services/pkg/cluster"
)

// "Out of scope" asks the store for the label names of one selector built from the metric name alone (with a shared
// store's cluster matcher), never for a value of a series, and answers one yes or no: a name with no series and a name
// some namespace's series carry both answer no, so nothing tells whether another namespace has the metric.
func TestTheOutOfScopeProbeAsksLabelNamesOnlyAndAnswersOneBit(t *testing.T) {
	t.Setenv("PROMETHEUS_ENABLED", "")
	t.Setenv("PROMETHEUS_CLUSTER_LABEL", "")
	t.Setenv("PROMETHEUS_TENANT", "")
	var mu sync.Mutex
	var paths, matches []string
	answer := `["__name__","job","instance"]`
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		mu.Lock()
		paths = append(paths, r.URL.Path)
		matches = append(matches, r.URL.Query()["match[]"]...)
		mu.Unlock()
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"status":"success","data":` + answer + `}`))
	}))
	t.Cleanup(srv.Close)
	t.Setenv("PROMETHEUS_URL", srv.URL)
	s := newTestService(t, sharedClusters("c1", "c2"))
	ctx := WithPromNamespaces(cluster.WithID(context.Background(), "c1"), []string{"shop"})

	lacks, known := s.PrometheusLacksNamespace(ctx, "node_load1")
	if !lacks || !known {
		t.Fatalf("a metric whose series carry no namespace label: lacks=%v known=%v", lacks, known)
	}
	answer = `["__name__","namespace","pod"]`
	if lacks, known = s.PrometheusLacksNamespace(ctx, "kube_pod_info"); lacks || !known {
		t.Fatalf("a metric with the label: lacks=%v known=%v", lacks, known)
	}
	answer = `[]`
	if lacks, known = s.PrometheusLacksNamespace(ctx, "no_such_metric"); lacks || !known {
		t.Fatalf("a metric with no series answers like one with the label: lacks=%v known=%v", lacks, known)
	}

	mu.Lock()
	defer mu.Unlock()
	for _, p := range paths {
		if p != "/api/v1/labels" {
			t.Errorf("the probe read %s, not the label names", p)
		}
	}
	for _, m := range matches {
		if strings.Contains(m, "namespace") || strings.Contains(m, "shop") {
			t.Errorf("the probe's selector %q carries the person's namespace scope", m)
		}
		if !strings.Contains(m, `cluster="c1"`) {
			t.Errorf("the probe's selector %q is not narrowed to this cluster", m)
		}
	}
	if len(matches) != 3 {
		t.Errorf("selectors asked: %q", matches)
	}
}
