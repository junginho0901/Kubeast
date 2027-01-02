// Per-cluster kubeconfig resolution (step 14). tool-server no longer holds a
// single mounted kubeconfig — it fetches the SELECTED cluster's registered
// kubeconfig from k8s-service at runtime (so a cluster added after deploy needs
// no rollout), writes it to a private temp file, and runs kubectl against it.
// in-cluster clusters use the ServiceAccount (no --kubeconfig).
package main

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"net/http"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"time"

	"k8s.io/client-go/tools/clientcmd"

	"github.com/junginho0901/kubeast/services/pkg/internalauth"
	"github.com/junginho0901/kubeast/services/pkg/protectedns"
)

type ctxKey int

const (
	kubeconfigCtxKey ctxKey = iota
	clusterIDCtxKey
)

// withClusterID / clusterIDFromCtx carry the routed cluster id so kubectl can
// pick the impersonation group for that cluster.
func withClusterID(ctx context.Context, id string) context.Context {
	return context.WithValue(ctx, clusterIDCtxKey, id)
}

func clusterIDFromCtx(ctx context.Context) string {
	if v, ok := ctx.Value(clusterIDCtxKey).(string); ok && v != "" {
		return v
	}
	return defaultClusterID
}

func withKubeconfigPath(ctx context.Context, path string) context.Context {
	return context.WithValue(ctx, kubeconfigCtxKey, path)
}

// kubeconfigPathFromCtx returns the per-request kubeconfig path resolved by
// handleCall. ok=false means none was resolved (fall back to the legacy global).
func kubeconfigPathFromCtx(ctx context.Context) (string, bool) {
	v, ok := ctx.Value(kubeconfigCtxKey).(string)
	return v, ok
}

// kubeconfigForCtx is what runKubectl passes to --kubeconfig: the per-request
// path resolved for the selected cluster ("" = in-cluster SA, no flag). Only
// when nothing was resolved (e.g. a direct/legacy call that never went through
// handleCall) does it fall back to the global mounted kubeconfigPath.
func kubeconfigForCtx(ctx context.Context) string {
	if p, ok := kubeconfigPathFromCtx(ctx); ok {
		return p
	}
	return kubeconfigPath
}

var (
	k8sServiceURL = envOrDefault("K8S_SERVICE_URL", "http://k8s-service:8002")
	// Shared service token for k8s-service's /internal routes (services/pkg/internalauth).
	internalAPIToken = os.Getenv(internalauth.Env)
	kcHTTP           = &http.Client{Timeout: 10 * time.Second, CheckRedirect: noRedirect}
)

// kubeconfigTTL is how long a fetched kubeconfig is reused for one person and cluster. auth-service tells one
// tool-server replica to drop a rotated or deleted cluster's kubeconfig, so this is how long another replica can still
// use it. Each refetch is one k8s-service call: one database read and one Secret read, one audit row
// (k8s.cluster.kubeconfig.read), and the person's access to the cluster checked again; the multi-replica load test
// measures what that costs.
const kubeconfigTTL = 10 * time.Second

// kcNow is the resolver's clock (tests move it).
var kcNow = time.Now

// inClusterKubeconfigYAML targets the local API server using this pod's mounted
// ServiceAccount CA. The user identity is supplied by kubectl's --token (the
// passthrough), with tokenFile only as a fallback when passthrough is off.
const inClusterKubeconfigYAML = `apiVersion: v1
kind: Config
clusters:
- cluster:
    certificate-authority: /var/run/secrets/kubernetes.io/serviceaccount/ca.crt
    server: https://kubernetes.default.svc
  name: in-cluster
contexts:
- context:
    cluster: in-cluster
    user: in-cluster
    namespace: default
  name: in-cluster
current-context: in-cluster
users:
- name: in-cluster
  user:
    tokenFile: /var/run/secrets/kubernetes.io/serviceaccount/token
`

type cachedKubeconfig struct {
	path      string // "" = in-cluster ServiceAccount (no --kubeconfig)
	protected protectedns.Namespaces
	expiry    time.Time
}

var (
	kcCacheMu sync.Mutex
	kcCache   = map[string]cachedKubeconfig{}
	// A call holds the file it resolved until it ends. A notice that finds the cluster's file held moves the cluster
	// to a new name (kcGeneration), and the old file goes with its last call.
	kcNotices, kcGeneration, kcHeld = map[string]int{}, map[string]int{}, map[string]int{}
)

// holdKubeconfig keeps cluster clusterID's file at path until release is called; the caller holds kcCacheMu.
func holdKubeconfig(clusterID, path string) (release func()) {
	kcHeld[path]++
	return func() {
		kcCacheMu.Lock()
		defer kcCacheMu.Unlock()
		if kcHeld[path]--; kcHeld[path] == 0 {
			delete(kcHeld, path)
			if path != kubeconfigFilePath(clusterID) {
				_ = os.Remove(path)
			}
		}
	}
}

