package k8s

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"

	appsv1 "k8s.io/api/apps/v1"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/client-go/kubernetes"
	"k8s.io/client-go/rest"
)

// daemonSetAPI answers the device plugin reads: a list of kube-amd-gpu's DaemonSets, and 404 for every DaemonSet asked
// for by name. It counts the requests.
type daemonSetAPI struct {
	mu       sync.Mutex
	amd      []string
	requests []string
}

func (a *daemonSetAPI) serve(t *testing.T) *Service {
	t.Helper()
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		a.mu.Lock()
		a.requests = append(a.requests, r.URL.Path)
		a.mu.Unlock()
		w.Header().Set("Content-Type", "application/json")
		if r.URL.Path == "/apis/apps/v1/namespaces/kube-amd-gpu/daemonsets" {
			list := appsv1.DaemonSetList{TypeMeta: metav1.TypeMeta{Kind: "DaemonSetList", APIVersion: "apps/v1"}}
			for _, name := range a.amd {
				list.Items = append(list.Items, appsv1.DaemonSet{
					ObjectMeta: metav1.ObjectMeta{Name: name, Namespace: "kube-amd-gpu"},
					Status:     appsv1.DaemonSetStatus{DesiredNumberScheduled: 4, NumberReady: 3, NumberAvailable: 3},
				})
			}
			_ = json.NewEncoder(w).Encode(list)
			return
		}
		w.WriteHeader(http.StatusNotFound)
		_, _ = w.Write([]byte(`{"kind":"Status","apiVersion":"v1","status":"Failure","reason":"NotFound","code":404}`))
	}))
	t.Cleanup(srv.Close)
	k, err := kubernetes.NewForConfig(&rest.Config{Host: srv.URL})
	if err != nil {
		t.Fatal(err)
	}
	s := &Service{}
	s.defaultBundle.Store(&clientBundle{clientset: k})
	return s
}

// AMD's GPU Operator names its device plugin after the DeviceConfig: the Helm chart's default DeviceConfig "default"
// gives default-device-plugin, the example's gpu-operator-device-plugin, another name <name>-device-plugin.
func TestDevicePlugins_AMDOperatorPluginIsNamedAfterItsDeviceConfig(t *testing.T) {
	for _, c := range []struct {
		daemonSets []string
		want       string
	}{
		{[]string{"default-node-labeller", "default-device-plugin", "default-metrics-exporter"}, "default-device-plugin"},
		{[]string{"gpu-operator-device-plugin", "gpu-operator-node-labeller"}, "gpu-operator-device-plugin"},
		{[]string{"zeta-device-plugin", "gpu-operator-device-plugin", "default-device-plugin"}, "default-device-plugin"},
		{[]string{"zeta-device-plugin", "gpu-operator-device-plugin"}, "gpu-operator-device-plugin"},
		{[]string{"mi300-node-labeller", "zeta-device-plugin", "mi300-device-plugin"}, "mi300-device-plugin"},
		{[]string{"default-node-labeller", "-device-plugin", "device-plugin"}, ""},
		{nil, ""},
	} {
		api := &daemonSetAPI{amd: c.daemonSets}
		got := getDevicePlugins(context.Background(), api.serve(t))["AMD"]
		if c.want == "" {
			if got != nil {
				t.Errorf("%v: found %v, want none", c.daemonSets, got)
			}
			continue
		}
		if got == nil || got["name"] != c.want || got["namespace"] != "kube-amd-gpu" || got["desired"] != int32(4) || got["ready"] != int32(3) {
			t.Errorf("%v: found %v, want %s", c.daemonSets, got, c.want)
		}
	}
}

// Reading the operator's namespace takes one list where the example's name took one get: a cluster without any device
// plugin is asked as many times as before (NVIDIA's six names, AMD's two names and the list, Intel's three names).
func TestDevicePlugins_AMDOperatorListAsksNoMoreThanBefore(t *testing.T) {
	api := &daemonSetAPI{}
	if got := getDevicePlugins(context.Background(), api.serve(t)); len(got) != 0 {
		t.Fatalf("plugins %v, want none", got)
	}
	amdNamespace := 0
	for _, p := range api.requests {
		if strings.Contains(p, "/namespaces/kube-amd-gpu/") {
			amdNamespace++
		}
	}
	if len(api.requests) != 12 || amdNamespace != 1 {
		t.Errorf("%d requests (%d in kube-amd-gpu), want 12 (1): %v", len(api.requests), amdNamespace, api.requests)
	}
}
