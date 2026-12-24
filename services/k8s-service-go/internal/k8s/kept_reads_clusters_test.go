package k8s

import (
	"context"
	"fmt"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"k8s.io/client-go/kubernetes"
	"k8s.io/client-go/rest"

	"github.com/junginho0901/kubeast/services/pkg/auth"
	"github.com/junginho0901/kubeast/services/pkg/cluster"
)

func clusterReader(id string) context.Context {
	p := auth.TokenPayload{UserID: "a", Email: "a@example.com", Perms: auth.PermissionMatrix{"*": {"resource.*.read"}}}
	return cluster.WithID(auth.WithPayload(context.Background(), p), cluster.ID(id))
}

func storeSaying(t *testing.T, series int) *httptest.Server {
	t.Helper()
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		data := fmt.Sprintf(`["pod-%d"]`, series)
		if r.URL.Path != "" && r.URL.Path[len(r.URL.Path)-4:] == "tsdb" {
			data = fmt.Sprintf(`{"headStats":{"numSeries":%d}}`, series)
		}
		_, _ = fmt.Fprintf(w, `{"status":"success","data":%s}`, data)
	}))
	t.Cleanup(srv.Close)
	return srv
}

func forgetTSDB() {
	tsdbMu.Lock()
	defer tsdbMu.Unlock()
	tsdbKept = map[string]tsdbEntry{}
}

func tsdbSeries(t *testing.T, s *Service, ctx context.Context) uint64 {
	t.Helper()
	status, _, err := s.PrometheusTSDBStatus(ctx)
	if err != nil || status == nil || status.Series == nil {
		t.Fatalf("the status: %v %v", status, err)
	}
	return *status.Series
}

// Two clusters whose Prometheus Service has the same name, so its proxy path is the same text: each gets its own.
func TestTheKeptTSDBStatusIsEachClustersOwn(t *testing.T) {
	forgetTSDB()
	t.Setenv("PROMETHEUS_ENABLED", "")
	t.Setenv("PROMETHEUS_CLUSTER_LABEL", "")
	s := &Service{promQ: newPromQueryCache(time.Minute)}
	for i, id := range []string{"c1", "c2"} {
		cs, err := kubernetes.NewForConfig(&rest.Config{Host: storeSaying(t, i+1).URL})
		if err != nil {
			t.Fatal(err)
		}
		s.pool().Add(cluster.ID(id), &clientBundle{clientset: cs, prom: &promCache{}, promSvc: &promServiceInfo{Namespace: "monitoring", Name: "prometheus", Port: 9}})
	}
	if one, two := tsdbSeries(t, s, clusterReader("c1")), tsdbSeries(t, s, clusterReader("c2")); one != 1 || two != 2 {
		t.Fatalf("c1 read %d and c2 read %d, want 1 and 2", one, two)
	}
}

func TestAStoreAtAnotherAddressIsReadAgain(t *testing.T) {
	forgetTSDB()
	t.Setenv("PROMETHEUS_ENABLED", "")
	s := &Service{promQ: newPromQueryCache(time.Minute)}
	for want := 1; want <= 2; want++ {
		s.defaultBundle.Store(&clientBundle{prom: &promCache{}, promExt: &promExternal{baseURL: storeSaying(t, want).URL}})
		if got := tsdbSeries(t, s, metricsReader("a")); got != uint64(want) {
			t.Fatalf("read %d series from the store that holds %d", got, want)
		}
	}
}

func TestKeptNamesAreEachClustersOwn(t *testing.T) {
	t.Setenv("PROMETHEUS_ENABLED", "")
	s := &Service{promQ: newPromQueryCache(time.Minute)}
	for i, id := range []string{"c1", "c2"} {
		s.pool().Add(cluster.ID(id), &clientBundle{prom: &promCache{}, promExt: &promExternal{baseURL: storeSaying(t, i+1).URL}})
	}
	for i, id := range []string{"c1", "c2"} {
		got, err := s.PrometheusLabels(clusterReader(id), "pod", "", time.Hour, 200)
		if err != nil || len(got) != 1 || got[0] != fmt.Sprintf("pod-%d", i+1) {
			t.Fatalf("%s reads %v %v", id, got, err)
		}
	}
}
