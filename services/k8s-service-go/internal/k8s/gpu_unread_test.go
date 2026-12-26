package k8s

import (
	"context"
	"testing"

	corev1 "k8s.io/api/core/v1"
)

// A ConfigMap or DaemonSet the cluster refused to show is not "disabled" or "not found".
func TestGPUDashboard_RefusedReadsAreNotAbsence(t *testing.T) {
	refused := map[string]bool{}
	for _, ns := range []string{"gpu-operator", "nvidia-gpu-operator", "kube-system"} {
		for _, name := range []string{"time-slicing-config", "nvidia-plugin-configs", "time-slicing"} {
			refused["/api/v1/namespaces/"+ns+"/configmaps/"+name] = true
		}
		refused["/apis/apps/v1/namespaces/"+ns+"/daemonsets"] = true
	}
	for _, c := range devicePluginNames["NVIDIA"] {
		p := "/apis/apps/v1/namespaces/" + c.namespace + "/daemonsets"
		if c.name != "" {
			p += "/" + c.name
		}
		refused[p] = true
	}
	api := &listAPI{refused: refused, objects: map[string]any{"/api/v1/nodes": corev1.NodeList{Items: []corev1.Node{
		gpuNodeObj("t4", corev1.ConditionTrue, false, nil, gpuList("nvidia.com/gpu", "4"))}}}}
	res, err := api.serve(t).GetGPUDashboard(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	if v := res["time_slicing_enabled"]; v != nil {
		t.Errorf("time_slicing_enabled %v, want null", v)
	}
	plugins := res["device_plugins"].([]map[string]interface{})
	if len(plugins) != 1 || plugins[0]["unread"] != true || plugins[0]["found"] != false {
		t.Errorf("plugins %v, want NVIDIA unread", plugins)
	}
}

// A ConfigMap under a time-slicing name that shares nothing does not turn time-slicing on, and GPU Feature Discovery's
// labels saying no GPU is shared outrank a ConfigMap nothing applies.
func TestGPUDashboard_AConfigMapAloneIsNotTimeSlicing(t *testing.T) {
	mps := timeSlicingCM("kube-system", "time-slicing")
	mps.Data = map[string]string{"any": "version: v1\nflags:\n  migStrategy: none\n"}
	for name, c := range map[string]struct {
		labels map[string]string
		cm     corev1.ConfigMap
	}{
		"no sharing in it":       {nil, mps},
		"labels say not shared": {map[string]string{"nvidia.com/gpu.product": "T4", "nvidia.com/gpu.replicas": "1"}, timeSlicingCM("kube-system", "time-slicing")},
	} {
		api := &listAPI{objects: map[string]any{
			"/api/v1/nodes": corev1.NodeList{Items: []corev1.Node{gpuNodeObj("t4", corev1.ConditionTrue, false, c.labels, gpuList("nvidia.com/gpu", "4"))}},
			"/api/v1/namespaces/kube-system/configmaps/time-slicing": c.cm,
		}}
		res, err := api.serve(t).GetGPUDashboard(context.Background())
		if err != nil {
			t.Fatal(err)
		}
		if res["time_slicing_enabled"] != false || res["time_slicing_config"].(map[string]interface{}) != nil {
			t.Errorf("%s: %v %v", name, res["time_slicing_enabled"], res["time_slicing_config"])
		}
	}
}

// The MIG instances of one GPU have the GPU's UUID: each is a row, and they are one physical GPU.
func TestGPUMetrics_MIGInstancesDoNotOverwriteEachOther(t *testing.T) {
	rows := []dcgmRow{}
	for id, used := range map[string]float64{"7": 100, "8": 300} {
		for name, v := range map[string]float64{"DCGM_FI_DEV_FB_USED": used, "DCGM_FI_DEV_FB_FREE": 1000} {
			rows = append(rows, dcgmRow{map[string]string{"__name__": name, "UUID": "GPU-a", "gpu": "0", "GPU_I_ID": id, "GPU_I_PROFILE": "1g.5gb", "hostname": "n1"}, v})
		}
	}
	got, err := dcgmStoreService(t, rows, "").GetGPUMetrics(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	gpus := got["gpus"].([]map[string]interface{})
	if len(gpus) != 2 || got["gpu_count"] != 1 || got["total_memory_used_mb"] != 400.0 || gpus[0]["mig_instance_id"] != "7" || gpus[0]["mig_profile"] != "1g.5gb" {
		t.Errorf("%v", got)
	}
}
