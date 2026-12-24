package k8s

import (
	"context"
	"fmt"
	"time"

	"path/filepath"

	authenticationv1 "k8s.io/api/authentication/v1"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/client-go/kubernetes"
	"k8s.io/client-go/rest"
	"k8s.io/client-go/tools/clientcmd"

	"github.com/junginho0901/kubeast/services/pkg/cluster"
)

// ProbeKubeconfig checks that a kubeconfig can reach its cluster: the exec
// allow-list first (the credential plugin runs in this pod), then a throwaway
// client fetches the API server version. It returns the server version, the
// API server address and the cluster fingerprint (kube-system namespace UID —
// stable and unique per physical cluster, used to reject duplicate
// registrations). The fingerprint is best-effort: when it cannot be read the
// rest still returns. auth-service calls this through the internal validate
// route for registration, rotation and the "test connection" button.
func (s *Service) ProbeKubeconfig(ctx context.Context, blob string, timeout time.Duration) (ProbeResult, error) {
	if err := cluster.CheckKubeconfigExec(blob, execCommands); err != nil {
		return ProbeResult{}, err
	}
	cfg, err := clientcmd.RESTConfigFromKubeConfig([]byte(blob))
	if err != nil {
		return ProbeResult{}, fmt.Errorf("invalid kubeconfig: %s", cluster.WithoutQuoted(err))
	}
	return probeConfig(ctx, cfg, timeout)
}

// ProbeResult is what a connectivity probe found.
type ProbeResult struct {
	Version string
	UID     string
	Server  string
}

// ProbeCluster runs the same check for a registered cluster from its stored
// connection details.
func (s *Service) ProbeCluster(ctx context.Context, id cluster.ID, timeout time.Duration) (ProbeResult, error) {
	info, err := s.registry.Get(ctx, id)
	if err != nil {
		return ProbeResult{}, err
	}
	var cfg *rest.Config
	switch {
	case info.InCluster || info.IsSelfCluster:
		cfg, err = rest.InClusterConfig()
	case info.KubeconfigBlob != "":
		return s.ProbeKubeconfig(ctx, info.KubeconfigBlob, timeout)
	case info.KubeconfigPath != "":
		cfg, err = clientcmd.BuildConfigFromFlags("", info.KubeconfigPath)
	default:
		return ProbeResult{}, fmt.Errorf("cluster %s has no connection details", id)
	}
	if err != nil {
		return ProbeResult{}, err
	}
	return probeConfig(ctx, cfg, timeout)
}

func probeConfig(ctx context.Context, cfg *rest.Config, timeout time.Duration) (ProbeResult, error) {
	cfg.Timeout = timeout
	client, err := kubernetes.NewForConfig(cfg)
	if err != nil {
		return ProbeResult{}, fmt.Errorf("create client: %s", cluster.WithoutQuoted(err))
	}
	ver, err := client.Discovery().ServerVersion()
	if err != nil {
		return ProbeResult{}, fmt.Errorf("connection failed: %w", err)
	}
	res := ProbeResult{Version: ver.GitVersion, Server: cfg.Host}
	ctx, cancel := context.WithTimeout(ctx, timeout)
	defer cancel()
	if ns, nerr := client.CoreV1().Namespaces().Get(ctx, "kube-system", metav1.GetOptions{}); nerr == nil {
		res.UID = string(ns.UID)
	}
	return res, nil
}

// IdentityProbe is ProbeResult with who the cluster says the credential is (SelfSubjectReview) and the credential
// plugin the kubeconfig runs, for Admin → Clusters → Check.
type IdentityProbe struct {
	ProbeResult
	User   string
	Groups []string
	// ReviewErr says why the identity is not known (a server before 1.28, or a credential that may not ask).
	ReviewErr   string
	ExecCommand string
}

// ProbeIdentity is ProbeCluster for the check screen: a client of its own with the credential's own rights, so it never
// goes as a person, and unlike ProbeCluster it does not write the cluster's health. It reads the version, the kube-system
// UID and the credential's identity, three requests.
func (s *Service) ProbeIdentity(ctx context.Context, id cluster.ID, timeout time.Duration) (IdentityProbe, error) {
	info, err := s.registry.Get(ctx, id)
	if err != nil {
		return IdentityProbe{}, err
	}
	var cfg *rest.Config
	switch {
	case info.InCluster || info.IsSelfCluster:
		cfg, err = rest.InClusterConfig()
	case info.KubeconfigBlob != "":
		if err = cluster.CheckKubeconfigExec(info.KubeconfigBlob, execCommands); err != nil {
			return IdentityProbe{}, err
		}
		cfg, err = clientcmd.RESTConfigFromKubeConfig([]byte(info.KubeconfigBlob))
		if err != nil {
			err = fmt.Errorf("invalid kubeconfig: %s", cluster.WithoutQuoted(err))
		}
	case info.KubeconfigPath != "":
		cfg, err = clientcmd.BuildConfigFromFlags("", info.KubeconfigPath)
	default:
		return IdentityProbe{}, fmt.Errorf("cluster %s has no connection details", id)
	}
	if err != nil {
		return IdentityProbe{}, err
	}
	out := IdentityProbe{}
	if cfg.ExecProvider != nil {
		out.ExecCommand = filepath.Base(cfg.ExecProvider.Command)
	}
	cfg.Timeout = timeout
	client, err := kubernetes.NewForConfig(cfg)
	if err != nil {
		return out, fmt.Errorf("create client: %s", cluster.WithoutQuoted(err))
	}
	ver, err := client.Discovery().ServerVersion()
	if err != nil {
		return out, fmt.Errorf("connection failed: %w", err)
	}
	out.Version, out.Server = ver.GitVersion, cfg.Host
	ctx, cancel := context.WithTimeout(ctx, timeout)
	defer cancel()
	if ns, nerr := client.CoreV1().Namespaces().Get(ctx, "kube-system", metav1.GetOptions{}); nerr == nil {
		out.UID = string(ns.UID)
	}
	review, rerr := client.AuthenticationV1().SelfSubjectReviews().Create(ctx, &authenticationv1.SelfSubjectReview{}, metav1.CreateOptions{})
	if rerr != nil {
		out.ReviewErr = cluster.WithoutQuoted(rerr)
		return out, nil
	}
	out.User, out.Groups = review.Status.UserInfo.Username, review.Status.UserInfo.Groups
	return out, nil
}

// StoreService is a store Service Kubeast found in a cluster by its search, as services/proxy names it.
type StoreService struct {
	Store     string // prometheus or opencost
	Namespace string
	Name      string
	Port      int32
}

// StoreServices are the Prometheus and OpenCost Services the cluster's search found, from what it already remembers (a
// search a minute or ten old stands; this starts one only when none is). A metrics store at an address is not a Service.
func (s *Service) StoreServices(ctx context.Context) []StoreService {
	var out []StoreService
	if PrometheusFeatureEnabled() {
		if src := s.getPromSource(ctx); src != nil && src.proxy != nil {
			out = append(out, StoreService{Store: "prometheus", Namespace: src.proxy.Namespace, Name: src.proxy.Name, Port: src.proxy.Port})
		}
	}
	if CostFeatureEnabled() {
		if c := s.getCostService(ctx); c != nil {
			out = append(out, StoreService{Store: "opencost", Namespace: c.Namespace, Name: c.Name, Port: c.Port})
		}
	}
	return out
}
