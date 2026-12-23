package handler

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/junginho0901/kubeast/services/auth-service-go/internal/config"
	"github.com/junginho0901/kubeast/services/auth-service-go/internal/registercode"
)

func deploymentMode(t *testing.T, s *SetupHandler) map[string]any {
	t.Helper()
	w := httptest.NewRecorder()
	s.DeploymentMode(w, httptest.NewRequest(http.MethodGet, "/api/v1/system/deployment-mode", nil))
	if w.Code != http.StatusOK {
		t.Fatalf("status %d", w.Code)
	}
	var out map[string]any
	if err := json.Unmarshal(w.Body.Bytes(), &out); err != nil {
		t.Fatal(err)
	}
	return out
}

func TestDeploymentMode_SaysWhetherTheCLITabIsOn(t *testing.T) {
	files := map[string]string{"rbac.yaml": "kind: ClusterRole\n", "credential.yaml": "kind: ServiceAccount\n"}
	on := config.ClusterRegisterCodesConfig{Enabled: true, TTLMinutes: 15}
	cases := map[string]struct {
		cfg   config.Config
		codes bool
		want  bool
	}{
		"switch off":                   {config.Config{DeploymentMode: "k8s", TargetRBACDir: writeTarget(t, files)}, true, false},
		"on, no RBAC text mounted":     {config.Config{DeploymentMode: "k8s", ClusterRegisterCodes: on}, true, false},
		"on, only one RBAC file":       {config.Config{DeploymentMode: "k8s", ClusterRegisterCodes: on, TargetRBACDir: writeTarget(t, map[string]string{"rbac.yaml": "x"})}, true, false},
		"on, the codes store missing":  {config.Config{DeploymentMode: "k8s", ClusterRegisterCodes: on, TargetRBACDir: writeTarget(t, files)}, false, false},
		"on and the files are mounted": {config.Config{DeploymentMode: "k8s", ClusterRegisterCodes: on, TargetRBACDir: writeTarget(t, files)}, true, true},
	}
	for name, c := range cases {
		t.Run(name, func(t *testing.T) {
			clusters := &ClustersHandler{cfg: c.cfg, secrets: newSecretBox()}
			if c.codes {
				clusters.codes = registercode.NewMemory()
			}
			setup := &SetupHandler{cfg: c.cfg}
			setup.SetRegisterCodesReady(clusters.RegisterCodesReady)
			got := deploymentMode(t, setup)
			if got["cluster_register_codes"] != c.want {
				t.Fatalf("cluster_register_codes = %v, want %v", got["cluster_register_codes"], c.want)
			}
			if got["mode"] != "k8s" {
				t.Fatalf("mode = %v", got["mode"])
			}
		})
	}
}

func TestDeploymentMode_WithoutTheClustersHandlerIsOff(t *testing.T) {
	got := deploymentMode(t, &SetupHandler{cfg: config.Config{DeploymentMode: "docker"}})
	if got["cluster_register_codes"] != false || got["mode"] != "docker" {
		t.Fatalf("got %v", got)
	}
}
