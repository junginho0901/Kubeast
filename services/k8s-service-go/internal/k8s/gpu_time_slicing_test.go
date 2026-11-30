package k8s

import (
	"context"
	"reflect"
	"strings"
	"testing"

	appsv1 "k8s.io/api/apps/v1"
	corev1 "k8s.io/api/core/v1"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
)

const timeSlicingAny = `version: v1
flags:
  migStrategy: none
sharing:
  timeSlicing:
    resources:
    - name: nvidia.com/gpu
      replicas: 4
`

func timeSlicingCM(ns, name string) corev1.ConfigMap {
	return corev1.ConfigMap{ObjectMeta: metav1.ObjectMeta{Name: name, Namespace: ns}, Data: map[string]string{"any": timeSlicingAny}}
}

func nvidiaPlugin(ns, name string) appsv1.DaemonSet {
	return appsv1.DaemonSet{ObjectMeta: metav1.ObjectMeta{Name: name, Namespace: ns}, Status: appsv1.DaemonSetStatus{DesiredNumberScheduled: 1, NumberReady: 1, NumberAvailable: 1}}
}

// configMapGets counts the ConfigMaps asked for by name.
func (a *listAPI) configMapGets() int {
	a.mu.Lock()
	defer a.mu.Unlock()
	n := 0
	for _, p := range a.paths {
		if strings.Contains(p, "/configmaps/") {
			n++
		}
	}
	return n
}

