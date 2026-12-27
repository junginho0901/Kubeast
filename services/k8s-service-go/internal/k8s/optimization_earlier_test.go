package k8s

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	appsv1 "k8s.io/api/apps/v1"
	corev1 "k8s.io/api/core/v1"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/client-go/kubernetes"
	"k8s.io/client-go/rest"
)

// earlierCluster serves a Deployment with one running pod and one evicted pod still listed, and a store holding both
// and a pod of the Deployment that is gone; clusters are the values of the store's cluster label, one series set each.
func earlierCluster(t *testing.T, clusters ...string) *Service {
	t.Helper()
	ctrl := true
	rs := appsv1.ReplicaSet{ObjectMeta: metav1.ObjectMeta{Name: "web-7d9f8b6c5d", Namespace: "ns",
		OwnerReferences: []metav1.OwnerReference{{APIVersion: "apps/v1", Kind: "Deployment", Name: "web", Controller: &ctrl}}}}
	running := optPod("web-7d9f8b6c5d-x2x4k", "ReplicaSet", rs.Name, "app", corev1.PodRunning, rl("500m", "512Mi"), nil)
	evicted := optPod("web-evicted", "ReplicaSet", rs.Name, "app", corev1.PodFailed, rl("500m", "512Mi"), nil)
	api := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		switch {
		case strings.HasSuffix(r.URL.Path, "/pods"):
			_ = json.NewEncoder(w).Encode(corev1.PodList{Items: []corev1.Pod{running, evicted}})
		case strings.HasSuffix(r.URL.Path, "/replicasets"):
			_ = json.NewEncoder(w).Encode(appsv1.ReplicaSetList{Items: []appsv1.ReplicaSet{rs}})
		default:
			_, _ = w.Write([]byte(`{"items":[]}`))
		}
	}))
	t.Cleanup(api.Close)
	store := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		cpu := strings.Contains(r.URL.Query().Get("query"), "cpu_usage")
		series := []map[string]any{}
		for _, cluster := range clusters {
			for pod, v := range map[string][2]string{
				running.Name:           {"0.01", "52428800"},
				evicted.Name:           {"0.7", "943718400"},
				"web-6c5b4d7f9b-q8m2z": {"0.9", "419430400"},
			} {
				value := v[1]
				if cpu {
					value = v[0]
				}
				metric := map[string]string{"pod": pod, "container": "app"}
				if cluster != "" {
					metric["cluster"] = cluster
				}
				series = append(series, map[string]any{"metric": metric, "value": []any{1, value}})
			}
		}
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(map[string]any{"status": "success", "data": map[string]any{"resultType": "vector", "result": series}})
	}))
	t.Cleanup(store.Close)
	cs, err := kubernetes.NewForConfig(&rest.Config{Host: api.URL, QPS: -1})
	if err != nil {
		t.Fatal(err)
	}
	s := newPromService(cs, nil)
	bundle := s.defaultBundle.Load()
	bundle.promExt, bundle.prom = &promExternal{baseURL: store.URL}, &promCache{}
	return s
}

// Earlier pods count for the memory peak, listed or gone; CPU is of the running pods only.
func TestOptimizationTakesOnlyMemoryFromEarlierPods(t *testing.T) {
	t.Setenv("PROMETHEUS_ENABLED", "")
	for _, c := range []struct {
		name     string
		clusters []string
		mem      int64
	}{
		{"one cluster", []string{""}, 900 << 20},
		{"store of several clusters", []string{"a", "b"}, 50 << 20},
	} {
		res, err := earlierCluster(t, c.clusters...).CollectOptimization(context.Background(), "ns", 24)
		if err != nil || len(res.Rows) != 1 {
			t.Fatalf("%s: %v %+v", c.name, err, res)
		}
		r := res.Rows[0]
		if r.CPUUsageM == nil || r.MemUsageBytes == nil || *r.CPUUsageM != 10 || *r.MemUsageBytes != c.mem || r.Pods != 1 {
			t.Errorf("%s: %+v", c.name, r)
		}
	}
}

// Series without the cluster label are another group than the ones with it.
func TestOptimizationCountsUnlabelledSeriesAsACluster(t *testing.T) {
	t.Setenv("PROMETHEUS_ENABLED", "")
	res, err := earlierCluster(t, "a", "").CollectOptimization(context.Background(), "ns", 24)
	if err != nil || !res.StoreMixesClusters {
		t.Errorf("mixed: %v %+v", err, res)
	}
}
