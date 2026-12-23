package handler

import (
	"net/http"
	"os"
	"path/filepath"
	"strings"

	"k8s.io/client-go/tools/clientcmd"

	"github.com/junginho0901/kubeast/services/auth-service-go/internal/model"
	"github.com/junginho0901/kubeast/services/pkg/auth"
	"github.com/junginho0901/kubeast/services/pkg/response"
)

const targetRBACUnavailable = "The Helm chart renders this when auth.impersonation.enabled is on. Otherwise, or with Docker Compose, run scripts/render-target-rbac.sh -f values.yaml"

// TargetRBAC handles GET /api/v1/clusters/target-rbac: the RBAC and the credential objects the chart rendered for a cluster
// Kubeast does not run in, read from the files the chart mounts. They are install text and hold no secret value (the
// credential's Secret is filled by the target cluster), so the read writes no audit row.
func (h *ClustersHandler) TargetRBAC(w http.ResponseWriter, r *http.Request) {
	payload, ok := auth.FromContext(r.Context())
	if !ok || !(payload.HasPermission(auth.PermClustersCreate) || payload.HasPermission(auth.PermClustersUpdate)) {
		if ok {
			recordDenied(h.auditStore, r, payload, auth.PermClustersCreate)
		}
		response.Error(w, http.StatusForbidden, "Permission denied")
		return
	}
	read := func(name string) (string, bool) {
		if h.cfg.TargetRBACDir == "" {
			return "", false
		}
		b, err := os.ReadFile(filepath.Join(h.cfg.TargetRBACDir, name))
		return string(b), err == nil
	}
	rbac, okRBAC := read("rbac.yaml")
	credential, okCred := read("credential.yaml")
	if !okRBAC || !okCred {
		response.JSON(w, http.StatusOK, map[string]interface{}{"available": false, "reason": targetRBACUnavailable})
		return
	}
	version, _ := read("chart_version")
	response.JSON(w, http.StatusOK, map[string]interface{}{
		"available": true, "rbac": rbac, "credential": credential, "chart_version": version,
	})
}

// eksExecArgs reads the EKS cluster name and role ARN an aws-iam-authenticator exec plugin names (-i/--cluster-id,
// -r/--role, each as "-i name", "--cluster-id name" or "--cluster-id=name"), from the current context's user, else the
// only user. Anything else gives two empty strings, so the answer is what it was before.
func eksExecArgs(kubeconfig string) (clusterName, roleARN string) {
	cfg, err := clientcmd.Load([]byte(kubeconfig))
	if err != nil {
		return "", ""
	}
	userName := ""
	if c := cfg.Contexts[cfg.CurrentContext]; c != nil {
		userName = c.AuthInfo
	} else if len(cfg.AuthInfos) == 1 {
		for name := range cfg.AuthInfos {
			userName = name
		}
	}
	ai := cfg.AuthInfos[userName]
	if ai == nil || ai.Exec == nil || filepath.Base(strings.TrimSpace(ai.Exec.Command)) != "aws-iam-authenticator" {
		return "", ""
	}
	args := ai.Exec.Args
	for i := 0; i < len(args); i++ {
		a := args[i]
		name, value, hasValue := strings.Cut(a, "=")
		if !hasValue && i+1 < len(args) {
			value = args[i+1]
		}
		switch name {
		case "-i", "--cluster-id":
			clusterName = value
		case "-r", "--role":
			roleARN = value
		default:
			continue
		}
		if !hasValue {
			i++
		}
	}
	return clusterName, roleARN
}

// withEKSExec adds what eksExecArgs reads to a connection check's answer.
func withEKSExec(res model.ClusterConnectionResult, kubeconfig string) model.ClusterConnectionResult {
	if kubeconfig != "" {
		res.EKSCluster, res.EKSRoleARN = eksExecArgs(kubeconfig)
	}
	return res
}