// removeHeldKubeconfigs is for the exit: a call cut off by it releases nothing.
func removeHeldKubeconfigs() {
	kcCacheMu.Lock()
	defer kcCacheMu.Unlock()
	for path := range kcHeld {
		_ = os.Remove(path)
	}
}

const kubeconfigFilePrefix = "tool-server-kubeconfig-"

// removeLeftKubeconfigs is for the start: a restarted container keeps /tmp, and no call holds what was written before.
func removeLeftKubeconfigs() {
	files, _ := os.ReadDir(os.TempDir())
	for _, file := range files {
		if !file.IsDir() && strings.HasPrefix(file.Name(), kubeconfigFilePrefix) {
			_ = os.Remove(filepath.Join(os.TempDir(), file.Name()))
		}
	}
}

// kubeconfigFilePath is where cluster clusterID's kubeconfig is written now; the caller holds kcCacheMu.
func kubeconfigFilePath(clusterID string) string {
	path := filepath.Join(os.TempDir(), kubeconfigFilePrefix+sanitizeID(clusterID))
	if n := kcGeneration[clusterID]; n > 0 {
		path += "." + strconv.Itoa(n)
	}
	return path
}

// resolveClusterKubeconfig returns the --kubeconfig path for clusterID (""
// = in-cluster SA), fetching + caching the registered kubeconfig. An empty
// clusterID defaults to "default" (single-cluster / unspecified back-compat).
func resolveClusterKubeconfig(ctx context.Context, clusterID string, headers http.Header) (string, error) {
	path, _, release, err := resolveClusterAccess(ctx, clusterID, headers)
	if err == nil {
		release()
	}
	return path, err
}

// resolveClusterAccess is resolveClusterKubeconfig with what k8s-service answers beside the kubeconfig: the namespaces
// the call is held to on that cluster. The file at path stays until release, which the caller calls when it ends.
func resolveClusterAccess(ctx context.Context, clusterID string, headers http.Header) (string, protectedns.Namespaces, func(), error) {
	if clusterID == "" {
		clusterID = "default"
	}

	// The cache key is scoped to (cluster, caller token) so the per-user
	// authorization gate in k8s-service — the kubeconfig fetch returns 403 when
	// the user has no access to this cluster — is re-evaluated for every distinct
	// user at least once per TTL. Keying by clusterID alone let user B reuse a
	// kubeconfig that user A's authorized fetch had cached, skipping B's 403 check
	// (a per-cluster privilege escalation). Errors are never cached, so a user
	// without access is rejected on every attempt.
	key := kcCacheKey(clusterID, headers)

	kcCacheMu.Lock()
	if c, ok := kcCache[key]; ok && kcNow().Before(c.expiry) {
		release := holdKubeconfig(clusterID, c.path)
		kcCacheMu.Unlock()
		return c.path, c.protected, release, nil
	}

	var blob string
	var inCluster bool
	var protected protectedns.Namespaces
	// What was fetched while a notice arrived may be the old kubeconfig: fetch again.
	for {
		noticed := kcNotices[clusterID]
		kcCacheMu.Unlock()
		var err error
		if blob, inCluster, protected, err = fetchClusterKubeconfig(ctx, clusterID, headers); err != nil {
			return "", protectedns.Namespaces{}, nil, err
		}
		kcCacheMu.Lock()
		if noticed == kcNotices[clusterID] {
			break
		}
	}
	defer kcCacheMu.Unlock()

	// in-cluster clusters have no registered blob — kubectl can't talk to the
	// API on its own (it has no in-cluster mode), so synthesize a kubeconfig from
	// this pod's ServiceAccount mount (API server + CA). Auth still comes from the
	// --token passthrough (the user's identity), so per-user RBAC is unchanged.
	var path string
	var err error
	if inCluster {
		path, err = writeKubeconfigFile(clusterID, inClusterKubeconfigYAML)
	} else if blob != "" {
		path, err = writeKubeconfigFile(clusterID, namespaceDefault(blob))
	}
	if err != nil {
		return "", protectedns.Namespaces{}, nil, err
	}

	kcCache[key] = cachedKubeconfig{path: path, protected: protected, expiry: kcNow().Add(kubeconfigTTL)}
	return path, protected, holdKubeconfig(clusterID, path), nil
}

// kcCacheKey scopes a cache entry to (cluster, caller). The kubeconfig blob is
// identical across users (it is the cluster's own credentials), but caching it
// under the cluster id alone would skip the per-user 403 gate for a second user
// within the TTL; hashing the bearer token forces a fresh authorized fetch per
// user. Tokenless/legacy calls fall back to the cluster id.
func kcCacheKey(clusterID string, headers http.Header) string {
	token := extractBearerToken(headers)
	if token == "" {
		return clusterID
	}
	sum := sha256.Sum256([]byte(token))
	return clusterID + "|" + hex.EncodeToString(sum[:16])
}