// Time-slicing is found the two ways NVIDIA's documents set it up: by the ConfigMap names of the GPU Operator's
// examples and the device plugin chart's README, in the namespace the plugin runs in, and by GPU Feature Discovery's
// nvidia.com/gpu.replicas label. The nine places read before are still read first, and the plugin's namespace is
// asked only when the labels say the GPUs are shared or no NVIDIA node carries them.
func TestGPUDashboard_TimeSlicingByNameBesideThePluginAndByLabel(t *testing.T) {
	gfd := func(replicas string) map[string]string {
		return map[string]string{"nvidia.com/gpu.product": "Tesla-T4-SHARED", "nvidia.com/gpu.replicas": replicas}
	}
	operatorPlugin := nvidiaPlugin("gpu-operator", "nvidia-device-plugin-daemonset")
	cases := []struct {
		name    string
		labels  map[string]string
		objects map[string]any
		enabled bool
		config  map[string]interface{}
		gets    int
	}{
		{
			name:   "GPU Operator example time-slicing-config-all, labels say four",
			labels: gfd("4"),
			objects: map[string]any{
				"/apis/apps/v1/namespaces/gpu-operator/daemonsets/nvidia-device-plugin-daemonset": operatorPlugin,
				"/api/v1/namespaces/gpu-operator/configmaps/time-slicing-config-all":              timeSlicingCM("gpu-operator", "time-slicing-config-all"),
			},
			enabled: true,
			config:  map[string]interface{}{"name": "time-slicing-config-all", "namespace": "gpu-operator", "config_key": "any", "replicas": 4},
			gets:    10,
		},
		{
			name:   "GPU Operator example time-slicing-config-fine",
			labels: gfd("4"),
			objects: map[string]any{
				"/apis/apps/v1/namespaces/gpu-operator/daemonsets/nvidia-device-plugin-daemonset": operatorPlugin,
				"/api/v1/namespaces/gpu-operator/configmaps/time-slicing-config-fine":             timeSlicingCM("gpu-operator", "time-slicing-config-fine"),
			},
			enabled: true,
			config:  map[string]interface{}{"name": "time-slicing-config-fine", "namespace": "gpu-operator", "config_key": "any", "replicas": 4},
			gets:    11,
		},
		{
			name: "device plugin chart's README, no GPU Feature Discovery",
			objects: map[string]any{
				"/apis/apps/v1/namespaces/nvidia-device-plugin/daemonsets/nvdp-nvidia-device-plugin": nvidiaPlugin("nvidia-device-plugin", "nvdp-nvidia-device-plugin"),
				"/api/v1/namespaces/nvidia-device-plugin/configmaps/nvidia-plugin-configs":           timeSlicingCM("nvidia-device-plugin", "nvidia-plugin-configs"),
			},
			enabled: true,
			config:  map[string]interface{}{"name": "nvidia-plugin-configs", "namespace": "nvidia-device-plugin", "config_key": "any", "replicas": 4},
			gets:    10,
		},
		{
			name:   "labels say four and no ConfigMap is where the documents put it",
			labels: gfd("4"),
			objects: map[string]any{
				"/apis/apps/v1/namespaces/gpu-operator/daemonsets/nvidia-device-plugin-daemonset": operatorPlugin,
			},
			enabled: true,
			config:  map[string]interface{}{"node_label": "nvidia.com/gpu.replicas", "replicas": 4},
			gets:    11,
		},
		{
			name:   "GPU Feature Discovery says one: nothing more is asked",
			labels: gfd("1"),
			objects: map[string]any{
				"/apis/apps/v1/namespaces/gpu-operator/daemonsets/nvidia-device-plugin-daemonset": operatorPlugin,
				"/api/v1/namespaces/gpu-operator/configmaps/time-slicing-config-all":              timeSlicingCM("gpu-operator", "time-slicing-config-all"),
			},
			gets: 9,
		},
		{
			name:   "shared by MPS, not time-slicing",
			labels: map[string]string{"nvidia.com/gpu.product": "Tesla-T4-SHARED", "nvidia.com/gpu.replicas": "4", "nvidia.com/gpu.sharing-strategy": "mps"},
			objects: map[string]any{
				"/apis/apps/v1/namespaces/gpu-operator/daemonsets/nvidia-device-plugin-daemonset": operatorPlugin,
			},
			gets: 9,
		},
		{
			name:    "no device plugin found: the nine as before",
			objects: map[string]any{},
			gets:    9,
		},
		{
			name:   "the places read before come first",
			labels: gfd("4"),
			objects: map[string]any{
				"/apis/apps/v1/namespaces/gpu-operator/daemonsets/nvidia-device-plugin-daemonset": operatorPlugin,
				"/api/v1/namespaces/kube-system/configmaps/time-slicing-config":                   timeSlicingCM("kube-system", "time-slicing-config"),
				"/api/v1/namespaces/gpu-operator/configmaps/time-slicing-config-all":              timeSlicingCM("gpu-operator", "time-slicing-config-all"),
			},
			enabled: true,
			config:  map[string]interface{}{"name": "time-slicing-config", "namespace": "kube-system", "config_key": "any", "replicas": 4},
			gets:    7,
		},
	}
	for _, c := range cases {
		c.objects["/api/v1/nodes"] = corev1.NodeList{Items: []corev1.Node{gpuNodeObj("t4", corev1.ConditionTrue, false, c.labels, gpuList("nvidia.com/gpu", "4"))}}
		api := &listAPI{objects: c.objects}
		res, err := api.serve(t).GetGPUDashboard(context.Background())
		if err != nil {
			t.Fatalf("%s: %v", c.name, err)
		}
		if res["time_slicing_enabled"] != c.enabled {
			t.Errorf("%s: enabled %v, want %v", c.name, res["time_slicing_enabled"], c.enabled)
		}
		got, _ := res["time_slicing_config"].(map[string]interface{})
		if !reflect.DeepEqual(got, c.config) && !(got == nil && c.config == nil) {
			t.Errorf("%s: config %v, want %v", c.name, got, c.config)
		}
		if n := api.configMapGets(); n != c.gets {
			t.Errorf("%s: %d ConfigMap gets, want %d", c.name, n, c.gets)
		}
	}
}

// The GPU Pods screen of a grant limited to namespaces reads no node, plugin or time-slicing config.
func TestGPUPods_AsksNoTimeSlicingConfig(t *testing.T) {
	api := &listAPI{objects: map[string]any{}}
	res, err := api.serve(t).GetGPUPods(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	if res["time_slicing_enabled"] != false || api.configMapGets() != 0 {
		t.Errorf("enabled %v after %d ConfigMap gets, want false after none", res["time_slicing_enabled"], api.configMapGets())
	}
}
