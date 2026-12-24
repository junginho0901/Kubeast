package handler

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/junginho0901/kubeast/services/auth-service-go/internal/config"
	"github.com/junginho0901/kubeast/services/auth-service-go/internal/model"
	"github.com/junginho0901/kubeast/services/pkg/auth"
	"github.com/junginho0901/kubeast/services/pkg/cluster"
)

func targetRBACRequest(perms ...string) *http.Request {
	r := httptest.NewRequest(http.MethodGet, "/api/v1/clusters/target-rbac", nil)
	return r.WithContext(auth.WithPayload(r.Context(), auth.TokenPayload{
		UserID: "u1", Email: "u1@example.com", Perms: auth.PermissionMatrix{"*": perms},
	}))
}

func writeTarget(t *testing.T, files map[string]string) string {
	t.Helper()
	dir := t.TempDir()
	for name, body := range files {
		if err := os.WriteFile(filepath.Join(dir, name), []byte(body), 0o600); err != nil {
			t.Fatal(err)
		}
	}
	return dir
}

func TestTargetRBAC_AnswersTheMountedFiles(t *testing.T) {
	dir := writeTarget(t, map[string]string{"rbac.yaml": "---\nkind: ClusterRole\n", "credential.yaml": "---\nkind: ServiceAccount\n", "chart_version": "0.9.0"})
	h := &ClustersHandler{auditStore: &memAuditStore{}, cfg: config.Config{TargetRBACDir: dir}}
	for _, perm := range []string{auth.PermClustersCreate, auth.PermClustersUpdate} {
		w := httptest.NewRecorder()
		h.TargetRBAC(w, targetRBACRequest(perm))
		if w.Code != http.StatusOK {
			t.Fatalf("%s: status %d %s", perm, w.Code, w.Body)
		}
		var got map[string]interface{}
		if err := json.Unmarshal(w.Body.Bytes(), &got); err != nil {
			t.Fatal(err)
		}
		if got["available"] != true || got["rbac"] != "---\nkind: ClusterRole\n" || got["credential"] != "---\nkind: ServiceAccount\n" || got["chart_version"] != "0.9.0" {
			t.Fatalf("%s: answer %v", perm, got)
		}
	}
}

func TestTargetRBAC_UnavailableWithoutTheMount(t *testing.T) {
	for name, cfg := range map[string]config.Config{
		"no directory":    {},
		"an empty mount":  {TargetRBACDir: t.TempDir()},
		"only the rbac":   {TargetRBACDir: writeTarget(t, map[string]string{"rbac.yaml": "x"})},
		"a missing mount": {TargetRBACDir: filepath.Join(t.TempDir(), "none")},
	} {
		h := &ClustersHandler{auditStore: &memAuditStore{}, cfg: cfg}
		w := httptest.NewRecorder()
		h.TargetRBAC(w, targetRBACRequest(auth.PermClustersCreate))
		var got map[string]interface{}
		if w.Code != http.StatusOK || json.Unmarshal(w.Body.Bytes(), &got) != nil || got["available"] != false || !strings.Contains(got["reason"].(string), "render-target-rbac.sh") {
			t.Errorf("%s: %d %s", name, w.Code, w.Body)
		}
		if _, has := got["rbac"]; has {
			t.Errorf("%s: an unavailable answer holds rbac", name)
		}
	}
}

func TestTargetRBAC_RefusedWithoutClusterRegistration(t *testing.T) {
	store := &memAuditStore{}
	h := &ClustersHandler{auditStore: store, cfg: config.Config{TargetRBACDir: writeTarget(t, map[string]string{"rbac.yaml": "x", "credential.yaml": "y"})}}
	for _, perms := range [][]string{{}, {auth.PermClustersList}, {"menu.dashboard"}} {
		w := httptest.NewRecorder()
		h.TargetRBAC(w, targetRBACRequest(perms...))
		if w.Code != http.StatusForbidden || strings.Contains(w.Body.String(), "kind") {
			t.Errorf("%v: %d %s", perms, w.Code, w.Body)
		}
	}
	w := httptest.NewRecorder()
	h.TargetRBAC(w, httptest.NewRequest(http.MethodGet, "/api/v1/clusters/target-rbac", nil))
	if w.Code != http.StatusForbidden {
		t.Errorf("no token: %d", w.Code)
	}
}

func TestTargetRBAC_AnAnswerHasNoAuditRow(t *testing.T) {
	store := &memAuditStore{}
	h := &ClustersHandler{auditStore: store, cfg: config.Config{TargetRBACDir: writeTarget(t, map[string]string{"rbac.yaml": "x", "credential.yaml": "y"})}}
	h.TargetRBAC(httptest.NewRecorder(), targetRBACRequest(auth.PermClustersCreate))
	if len(store.written) != 0 {
		t.Fatalf("%d audit rows for a read of install text", len(store.written))
	}
}

func eksKubeconfig(args string) string {
	return "apiVersion: v1\nkind: Config\nclusters:\n- name: c\n  cluster: {server: 'https://x'}\ncontexts:\n- name: c\n  context: {cluster: c, user: u}\ncurrent-context: c\n" +
		"users:\n- name: u\n  user:\n    exec:\n      apiVersion: client.authentication.k8s.io/v1beta1\n      command: aws-iam-authenticator\n      args: " + args + "\n"
}

