package handler_test

import (
	"encoding/json"
	"net/http"
	"strings"
	"testing"
)

// without_setup=1 (GPU Nodes, GPU Pods) reads no DaemonSet and no ConfigMap and leaves the rest of the answer as it is.
func TestGPUReadWithoutSetupLooksForNone(t *testing.T) {
	rig := newScopeRig(t, payloadFor(), nil)
	read := func(target string) (map[string]interface{}, int) {
		rig.api.reset()
		w := rig.do("GET", target, "")
		if w.Code != http.StatusOK {
			t.Fatalf("%s: status %d: %.300s", target, w.Code, w.Body)
		}
		var out map[string]interface{}
		if err := json.Unmarshal(w.Body.Bytes(), &out); err != nil {
			t.Fatal(err)
		}
		looked := 0
		for _, c := range rig.api.callerCalls() {
			if strings.Contains(c.path, "/daemonsets") || strings.Contains(c.path, "/configmaps") {
				looked++
			}
		}
		// the stand-in dates its objects at the read
		pods, _ := out["gpu_pods"].([]interface{})
		for _, pod := range pods {
			if row, ok := pod.(map[string]interface{}); ok {
				delete(row, "created_at")
			}
		}
		return out, looked
	}
	full, looked := read("/api/v1/gpu/dashboard")
	if looked == 0 {
		t.Fatal("the full read looked for no DaemonSet or ConfigMap")
	}
	without, looked := read("/api/v1/gpu/dashboard?without_setup=1")
	if looked != 0 {
		t.Errorf("%d DaemonSet and ConfigMap reads, want none", looked)
	}
	for _, key := range []string{"device_plugins", "time_slicing_enabled", "time_slicing_config"} {
		if _, said := without[key]; said {
			t.Errorf("%s is said of what was not looked for", key)
		}
		delete(full, key)
	}
	got, _ := json.Marshal(without)
	want, _ := json.Marshal(full)
	if string(got) != string(want) {
		t.Errorf("the rest\n got %s\nwant %s", got, want)
	}
}

// The GPU Dashboard's read keeps the device plugins and time-slicing, also when without_setup is said beside it.
func TestGPUDashboardReadKeepsTheSetup(t *testing.T) {
	rig := newScopeRig(t, payloadFor(), nil)
	for _, target := range []string{"/api/v1/gpu/dashboard?dra_publication=1", "/api/v1/gpu/dashboard?dra_publication=1&without_setup=1"} {
		w := rig.do("GET", target, "")
		if w.Code != http.StatusOK {
			t.Fatalf("%s: status %d: %.300s", target, w.Code, w.Body)
		}
		var out map[string]interface{}
		if err := json.Unmarshal(w.Body.Bytes(), &out); err != nil {
			t.Fatal(err)
		}
		for _, key := range []string{"device_plugins", "time_slicing_enabled", "time_slicing_config"} {
			if _, said := out[key]; !said {
				t.Errorf("%s: no %s", target, key)
			}
		}
	}
}
