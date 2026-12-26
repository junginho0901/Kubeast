package vpa

import (
	"testing"

	"k8s.io/apimachinery/pkg/apis/meta/v1/unstructured"
)

// With several containers, each recommendation is named: the first may be a sidecar.
func TestInfo_NamesEveryContainersTarget(t *testing.T) {
	rec := func(name, cpu string) interface{} {
		return map[string]interface{}{"containerName": name, "target": map[string]interface{}{"cpu": cpu}}
	}
	u := &unstructured.Unstructured{Object: map[string]interface{}{"status": map[string]interface{}{"recommendation": map[string]interface{}{
		"containerRecommendations": []interface{}{rec("proxy", "10m"), rec("app", "2")}}}}}
	if got := Info(u)["cpu_target"]; got != "proxy 10m, app 2" {
		t.Errorf("cpu_target %q", got)
	}
}
