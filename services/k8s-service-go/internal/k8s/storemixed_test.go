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
			unchecked := c.name == "no kube_node_info" || c.name == "not readable"
			if slices.Contains(cut.Infos, PrometheusStoreUncheckedInfo) != unchecked {
				t.Errorf("%s: infos %v", c.name, cut.Infos)
			}
			ranged, err := s.PrometheusQueryRangeCut(context.Background(), "up", time.Unix(0, 0), time.Unix(60, 0), 60, 10)
			if err != nil || slices.Contains(ranged.Warnings, PrometheusStoreMixedWarning) != c.warns || slices.Contains(ranged.Infos, PrometheusStoreUncheckedInfo) != unchecked {
				t.Errorf("%s: range %v %v %v", c.name, err, ranged.Warnings, ranged.Infos)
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

func TestAFailedClusterCountKeepsWhatWasKnownForTenMinutes(t *testing.T) {
	t.Setenv("PROMETHEUS_ENABLED", "")
	for name, answer := range map[string]struct {
		status int
		body   string
	}{"not readable": {503, ""}, "no kube_node_info": {200, `{"status":"success","data":{"resultType":"vector","result":[]}}`}} {
		var fail atomic.Bool
		store := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
			if fail.Load() {
				w.WriteHeader(answer.status)
				_, _ = w.Write([]byte(answer.body))
				return
			}
			_, _ = w.Write([]byte(`{"status":"success","data":{"resultType":"vector","result":[{"metric":{"cluster":"a"},"value":[1,"1"]},{"metric":{"cluster":"b"},"value":[1,"1"]}]}}`))
		}))
		s := storeCluster(t)
		bundle := s.defaultBundle.Load()
		bundle.promExt, bundle.prom = &promExternal{baseURL: store.URL}, &promCache{}
		if s.PrometheusSharedWarning(context.Background()) != PrometheusStoreMixedWarning {
			t.Fatalf("%s: not seen mixed", name)
		}
		fail.Store(true)
		for key, have := range bundle.storeMixed.until {
			have.until = time.Now().Add(-time.Second)
			bundle.storeMixed.until[key] = have
		}
		if s.PrometheusSharedWarning(context.Background()) != PrometheusStoreMixedWarning {
			t.Errorf("%s: forgot what was known", name)
		}
		for _, have := range bundle.storeMixed.until {
			if left := time.Until(have.until); left < 9*time.Minute {
				t.Errorf("%s: asked again in %s", name, left)
			}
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