func TestValidate_EKSExecArgsAreAnswered(t *testing.T) {
	const role = "arn:aws:iam::111122223333:role/kubeast"
	cases := map[string]string{
		"short flags": `["token", "-i", "prod", "-r", "` + role + `"]`,
		"long flags":  `["token", "--cluster-id", "prod", "--role", "` + role + `"]`,
		"equals sign": `["token", "--cluster-id=prod", "--role=` + role + `"]`,
	}
	for name, args := range cases {
		cluster, arn := eksExecArgs(eksKubeconfig(args))
		if cluster != "prod" || arn != role {
			t.Errorf("%s: %q %q", name, cluster, arn)
		}
	}
	if c, r := eksExecArgs(eksKubeconfig(`["token", "-i", "prod"]`)); c != "prod" || r != "" {
		t.Errorf("no role: %q %q", c, r)
	}
	for name, kc := range map[string]string{
		"another command":  strings.Replace(eksKubeconfig(`["-i", "prod"]`), "aws-iam-authenticator", "kubelogin", 1),
		"no exec":          "apiVersion: v1\nkind: Config\nusers:\n- name: u\n  user: {token: abc}\n",
		"not a kubeconfig": "::",
	} {
		if c, r := eksExecArgs(kc); c != "" || r != "" {
			t.Errorf("%s: %q %q", name, c, r)
		}
	}
	// the answer's bytes are what they were when the kubeconfig names nothing
	healthy := model.ClusterConnectionResult{Healthy: true}
	b, _ := json.Marshal(withEKSExec(healthy, "apiVersion: v1\nkind: Config\n"))
	if strings.Contains(string(b), "eks_") {
		t.Errorf("answer %s", b)
	}
	b, _ = json.Marshal(withEKSExec(healthy, eksKubeconfig(`["-i", "prod"]`)))
	if !strings.Contains(string(b), `"eks_cluster":"prod"`) {
		t.Errorf("answer %s", b)
	}
}

func validateAnswer(t *testing.T, h *ClustersHandler, kubeconfig string) map[string]interface{} {
	t.Helper()
	body, _ := json.Marshal(map[string]any{"mode": "external", "kubeconfig": kubeconfig})
	r := clusterAdmin(httptest.NewRequest(http.MethodPost, "/api/v1/clusters/validate", strings.NewReader(string(body))))
	w := httptest.NewRecorder()
	h.ValidateCluster(w, r)
	var got map[string]interface{}
	if w.Code != http.StatusOK || json.Unmarshal(w.Body.Bytes(), &got) != nil {
		t.Fatalf("%d %s", w.Code, w.Body)
	}
	return got
}

// The wiring in checkInfo: a validate or test answer, healthy or not, names the EKS cluster and role of the kubeconfig's
// plugin, and a kubeconfig that names none leaves the fields out, so the answer is what it was.
func TestValidate_EKSExecArgsAreInTheAnswerOfAHealthyAndAFailedCheck(t *testing.T) {
	const role = "arn:aws:iam::111122223333:role/kubeast"
	eks := eksKubeconfig(`["token", "-i", "prod", "-r", "` + role + `"]`)
	h := &ClustersHandler{auditStore: &memAuditStore{}, cfg: config.Config{
		K8sServiceURL: acceptingProbe(t, "https://10.0.0.1:6443"), KubeconfigExecCommands: []string{"aws-iam-authenticator"},
	}}
	got := validateAnswer(t, h, eks)
	if got["healthy"] != true || got["eks_cluster"] != "prod" || got["eks_role_arn"] != role {
		t.Fatalf("healthy answer %v", got)
	}
	if got := validateAnswer(t, h, plainKubeconfig); got["healthy"] != true || got["eks_cluster"] != nil || got["eks_role_arn"] != nil {
		t.Fatalf("a kubeconfig with no plugin: %v", got)
	}

	down := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		http.Error(w, `{"detail":"connection refused"}`, http.StatusBadGateway)
	}))
	defer down.Close()
	h.cfg.K8sServiceURL = down.URL
	if got := validateAnswer(t, h, eks); got["healthy"] != false || got["eks_cluster"] != "prod" || got["eks_role_arn"] != role {
		t.Fatalf("failed answer %v", got)
	}
}

// What TestCluster answers and records as the row's after comes from checkInfo of the registered cluster, whose
// kubeconfig the registry loads from its Secret (a Postgres registry, which a handler test has none of).
func TestTest_EKSExecArgsOfARegisteredClusterAreInTheAnswerAndTheRow(t *testing.T) {
	const role = "arn:aws:iam::111122223333:role/kubeast"
	h := &ClustersHandler{auditStore: &memAuditStore{}, cfg: config.Config{K8sServiceURL: acceptingProbe(t, "https://10.0.0.1:6443")}}
	r := httptest.NewRequest(http.MethodPost, "/api/v1/clusters/b/test", nil)
	res := h.checkInfo(r, &cluster.Info{ID: "b", Mode: cluster.ModeExternal, KubeconfigBlob: eksKubeconfig(`["-i", "prod", "--role=` + role + `"]`)})
	row, _ := json.Marshal(res)
	if !res.Healthy || !strings.Contains(string(row), `"eks_cluster":"prod"`) || !strings.Contains(string(row), role) {
		t.Fatalf("answer %s", row)
	}
	for _, secret := range []string{"token", "certificate", "key-data"} {
		if strings.Contains(string(row), secret) {
			t.Errorf("answer holds %q: %s", secret, row)
		}
	}
}
