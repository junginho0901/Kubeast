package handler

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"strings"
	"time"

	"github.com/junginho0901/kubeast/services/auth-service-go/internal/config"
	"github.com/junginho0901/kubeast/services/pkg/auth"
	"github.com/junginho0901/kubeast/services/pkg/cluster"
	"github.com/junginho0901/kubeast/services/pkg/internalauth"
	"github.com/junginho0901/kubeast/services/pkg/response"
)

// validateKubeconfigStatic runs the checks that need no network: valid YAML
// with clusters + users, and the exec credential-plugin allow-list. The
// plugin a kubeconfig names runs inside the k8s-service and tool-server pods,
// so only known binaries pass and no static cloud keys may be embedded.
func validateKubeconfigStatic(kubeconfig string, execAllow []string) error {
	if err := validateKubeconfigYAML(kubeconfig); err != nil {
		return err
	}
	return cluster.CheckKubeconfigExec(kubeconfig, execAllow)
}

// forwardCallerCredential copies the caller's credential onto an internal
// request: the Bearer header, or the browser's session cookie re-sent as
// Bearer (k8s-service internal routes take either).
func forwardCallerCredential(r *http.Request, req *http.Request, cookieName string) {
	if authz := r.Header.Get("Authorization"); authz != "" {
		req.Header.Set("Authorization", authz)
	} else if c, err := r.Cookie(cookieName); err == nil && c.Value != "" && !auth.IsOAuthMarked(c.Value) {
		req.Header.Set("Authorization", "Bearer "+c.Value)
	}
}

// probeResult is what k8s-service's probe found: the server version, the
// cluster fingerprint (kube-system namespace UID) and the API server address.
type probeResult struct {
	ServerVersion string `json:"server_version"`
	UID           string `json:"uid"`
	Server        string `json:"server"`
}

// probeKubeconfig asks k8s-service to dial the cluster a kubeconfig points at.
// The probe runs there because a kubeconfig's credential plugin
// (aws-iam-authenticator) must execute in the pod that holds the cloud
// identity; auth-service has neither the binary nor a role.
func probeKubeconfig(r *http.Request, cfg config.Config, kubeconfig string) (probeResult, error) {
	body, _ := json.Marshal(map[string]string{"kubeconfig": kubeconfig})
	return callProbe(r, cfg, "/internal/clusters/validate", body)
}

// probeCluster does the same for a registered cluster, from its stored
// connection details.
func probeCluster(r *http.Request, cfg config.Config, id cluster.ID) (probeResult, error) {
	return callProbe(r, cfg, fmt.Sprintf("/internal/clusters/%s/validate", id), nil)
}

// probeRefused: k8s-service would not dial the cluster for this caller (403) — not an answer about the cluster.
type probeRefused struct{ detail string }

func (e probeRefused) Error() string { return e.detail }

// probeUnreachable: the call to k8s-service itself failed. Its text names k8s-service's address, which the audit row keeps
// and shownProbeError leaves out of what a registrar reads.
type probeUnreachable struct{ err error }

func (e probeUnreachable) Error() string { return "k8s-service unreachable: " + e.err.Error() }
func (e probeUnreachable) Unwrap() error { return e.err }

// shownProbeError is a probe's failure as the registrar reads it: why k8s-service did not answer, not where it is. What
// k8s-service relays of the cluster's own answer is the registrar's to read as it is.
func shownProbeError(err error) string {
	var down probeUnreachable
	if errors.As(err, &down) {
		return "k8s-service unreachable: " + response.Public(down.err)
	}
	return err.Error()
}

func callProbe(r *http.Request, cfg config.Config, path string, body []byte) (probeResult, error) {
	base := strings.TrimRight(cfg.K8sServiceURL, "/")
	if base == "" {
		return probeResult{}, errors.New("k8s-service URL not configured")
	}
	ctx, cancel := context.WithTimeout(r.Context(), clusterValidateTimeout+5*time.Second)
	defer cancel()
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, base+path, bytes.NewReader(body))
	if err != nil {
		return probeResult{}, err
	}
	req.Header.Set("Content-Type", "application/json")
	forwardCallerCredential(r, req, cfg.AuthCookieName)
	internalauth.Set(req, cfg.InternalAPIToken)
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		return probeResult{}, probeUnreachable{err}
	}
	defer resp.Body.Close()
	var out struct {
		probeResult
		Detail string `json:"detail"`
	}
	_ = json.NewDecoder(resp.Body).Decode(&out)
	if resp.StatusCode != http.StatusOK {
		if out.Detail == "" {
			out.Detail = fmt.Sprintf("k8s-service returned %d", resp.StatusCode)
		}
		if resp.StatusCode == http.StatusForbidden {
			return probeResult{}, probeRefused{out.Detail}
		}
		return probeResult{}, errors.New(out.Detail)
	}
	// What the probe reports goes to the screen, the audit row and api_server_url; the kubeconfig is what connects.
	out.Server = cluster.WithoutURLUser(out.Server)
	return out.probeResult, nil
}