// invalidateClusterKubeconfig drops the cached kubeconfig for clusterID so the
// next tool call re-fetches it from k8s-service. Called after a kubeconfig
// rotation so AI tool calls pick up the new credentials immediately instead of
// waiting out the TTL.
func invalidateClusterKubeconfig(clusterID string) {
	if clusterID == "" {
		clusterID = "default"
	}
	kcCacheMu.Lock()
	defer kcCacheMu.Unlock()
	kcNotices[clusterID]++
	for k := range kcCache { // drop every per-user entry for this cluster
		if k == clusterID || strings.HasPrefix(k, clusterID+"|") {
			delete(kcCache, k)
		}
	}
	// The kubeconfig file is shared across users (named by cluster id): removed now, or with the last call using it.
	if path := kubeconfigFilePath(clusterID); kcHeld[path] > 0 {
		kcGeneration[clusterID]++
	} else {
		_ = os.Remove(path)
	}
}

func fetchClusterKubeconfig(ctx context.Context, clusterID string, headers http.Header) (blob string, inCluster bool, protected protectedns.Namespaces, err error) {
	url := fmt.Sprintf("%s/internal/clusters/%s/kubeconfig", k8sServiceURL, clusterID)
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, url, nil)
	if err != nil {
		return "", false, protected, err
	}
	// The user's token (access gate + audit actor on k8s-service) plus this
	// service's own token: a user session alone cannot fetch a kubeconfig.
	if auth := headers.Get("Authorization"); auth != "" {
		req.Header.Set("Authorization", auth)
	}
	internalauth.Set(req, internalAPIToken)

	resp, err := kcHTTP.Do(req)
	if err != nil {
		return "", false, protected, &unreachedError{what: fmt.Sprintf("k8s-service kubeconfig fetch for %q", clusterID), cause: err}
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return "", false, protected, fmt.Errorf("kubeconfig fetch for %q: status %d", clusterID, resp.StatusCode)
	}

	var body struct {
		Kubeconfig string                 `json:"kubeconfig"`
		InCluster  bool                   `json:"in_cluster"`
		Protected  protectedns.Namespaces `json:"protected_namespaces"`
	}
	if err := json.NewDecoder(resp.Body).Decode(&body); err != nil {
		return "", false, protected, &unreachedError{what: fmt.Sprintf("k8s-service kubeconfig fetch for %q", clusterID), cause: err, reading: true}
	}
	return body.Kubeconfig, body.InCluster, body.Protected, nil
}

// namespaceDefault names default in the current context, as kubectl config set-context does: else kubectl in this pod takes POD_NAMESPACE, Kubeast's own.
func namespaceDefault(blob string) string {
	cfg, err := clientcmd.Load([]byte(blob))
	if err != nil {
		return blob
	}
	current := cfg.Contexts[cfg.CurrentContext]
	if current == nil || current.Namespace == "default" {
		return blob
	}
	current.Namespace = "default"
	out, err := clientcmd.Write(*cfg)
	if err != nil {
		return blob
	}
	return string(out)
}

// writeKubeconfigFile writes the kubeconfig to a new file in the same directory, mode 0600, and renames it over the
// cluster's path, so a kubectl run reading that path gets the old file or the new one whole, never one being written.
// The temporary name holds a dot, which sanitizeID never leaves, so it is no cluster's path. The caller holds kcCacheMu.
func writeKubeconfigFile(clusterID, blob string) (string, error) {
	path := kubeconfigFilePath(clusterID)
	tmp, err := os.CreateTemp(filepath.Dir(path), filepath.Base(path)+".tmp-*")
	if err != nil {
		return "", err
	}
	renamed := false
	defer func() {
		if !renamed {
			_ = os.Remove(tmp.Name())
		}
	}()
	if _, err := tmp.WriteString(blob); err != nil {
		_ = tmp.Close()
		return "", err
	}
	if err := tmp.Close(); err != nil {
		return "", err
	}
	if err := os.Rename(tmp.Name(), path); err != nil {
		return "", err
	}
	renamed = true
	return path, nil
}

// sanitizeID keeps the temp filename safe regardless of the cluster id (ids are
// slugs, but never trust an id in a path).
func sanitizeID(id string) string {
	return strings.Map(func(r rune) rune {
		switch {
		case r >= 'a' && r <= 'z', r >= 'A' && r <= 'Z', r >= '0' && r <= '9', r == '-', r == '_':
			return r
		default:
			return '_'
		}
	}, id)
}
