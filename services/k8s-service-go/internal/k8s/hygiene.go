package k8s

import (
	"context"
	"crypto/x509"
	"encoding/pem"
	"fmt"
	"sort"
	"strconv"
	"strings"
	"time"

	admissionv1 "k8s.io/api/admissionregistration/v1"
	corev1 "k8s.io/api/core/v1"
	discoveryv1 "k8s.io/api/discovery/v1"
	networkingv1 "k8s.io/api/networking/v1"
	policyv1 "k8s.io/api/policy/v1"
	rbacv1 "k8s.io/api/rbac/v1"
	apierrors "k8s.io/apimachinery/pkg/api/errors"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/apis/meta/v1/unstructured"
	"k8s.io/apimachinery/pkg/runtime/schema"
	"k8s.io/client-go/discovery"
	"k8s.io/client-go/kubernetes"

	"github.com/junginho0901/kubeast/services/pkg/response"
)

// Cluster hygiene report: configuration risks read from the API as the
// signed-in user — Pod Security Standards (Kubernetes v1.37 tables), image
// tags, resources, namespace policy, service account tokens, RBAC and TLS
// certificate expiry. Pods of one owner are grouped into one finding per check.

const (
	HygieneCritical = "critical"
	HygieneWarning  = "warning"
	HygieneInfo     = "info"

	HygieneExemptAnnotation       = "kubeast.io/hygiene-exempt"
	HygieneExemptReasonAnnotation = "kubeast.io/hygiene-exempt-reason"

	hygieneMaxFindings = 5000
)

type HygieneCheck struct {
	ID       string `json:"id"`
	Severity string `json:"severity"`
	Refs     string `json:"refs"`
}

// HygieneChecks is the report's check list, in display order.
var HygieneChecks = []HygieneCheck{
	{"pss.privileged", HygieneCritical, "PSS baseline · CIS 5.2.2 · EKS 4.2.1"},
	{"pss.host-namespaces", HygieneCritical, "PSS baseline · CIS 5.2.3-5.2.5 · EKS 4.2.2-4.2.4"},
	{"pss.hostpath", HygieneWarning, "PSS baseline · CIS 5.2.11"},
	{"pss.host-ports", HygieneWarning, "PSS baseline · CIS 5.2.12"},
	{"pss.capabilities", HygieneWarning, "PSS baseline · CIS 5.2.8-5.2.9"},
	{"pss.other-baseline", HygieneWarning, "PSS baseline · CIS 5.2.10"},
	{"pss.restricted", HygieneInfo, "PSS restricted · CIS 5.2.6-5.2.7 · EKS 4.2.5"},
	{"image.latest", HygieneWarning, "Kubernetes Images (avoid :latest)"},
	{"resources.memory-limit", HygieneWarning, "Kubernetes security checklist"},
	{"resources.requests", HygieneInfo, "Kubernetes security checklist"},
	{"ns.pss-label", HygieneWarning, "Kubernetes security checklist · CIS 5.2.1"},
	{"ns.network-policy", HygieneWarning, "CIS 5.3.2 · EKS 4.3.2"},
	{"ns.default-used", HygieneInfo, "CIS 5.6.4 · EKS 4.5.2"},
	{"sa.default-token", HygieneInfo, "CIS 5.1.5-5.1.6 · EKS 4.1.5-4.1.6"},
	{"rbac.cluster-admin", HygieneWarning, "CIS 5.1.1 · EKS 4.1.1"},
	{"rbac.wildcard", HygieneWarning, "CIS 5.1.3 · EKS 4.1.3"},
	{"tls.expiry", HygieneWarning, "Kubernetes security checklist · cert-manager renews at 2/3"},
	// Upgrade readiness (hygiene_upgrade.go): the target is the server minor + 1.
	{"upgrade.removed-api.helm", HygieneCritical, "Deprecated API Migration Guide · Helm upgrade re-applies the stored manifest"},
	{"upgrade.removed-api.crd", HygieneWarning, "CRD versioning: storage version migration"},
	{"upgrade.deprecated-api.requests", HygieneWarning, "apiserver_requested_deprecated_apis (one API server's count) · EKS upgrade insights"},
	{"upgrade.webhook.fail-closed", HygieneWarning, "Dynamic Admission Control: failurePolicy · KubePreflight WH-001/002/004"},
	{"upgrade.pdb.blocks-drain", HygieneWarning, "Disruptions: PDB and drain · KubePreflight PDB-001"},
	{"upgrade.node.skew", HygieneWarning, "Version Skew Policy: kubelet ≤ 3 minors behind, never newer"},
	{"upgrade.kube-proxy.ipvs", HygieneWarning, "kube-proxy ipvs deprecated since v1.35 (CHANGELOG-1.37 #139067)"},
	{"upgrade.pod.git-repo", HygieneWarning, "gitRepo volume disabled by default in v1.36 (#136400)"},
	{"upgrade.service.external-ips", HygieneInfo, "Service spec.externalIPs deprecated in v1.36 (#137293)"},
	{"upgrade.scheduling.v1alpha2", HygieneCritical, "scheduling.k8s.io/v1alpha2 dropped in v1.37 (#138572)"},
	{"upgrade.node.cgroup-v1", HygieneInfo, "cgroup v1 deprecated since v1.35; kubelet failCgroupV1 defaults to true"},
}

// hygieneCheckSince is the target minor a check starts to apply at (a check
// about a deprecation is noise before the release that deprecates it).
var hygieneCheckSince = map[string]int{
	"upgrade.kube-proxy.ipvs":      35,
	"upgrade.node.cgroup-v1":       35,
	"upgrade.pod.git-repo":         36,
	"upgrade.service.external-ips": 36,
	"upgrade.scheduling.v1alpha2":  37,
}

func hygieneCheckApplies(id string, target int) bool {
	since := hygieneCheckSince[id]
	return since == 0 || target >= since
}

type HygieneFinding struct {
	Check     string `json:"check"`
	Severity  string `json:"severity"`
	Kind      string `json:"kind"`
	Namespace string `json:"namespace,omitempty"`
	Name      string `json:"name"`
	Container string `json:"container,omitempty"`
	Pods      int    `json:"pods,omitempty"`
	Message   string `json:"message"`
	// APIVersion is a pod finding's owner's (its controller reference), so a Kind two groups serve opens the right
	// object.
	APIVersion string `json:"api_version,omitempty"`
	// MessageKey and MessageArgs are the same sentence for the UI catalog (clusterHygiene.message.<key>), so
	// the screen shows it in its own language; Message stays English for the API, CSV and sign-off snapshots.
	MessageKey     string            `json:"message_key,omitempty"`
	MessageArgs    map[string]string `json:"message_args,omitempty"`
	Exempt         bool              `json:"exempt,omitempty"`
	ExemptReason   string            `json:"exempt_reason,omitempty"`
	ExemptNoReason bool              `json:"exempt_no_reason,omitempty"`
}

// msgArgs builds MessageArgs from key, value pairs.
func msgArgs(kv ...string) map[string]string {
	if len(kv) == 0 {
		return nil
	}
	m := make(map[string]string, len(kv)/2)
	for i := 0; i+1 < len(kv); i += 2 {
		m[kv[i]] = kv[i+1]
	}
	return m
}

type HygieneCheckSummary struct {
	HygieneCheck
	Findings int `json:"findings"`
	Exempt   int `json:"exempt"`
	// Severities counts the findings (not exempt) by their own severity: a check's findings can be more severe
	// than the check (an expired certificate is critical), and the summary cards count them that way.
	Severities map[string]int `json:"severities,omitempty"`
	// Since is the target minor an upgrade check starts at; Applies is false
	// when this report's target is below it (the check did not run).
	Since   int  `json:"since,omitempty"`
	Applies bool `json:"applies"`
	// NotRead: a list the check reads was not read, so its 0 is not "none found".
	NotRead bool `json:"not_read,omitempty"`
}

// HygieneCollector is a list the report could not read (its checks are skipped).
type HygieneCollector struct {
	What  string `json:"what"`
	Error string `json:"error"`
}

type HygieneCounts struct {
	Critical int `json:"critical"`
	Warning  int `json:"warning"`
	Info     int `json:"info"`
	Exempt   int `json:"exempt"`
	// Set where a check that gives the count did not read all of its lists: CountShort or CountNoneRead. They are
	// numbers so that a release without them still reads a stored report's counts as map[string]int.
	CriticalNotRead int `json:"critical_not_read,omitempty"`
	WarningNotRead  int `json:"warning_not_read,omitempty"`
	InfoNotRead     int `json:"info_not_read,omitempty"`
	ExemptNotRead   int `json:"exempt_not_read,omitempty"`
}

const (
	// CountShort: some of the checks that give the count read their lists, so it says at least.
	CountShort = 1
	// CountNoneRead: none did, so a 0 says nothing.
	CountNoneRead = 2
)

// hygieneCheckReads are the lists (HygieneCollector.What) each check's findings come from.
var hygieneCheckReads = map[string][]string{
	"pss.privileged":                      {"pods"},
	"pss.host-namespaces":                 {"pods"},
	"pss.hostpath":                        {"pods"},
	"pss.host-ports":                      {"pods"},
	"pss.capabilities":                    {"pods"},
	"pss.other-baseline":                  {"pods"},
	"pss.restricted":                      {"pods"},
	"image.latest":                        {"pods"},
	"resources.memory-limit":              {"pods"},
	"resources.requests":                  {"pods"},
	"ns.pss-label":                        {"namespaces"},
	"ns.network-policy":                   {"namespaces", "networkpolicies"},
	"ns.default-used":                     {"pods"},
	"sa.default-token":                    {"pods"},
	"rbac.cluster-admin":                  {"clusterrolebindings", "rolebindings"},
	"rbac.wildcard":                       {"clusterroles", "roles"},
	"tls.expiry":                          {"secrets"},
	"upgrade.removed-api.helm":            {"helm"},
	"upgrade.removed-api.crd":             {"customresourcedefinitions"},
	"upgrade.deprecated-api.requests":     {"metrics"},
	"upgrade.webhook.fail-closed":         {"validatingwebhookconfigurations", "mutatingwebhookconfigurations", "services", "endpointslices"},
	"upgrade.pdb.blocks-drain":            {"poddisruptionbudgets"},
	"upgrade.node.skew":                   {"nodes"},
	"upgrade.kube-proxy.ipvs":             {"pods", "nodes", "kube-proxy"},
	"upgrade.pod.git-repo":                {"pods"},
	"upgrade.service.external-ips":        {"services"},
	"upgrade.scheduling.v1alpha2":         {"scheduling.k8s.io/v1alpha2"},
	"upgrade.node.cgroup-v1":              {"nodes"},
	"reliability.single-replica":          {"deployments", "statefulsets"},
	"reliability.no-readiness-probe":      {"deployments", "statefulsets", "daemonsets"},
	"reliability.terminating-stuck":       {"pods"},
	"reliability.service-no-endpoints":    {"services", "endpointslices"},
	"reliability.ingress-backend-missing": {"ingresses", "services"},
	"efficiency.pv-released":              {"persistentvolumes"},
	"efficiency.pvc-unused":               {"persistentvolumeclaims", "pods", "deployments", "statefulsets", "daemonsets", "cronjobs", "jobs"},
	"reliability.no-pdb":                  {"deployments", "statefulsets", "poddisruptionbudgets"},
	"reliability.no-topology-spread":      {"deployments", "statefulsets"},
	"efficiency.orphan-configmap":         append([]string{"configmaps"}, orphanUseLists...),
	"efficiency.orphan-secret":            append([]string{"secrets"}, orphanUseLists...),
}

// hygieneHigherSeverities are the severities a check's findings can have besides its own.
var hygieneHigherSeverities = map[string]string{
	"tls.expiry":                      HygieneCritical,
	"upgrade.deprecated-api.requests": HygieneCritical,
	"upgrade.webhook.fail-closed":     HygieneCritical,
	"upgrade.node.skew":               HygieneCritical,
}

// hygieneNeverExempt are the checks whose findings no annotation exempts.
var hygieneNeverExempt = map[string]bool{"upgrade.deprecated-api.requests": true, "upgrade.scheduling.v1alpha2": true}

// markNotRead marks the checks that did not read their lists and the counts that those checks give.
func markNotRead(rep *HygieneReport, failed map[string]bool, target int) {
	read, unread := map[string]bool{}, map[string]bool{}
	for i := range rep.Checks {
		c := &rep.Checks[i]
		// without the server version there is no target, and no upgrade check ran
		c.NotRead = target == 0 && failed["serverversion"] && strings.HasPrefix(c.ID, "upgrade.")
		if c.Applies {
			for _, list := range hygieneCheckReads[c.ID] {
				c.NotRead = c.NotRead || failed[list]
			}
		} else if !c.NotRead {
			continue
		}
		counts := []string{c.Severity, hygieneHigherSeverities[c.ID]}
		if !hygieneNeverExempt[c.ID] {
			counts = append(counts, "exempt")
		}
		for _, key := range counts {
			if c.NotRead {
				unread[key] = true
			} else {
				read[key] = true
			}
		}
	}
	state := func(key string) int {
		switch {
		case !unread[key]:
			return 0
		case read[key]:
			return CountShort
		}
		return CountNoneRead
	}
	n := &rep.Counts
	n.CriticalNotRead, n.WarningNotRead, n.InfoNotRead, n.ExemptNotRead = state(HygieneCritical), state(HygieneWarning), state(HygieneInfo), state("exempt")
}

type HygieneReport struct {
	GeneratedAt string `json:"generated_at"`
	// ServerVersion is the API server's version; TargetVersion ("v1.37") is the
	// next minor the upgrade checks judge against (empty when the version could not be read).
	ServerVersion      string                `json:"server_version,omitempty"`
	TargetVersion      string                `json:"target_version,omitempty"`
	ExcludedNamespaces []string              `json:"excluded_namespaces"`
	Counts             HygieneCounts         `json:"counts"`
	Checks             []HygieneCheckSummary `json:"checks"`
	Findings           []HygieneFinding      `json:"findings"`
	Collectors         []HygieneCollector    `json:"collectors"`
	Truncated          bool                  `json:"truncated,omitempty"`
}

type HygieneOptions struct {
	ExcludeNamespaces []string
	TLSWarnDays       int
	TLSCriticalDays   int
	Now               time.Time
	// HelmManifests lists every release's stored manifest for the removed-API
	// check (the helm package imports this one, so the handler passes it in).
	HelmManifests func(ctx context.Context) ([]HelmManifest, error)
	// TargetMinor overrides the upgrade target (0 = the server's minor + 1).
	TargetMinor int
	// Reliability adds the reliability and efficiency checks (hygiene_reliability.go).
	Reliability bool
}

// HygieneInput is what the checks read. Failed names the lists that could not
// be read; checks that need them are skipped instead of reporting false gaps.
type HygieneInput struct {
	Pods                []corev1.Pod
	podSummary          *hygienePodSummary // the pods as CollectHygiene folded them while listing (instead of Pods)
	Namespaces          []corev1.Namespace
	NetworkPolicies     []networkingv1.NetworkPolicy
	ClusterRoleBindings []rbacv1.ClusterRoleBinding
	RoleBindings        []rbacv1.RoleBinding
	ClusterRoles        []rbacv1.ClusterRole
	Roles               []rbacv1.Role
	TLSSecrets          []corev1.Secret
	// Upgrade readiness (hygiene_upgrade.go)
	ServerVersion   string
	Nodes           []corev1.Node
	PDBs            []policyv1.PodDisruptionBudget
	Validating      []admissionv1.ValidatingWebhookConfiguration
	Mutating        []admissionv1.MutatingWebhookConfiguration
	Services        []corev1.Service
	EndpointSlices  []discoveryv1.EndpointSlice
	CRDs            []unstructured.Unstructured
	KubeProxyConfig map[string]string // kube-system ConfigMap name → its data values joined
	Metrics         string            // the API server's /metrics text ("" when unreadable)
	HelmManifests   []HelmManifest
	SchedulingAlpha []schedulingObject
	// Reliability checks (hygiene_reliability.go), read only with HygieneOptions.Reliability
	Workloads *workloadSummary
	// ExtraUses are the Secrets StorageClasses and Gateways name, as Secret/namespace/name ("*" for any namespace)
	ExtraUses  map[string]bool
	Ingresses  []networkingv1.Ingress
	PVs        []corev1.PersistentVolume
	PVCs       []corev1.PersistentVolumeClaim
	ConfigMaps []namedObject
	Secrets    []namedObject
	Collectors []HygieneCollector
	Failed     map[string]bool
}

// CollectHygiene lists what the checks need, as the caller, and evaluates it.
func (s *Service) CollectHygiene(ctx context.Context, opts HygieneOptions) (HygieneReport, error) {
	cs := s.clientsetCtx(ctx)
	if cs == nil {
		return HygieneReport{}, errNotLoaded
	}
	in := HygieneInput{Failed: map[string]bool{}}
	// credentials the cluster stops taking while the lists are read: no report, so none can be signed
	var refused error
	ok := func(what string, err error) bool {
		if apierrors.IsUnauthorized(err) {
			refused = err
		}
		if err != nil {
			in.Failed[what] = true
			in.Collectors = append(in.Collectors, HygieneCollector{What: what, Error: response.Public(err)})
			return false
		}
		return true
	}
	all := metav1.ListOptions{}
	// Upgrade readiness. The server version decides the target; without it the
	// upgrade checks do not run (and say so through the collector list). Read
	// first: the pods are checked as they are listed.
	if sv, err := s.clusterVersion(ctx); ok("serverversion", err) {
		in.ServerVersion = sv.GitVersion
	}
	sum, err := hygienePodSummaryFor(ctx, cs, hygieneTarget(opts, in.ServerVersion), opts.Reliability, opts.Now)
	if apierrors.IsUnauthorized(err) {
		// credentials the cluster refuses read no list at all: the caller names the refusal, as other screens do
		return HygieneReport{}, err
	}
	if ok("pods", err) {
		in.podSummary = sum
	}
	if l, err := cs.CoreV1().Namespaces().List(ctx, all); ok("namespaces", err) {
		in.Namespaces = l.Items
	}
	if l, err := cs.NetworkingV1().NetworkPolicies("").List(ctx, all); ok("networkpolicies", err) {
		in.NetworkPolicies = l.Items
	}
	if l, err := cs.RbacV1().ClusterRoleBindings().List(ctx, all); ok("clusterrolebindings", err) {
		in.ClusterRoleBindings = l.Items
	}
	if l, err := cs.RbacV1().RoleBindings("").List(ctx, all); ok("rolebindings", err) {
		in.RoleBindings = l.Items
	}
	if l, err := cs.RbacV1().ClusterRoles().List(ctx, all); ok("clusterroles", err) {
		in.ClusterRoles = l.Items
	}
	if l, err := cs.RbacV1().Roles("").List(ctx, all); ok("roles", err) {
		in.Roles = l.Items
	}
	if l, err := cs.CoreV1().Secrets("").List(ctx, metav1.ListOptions{FieldSelector: "type=" + string(corev1.SecretTypeTLS)}); ok("secrets", err) {
		in.TLSSecrets = l.Items
	}

	if l, err := cs.CoreV1().Nodes().List(ctx, all); ok("nodes", err) {
		in.Nodes = l.Items
	}
	if l, err := cs.PolicyV1().PodDisruptionBudgets("").List(ctx, all); ok("poddisruptionbudgets", err) {
		in.PDBs = l.Items
	}
	if l, err := cs.AdmissionregistrationV1().ValidatingWebhookConfigurations().List(ctx, all); ok("validatingwebhookconfigurations", err) {
		in.Validating = l.Items
	}
	if l, err := cs.AdmissionregistrationV1().MutatingWebhookConfigurations().List(ctx, all); ok("mutatingwebhookconfigurations", err) {
		in.Mutating = l.Items
	}
	if l, err := cs.CoreV1().Services("").List(ctx, all); ok("services", err) {
		in.Services = l.Items
	}
	if l, err := cs.DiscoveryV1().EndpointSlices("").List(ctx, all); ok("endpointslices", err) {
		in.EndpointSlices = l.Items
	}
	if dyn := s.dynamicCtx(ctx); dyn != nil {
		if l, err := dyn.Resource(crdGVR).List(ctx, all); ok("customresourcedefinitions", err) {
			in.CRDs = l.Items
		}
		// scheduling.k8s.io/v1alpha2 exists only on clusters that served it; its absence is not a failure.
		if rl, err := discovery.ToDiscoveryInterfaceWithContext(s.discoveryCtx(ctx)).ServerResourcesForGroupVersionWithContext(ctx, "scheduling.k8s.io/v1alpha2"); !apierrors.IsNotFound(err) && ok("scheduling.k8s.io/v1alpha2", err) && rl != nil {
			for _, r := range rl.APIResources {
				if strings.Contains(r.Name, "/") || !contains(r.Verbs, "list") {
					continue
				}
				gvr := schema.GroupVersionResource{Group: "scheduling.k8s.io", Version: "v1alpha2", Resource: r.Name}
				if l, err := dyn.Resource(gvr).Namespace("").List(ctx, all); ok("scheduling.k8s.io/v1alpha2", err) {
					for _, item := range l.Items {
						in.SchedulingAlpha = append(in.SchedulingAlpha, schedulingObject{Kind: r.Kind, Namespace: item.GetNamespace(), Name: item.GetName()})
					}
				}
			}
		}
	}
	if opts.Reliability {
		collectWorkloads(ctx, cs, ok, &in)
		if l, err := cs.NetworkingV1().Ingresses("").List(ctx, all); ok("ingresses", err) {
			in.Ingresses = l.Items
		}
		// a page at a time, keeping only what the checks read: a PV that is Released or Failed or names CSI secrets, and
		// a Bound claim with its name, age and annotations
		lo := metav1.ListOptions{Limit: workloadChunk}
		var pvs []corev1.PersistentVolume
		if ok("persistentvolumes", eachPage(ctx, lo, func(o metav1.ListOptions) (*corev1.PersistentVolumeList, error) {
			return cs.CoreV1().PersistentVolumes().List(ctx, o)
		}, func(l *corev1.PersistentVolumeList) {
			for _, pv := range l.Items {
				if pv.Status.Phase == corev1.VolumeReleased || pv.Status.Phase == corev1.VolumeFailed || len(csiSecretUses(pv)) > 0 {
					pvs = append(pvs, pv)
				}
			}
		})) {
			in.PVs = pvs
		}
		var pvcs []corev1.PersistentVolumeClaim
		if ok("persistentvolumeclaims", eachPage(ctx, lo, func(o metav1.ListOptions) (*corev1.PersistentVolumeClaimList, error) {
			return cs.CoreV1().PersistentVolumeClaims("").List(ctx, o)
		}, func(l *corev1.PersistentVolumeClaimList) {
			for _, c := range l.Items {
				if c.Status.Phase == corev1.ClaimBound {
					pvcs = append(pvcs, corev1.PersistentVolumeClaim{ObjectMeta: metav1.ObjectMeta{Namespace: c.Namespace, Name: c.Name,
						CreationTimestamp: c.CreationTimestamp, Annotations: c.Annotations}, Status: corev1.PersistentVolumeClaimStatus{Phase: c.Status.Phase}})
				}
			}
		})) {
			in.PVCs = pvcs
		}
		// names and the few fields the orphan check reads, never a value
		in.ConfigMaps = collectNamed(ctx, s, "configmaps", ok)
		in.Secrets = collectNamed(ctx, s, "secrets", ok)
		collectOrphanUses(ctx, s, cs, ok, &in)
	}
	in.KubeProxyConfig = map[string]string{}
	for _, name := range []string{"kube-proxy", "kube-proxy-config"} {
		cm, err := cs.CoreV1().ConfigMaps("kube-system").Get(ctx, name, metav1.GetOptions{})
		if apierrors.IsNotFound(err) {
			continue
		}
		if !ok("kube-proxy", err) {
			break
		}
		var parts []string
		for _, v := range cm.Data {
			parts = append(parts, v)
		}
		in.KubeProxyConfig[name] = strings.Join(parts, "\n")
	}
	// /metrics needs a nonResourceURL grant (cluster-admin has it, the viewer
	// role does not): forbidden lands in the collector list like any other.
	if raw, err := cs.CoreV1().RESTClient().Get().AbsPath("/metrics").DoRaw(ctx); ok("metrics", err) {
		in.Metrics = string(raw)
	}
	if opts.HelmManifests != nil {
		if m, err := opts.HelmManifests(ctx); ok("helm", err) {
			in.HelmManifests = m
		}
	}
	if refused != nil {
		return HygieneReport{}, refused
	}
	return EvaluateHygiene(in, opts), nil
}

// EvaluateHygiene runs every check over the input.
// hygienePodFinding is what the report keeps of one owner's finding (addPod): the finding, the pods' own exemption,
// and how many pods gave it. The owner's pods are one row only where their finding reads the same and their own
// exemption covers it the same way, so a rollout's old and new pods that differ are rows of their own.
type hygienePodFinding struct {
	finding HygieneFinding
	own     hygieneExemption
	pods    int
}

// hygienePodSummary folds the pods' findings as they are read — per check, owner, container, message and own
// exemption, as the report groups them — and counts each namespace's pods, so the pods need not be held.
type hygienePodSummary struct {
	target   int
	findings []hygienePodFinding
	index    map[string]int
	perNS    map[string]int
	// reliability and now: the pod checks of hygiene_reliability.go; claims are the claims pods mount, as namespace/name
	reliability bool
	now         time.Time
	claims      map[string]bool // and, as Kind/namespace/name, the ConfigMaps and Secrets the pods name (podUses)
}

func newHygienePodSummary(target int) *hygienePodSummary {
	return &hygienePodSummary{target: target, index: map[string]int{}, perNS: map[string]int{}}
}

func (s *hygienePodSummary) add(p *corev1.Pod) {
	s.perNS[p.Namespace]++
	kind, name, apiVersion := podOwner(*p)
	own := parseExemption(p.Annotations)
	found := append(podHygieneFindings(*p), podUpgradeFindings(*p, s.target)...)
	if s.reliability {
		found = append(found, podReliabilityFindings(*p, s.now)...)
		if s.claims == nil {
			s.claims = map[string]bool{}
		}
		for _, c := range podUses(p) {
			s.claims[c] = true
		}
	}
	for _, f := range found {
		f.Kind, f.APIVersion, f.Namespace, f.Name = kind, apiVersion, p.Namespace, name
		key := hygieneRowKey(f, []hygieneExemption{own})
		if i, seen := s.index[key]; seen {
			s.findings[i].pods++
			continue
		}
		s.index[key] = len(s.findings)
		s.findings = append(s.findings, hygienePodFinding{finding: f, own: own, pods: 1})
	}
}

// hygienePodSummaryOf lists the pods podListChunk at a time and checks each page as it comes.
func hygienePodSummaryOf(ctx context.Context, cs kubernetes.Interface, target int) (*hygienePodSummary, error) {
	return hygienePodSummaryFor(ctx, cs, target, false, time.Time{})
}

// hygienePodSummaryFor is hygienePodSummaryOf with the pod checks of the reliability switch.
func hygienePodSummaryFor(ctx context.Context, cs kubernetes.Interface, target int, reliability bool, now time.Time) (*hygienePodSummary, error) {
	if now.IsZero() {
		now = time.Now()
	}
	sum := newHygienePodSummary(target)
	sum.reliability, sum.now = reliability, now
	if err := eachPod(ctx, cs.CoreV1(), "", metav1.ListOptions{}, sum.add); err != nil {
		return nil, err
	}
	return sum, nil
}

// hygieneTarget is the minor the upgrade checks judge against: the option, else the server's next.
func hygieneTarget(opts HygieneOptions, serverVersion string) int {
	if opts.TargetMinor == 0 && minorOf(serverVersion) > 0 {
		return minorOf(serverVersion) + 1
	}
	return opts.TargetMinor
}

// hygieneFindingKey: an owner of another API group with the same Kind and name is another object.
func hygieneFindingKey(f HygieneFinding) string {
	return strings.Join([]string{f.Check, f.Kind, apiGroup(f.APIVersion), f.Namespace, f.Name, f.Container}, "|")
}

// hygieneRowKey is a report row: the finding, its message and the exemption that covers it (the first of exs, as
// addPod applies them).
func hygieneRowKey(f HygieneFinding, exs []hygieneExemption) string {
	covered := "-"
	for _, ex := range exs {
		if ex.covers(f.Check) {
			covered = "exempt:" + ex.reason
			break
		}
	}
	return hygieneFindingKey(f) + "|" + f.Message + "|" + covered
}

func EvaluateHygiene(in HygieneInput, opts HygieneOptions) HygieneReport {
	now := opts.Now
	if now.IsZero() {
		now = time.Now()
	}
	excluded := map[string]bool{}
	for _, ns := range opts.ExcludeNamespaces {
		excluded[ns] = true
	}
	nsAnnotations := map[string]map[string]string{}
	for _, n := range in.Namespaces {
		nsAnnotations[n.Name] = n.Annotations
	}
	b := &hygieneBuilder{index: map[string]int{}, reliability: opts.Reliability}
	target := hygieneTarget(opts, in.ServerVersion)

	// the pods, folded as the collector read them (podSummary) or here from in.Pods — one path for both
	podsPerNS := map[string]int{}
	if !in.Failed["pods"] {
		sum := in.podSummary
		if sum == nil || sum.target != target {
			sum = newHygienePodSummary(target)
			sum.reliability, sum.now = opts.Reliability, now
			for i := range in.Pods {
				sum.add(&in.Pods[i])
			}
		}
		for ns, n := range sum.perNS {
			if !excluded[ns] {
				podsPerNS[ns] = n
			}
		}
		for _, pf := range sum.findings {
			// kube-proxy's mode is the cluster's, not kube-system's: excluding the namespace keeps it, as the ConfigMap check does
			if excluded[pf.finding.Namespace] && pf.finding.Check != "upgrade.kube-proxy.ipvs" {
				continue
			}
			b.addPods(pf.finding, mergeExemptions(pf.own, parseExemption(nsAnnotations[pf.finding.Namespace])), pf.pods)
		}
	}

	if !in.Failed["namespaces"] {
		withPolicy := map[string]bool{}
		for _, np := range in.NetworkPolicies {
			withPolicy[np.Namespace] = true
		}
		others := otherPolicyKinds(in.CRDs)
		for _, n := range in.Namespaces {
			if excluded[n.Name] {
				continue
			}
			ex := parseExemption(n.Annotations)
			if n.Labels["pod-security.kubernetes.io/enforce"] == "" {
				f := HygieneFinding{Check: "ns.pss-label", Kind: "Namespace", Name: n.Name,
					Message: "no pod-security.kubernetes.io/enforce label", MessageKey: "pssLabel"}
				if w := n.Labels["pod-security.kubernetes.io/warn"]; w != "" {
					f.Message += " (warn=" + w + ")"
					f.MessageKey, f.MessageArgs = "pssLabelWarn", msgArgs("warn", w)
				}
				b.add(f, ex)
			}
			if !in.Failed["networkpolicies"] && !withPolicy[n.Name] {
				f := networkPolicyFinding(podsPerNS[n.Name], in.Failed["pods"], others, in.Failed["customresourcedefinitions"])
				f.Name = n.Name
				b.add(f, ex)
			}
		}
	}

	for _, crb := range in.ClusterRoleBindings {
		if crb.RoleRef.Kind == "ClusterRole" && crb.RoleRef.Name == "cluster-admin" && !builtinClusterAdminBinding(crb.Name) {
			f := HygieneFinding{Check: "rbac.cluster-admin", Kind: "ClusterRoleBinding", Name: crb.Name,
				Message: "binds cluster-admin to " + subjectList(crb.Subjects), MessageKey: "clusterAdmin"}
			subjectArgs(&f, crb.Subjects)
			b.add(f, parseExemption(crb.Annotations))
		}
	}
	for _, rb := range in.RoleBindings {
		if excluded[rb.Namespace] {
			continue
		}
		if rb.RoleRef.Kind == "ClusterRole" && rb.RoleRef.Name == "cluster-admin" {
			f := HygieneFinding{Check: "rbac.cluster-admin", Kind: "RoleBinding", Namespace: rb.Namespace, Name: rb.Name,
				Message: "binds cluster-admin in the namespace to " + subjectList(rb.Subjects), MessageKey: "clusterAdminInNamespace"}
			subjectArgs(&f, rb.Subjects)
			b.add(f, parseExemption(rb.Annotations))
		}
	}
	for _, cr := range in.ClusterRoles {
		if cr.AggregationRule != nil || builtinClusterRole(cr.Name) {
			continue
		}
		if f, found := wildcardFinding(cr.Rules); found {
			f.Kind, f.Name = "ClusterRole", cr.Name
			b.add(f, parseExemption(cr.Annotations))
		}
	}
	for _, r := range in.Roles {
		if excluded[r.Namespace] {
			continue
		}
		if f, found := wildcardFinding(r.Rules); found {
			f.Kind, f.Namespace, f.Name = "Role", r.Namespace, r.Name
			b.add(f, parseExemption(r.Annotations))
		}
	}

	warn, crit := opts.TLSWarnDays, opts.TLSCriticalDays
	if crit < 0 {
		crit = 0
	}
	if warn < crit {
		warn = crit
	}
	for _, s := range in.TLSSecrets {
		if excluded[s.Namespace] {
			continue
		}
		if f, found := tlsFinding(s, now, warn, crit); found {
			b.add(f, parseExemption(s.Annotations))
		}
	}

	upgradeFindings(in, target, excluded, nsAnnotations, b)
	if opts.Reliability {
		var claims map[string]bool
		if in.podSummary != nil && in.podSummary.target == target {
			claims = in.podSummary.claims
		} else {
			claims = map[string]bool{}
			for i := range in.Pods {
				for _, c := range podUses(&in.Pods[i]) {
					claims[c] = true
				}
			}
		}
		reliabilityFindings(in, now, excluded, nsAnnotations, claims, b)
	}

	rep := b.report(now, opts.ExcludeNamespaces, in.Collectors)
	rep.ServerVersion = in.ServerVersion
	if target > 0 {
		rep.TargetVersion = "v1." + strconv.Itoa(target)
	}
	for i := range rep.Checks {
		c := &rep.Checks[i]
		c.Since = hygieneCheckSince[c.ID]
		c.Applies = target > 0 && hygieneCheckApplies(c.ID, target) || !strings.HasPrefix(c.ID, "upgrade.")
	}
	markNotRead(&rep, in.Failed, target)
	return rep
}

// otherPolicyKinds names the network policy kinds of plugins the cluster's CRDs define, which the check does not read.
func otherPolicyKinds(crds []unstructured.Unstructured) string {
	defined := map[string]bool{}
	for _, c := range crds {
		defined[c.GetName()] = true
	}
	var out []string
	for _, k := range netpolOtherKinds {
		kind := k.kind
		if strings.Contains(k.group, "projectcalico.org") {
			kind = "Calico " + kind
		}
		if defined[k.resource+"."+k.group] && !contains(out, kind) {
			out = append(out, kind)
		}
	}
	return strings.Join(out, ", ")
}

// networkPolicyFinding is a namespace without a Kubernetes NetworkPolicy. It says neither a pod count that was not read
// nor "no policy" where the cluster has policy kinds nobody read.
func networkPolicyFinding(pods int, podsUnread bool, others string, crdsUnread bool) HygieneFinding {
	f := HygieneFinding{Check: "ns.network-policy", Kind: "Namespace"}
	n := strconv.Itoa(pods)
	switch {
	case crdsUnread && !podsUnread:
		f.Message = "no Kubernetes NetworkPolicy (" + n + " pods); CRDs were not read, so other plugins' policy kinds are unknown"
		f.MessageKey, f.MessageArgs = "networkPolicyCRDsUnread", msgArgs("pods", n)
	case crdsUnread:
		f.Message, f.MessageKey = "no Kubernetes NetworkPolicy (pods and CRDs not read)", "networkPolicyCRDsPodsUnread"
	case others == "" && !podsUnread:
		f.Message, f.MessageKey, f.MessageArgs = "no NetworkPolicy ("+n+" pods)", "networkPolicy", msgArgs("pods", n)
	case others == "":
		f.Message, f.MessageKey = "no NetworkPolicy (pods not read)", "networkPolicyPodsUnread"
	case !podsUnread:
		f.Message = "no Kubernetes NetworkPolicy (" + n + " pods); policies of " + others + " are not read"
		f.MessageKey, f.MessageArgs = "networkPolicyOther", msgArgs("pods", n, "kinds", others)
	default:
		f.Message = "no Kubernetes NetworkPolicy (pods not read); policies of " + others + " are not read"
		f.MessageKey, f.MessageArgs = "networkPolicyOtherPodsUnread", msgArgs("kinds", others)
	}
	return f
}

// --- pods ---------------------------------------------------------------

type hygieneContainer struct {
	name      string
	app       bool // spec.containers (not init/ephemeral)
	image     string
	sc        *corev1.SecurityContext
	ports     []corev1.ContainerPort
	resources corev1.ResourceRequirements
	probes    []*corev1.Probe
	lifecycle *corev1.Lifecycle
}

func podContainers(p corev1.Pod) []hygieneContainer {
	var out []hygieneContainer
	for _, c := range p.Spec.Containers {
		out = append(out, hygieneContainer{c.Name, true, c.Image, c.SecurityContext, c.Ports, c.Resources,
			[]*corev1.Probe{c.LivenessProbe, c.ReadinessProbe, c.StartupProbe}, c.Lifecycle})
	}
	for _, c := range p.Spec.InitContainers {
		out = append(out, hygieneContainer{c.Name, false, c.Image, c.SecurityContext, c.Ports, c.Resources,
			[]*corev1.Probe{c.LivenessProbe, c.ReadinessProbe, c.StartupProbe}, c.Lifecycle})
	}
	for _, c := range p.Spec.EphemeralContainers {
		out = append(out, hygieneContainer{c.Name, false, c.Image, c.SecurityContext, c.Ports, c.Resources, nil, nil})
	}
	return out
}

var (
	baselineCapabilities = setOf("AUDIT_WRITE", "CHOWN", "DAC_OVERRIDE", "FOWNER", "FSETID", "KILL", "MKNOD",
		"NET_BIND_SERVICE", "SETFCAP", "SETGID", "SETPCAP", "SETUID", "SYS_CHROOT")
	baselineSELinuxTypes = setOf("", "container_t", "container_init_t", "container_kvm_t", "container_engine_t")
	baselineSysctls      = setOf("kernel.shm_rmid_forced", "net.ipv4.ip_local_port_range", "net.ipv4.ip_unprivileged_port_start",
		"net.ipv4.tcp_syncookies", "net.ipv4.ping_group_range", "net.ipv4.ip_local_reserved_ports", "net.ipv4.tcp_keepalive_time",
		"net.ipv4.tcp_fin_timeout", "net.ipv4.tcp_keepalive_intvl", "net.ipv4.tcp_keepalive_probes")
)

// podHygieneFindings returns the pod's findings without owner fields.
func podHygieneFindings(p corev1.Pod) []HygieneFinding {
	var out []HygieneFinding
	add := func(check, container, msg, key string, kv ...string) {
		out = append(out, HygieneFinding{Check: check, Container: container, Message: msg, MessageKey: key, MessageArgs: msgArgs(kv...)})
	}
	spec := p.Spec
	psc := spec.SecurityContext
	if psc == nil {
		psc = &corev1.PodSecurityContext{}
	}
	containers := podContainers(p)

	var privileged, hostPorts, caps, capsAdded, other []string
	for _, c := range containers {
		sc := c.sc
		if sc == nil {
			sc = &corev1.SecurityContext{}
		}
		if sc.Privileged != nil && *sc.Privileged {
			privileged = append(privileged, c.name)
		}
		for _, port := range c.ports {
			if port.HostPort != 0 {
				hostPorts = append(hostPorts, fmt.Sprintf("%d (%s)", port.HostPort, c.name))
			}
		}
		if sc.Capabilities != nil {
			var extra []string
			for _, cp := range sc.Capabilities.Add {
				if !baselineCapabilities[string(cp)] {
					extra = append(extra, string(cp))
				}
			}
			if len(extra) > 0 {
				caps = append(caps, c.name+" adds "+strings.Join(extra, ", "))
				capsAdded = append(capsAdded, strings.Join(extra, ", ")+" ("+c.name+")")
			}
		}
		if sc.WindowsOptions != nil && sc.WindowsOptions.HostProcess != nil && *sc.WindowsOptions.HostProcess {
			other = append(other, "hostProcess ("+c.name+")")
		}
		if probeHost(c.probes, c.lifecycle) {
			other = append(other, "probe/lifecycle host ("+c.name+")")
		}
		if sc.AppArmorProfile != nil && sc.AppArmorProfile.Type == corev1.AppArmorProfileTypeUnconfined {
			other = append(other, "AppArmor Unconfined ("+c.name+")")
		}
		if bad := seLinuxViolation(sc.SELinuxOptions); bad != "" {
			other = append(other, bad+" ("+c.name+")")
		}
		if sc.ProcMount != nil && *sc.ProcMount != corev1.DefaultProcMount {
			other = append(other, "procMount "+string(*sc.ProcMount)+" ("+c.name+")")
		}
		if sc.SeccompProfile != nil && sc.SeccompProfile.Type == corev1.SeccompProfileTypeUnconfined {
			other = append(other, "seccomp Unconfined ("+c.name+")")
		}
		if c.app {
			if img := c.image; imageLatest(img) {
				add("image.latest", c.name, "image "+img, "imageLatest", "image", img)
			}
			if _, set := c.resources.Limits[corev1.ResourceMemory]; !set {
				add("resources.memory-limit", c.name, "no memory limit", "memoryLimit")
			}
			var missing []string
			if _, set := c.resources.Requests[corev1.ResourceCPU]; !set {
				missing = append(missing, "cpu")
			}
			if _, set := c.resources.Requests[corev1.ResourceMemory]; !set {
				missing = append(missing, "memory")
			}
			if len(missing) > 0 {
				add("resources.requests", c.name, "no "+strings.Join(missing, "/")+" request", "requests", "resources", strings.Join(missing, "/"))
			}
		} else if imageLatest(c.image) {
			add("image.latest", c.name, "image "+c.image, "imageLatest", "image", c.image)
		}
	}
	if psc.WindowsOptions != nil && psc.WindowsOptions.HostProcess != nil && *psc.WindowsOptions.HostProcess {
		other = append(other, "hostProcess (pod)")
	}
	if psc.AppArmorProfile != nil && psc.AppArmorProfile.Type == corev1.AppArmorProfileTypeUnconfined {
		other = append(other, "AppArmor Unconfined (pod)")
	}
	for k, v := range p.Annotations {
		if strings.HasPrefix(k, "container.apparmor.security.beta.kubernetes.io/") && v != "runtime/default" && !strings.HasPrefix(v, "localhost/") {
			other = append(other, "AppArmor annotation "+v+" ("+strings.TrimPrefix(k, "container.apparmor.security.beta.kubernetes.io/")+")")
		}
	}
	if bad := seLinuxViolation(psc.SELinuxOptions); bad != "" {
		other = append(other, bad+" (pod)")
	}
	if psc.SeccompProfile != nil && psc.SeccompProfile.Type == corev1.SeccompProfileTypeUnconfined {
		other = append(other, "seccomp Unconfined (pod)")
	}
	for _, s := range psc.Sysctls {
		if !baselineSysctls[s.Name] {
			other = append(other, "sysctl "+s.Name)
		}
	}

	if len(privileged) > 0 {
		add("pss.privileged", "", "privileged: "+strings.Join(privileged, ", "), "privileged", "containers", strings.Join(privileged, ", "))
	}
	var hostNS []string
	if spec.HostNetwork {
		hostNS = append(hostNS, "hostNetwork")
	}
	if spec.HostPID {
		hostNS = append(hostNS, "hostPID")
	}
	if spec.HostIPC {
		hostNS = append(hostNS, "hostIPC")
	}
	if len(hostNS) > 0 {
		add("pss.host-namespaces", "", strings.Join(hostNS, ", "), "hostNamespaces", "fields", strings.Join(hostNS, ", "))
	}
	var hostPaths []string
	for _, v := range spec.Volumes {
		if v.HostPath != nil {
			hostPaths = append(hostPaths, v.HostPath.Path+" ("+v.Name+")")
		}
	}
	if len(hostPaths) > 0 {
		add("pss.hostpath", "", "hostPath: "+strings.Join(hostPaths, ", "), "hostPath", "paths", strings.Join(hostPaths, ", "))
	}
	if len(hostPorts) > 0 {
		add("pss.host-ports", "", "hostPort: "+strings.Join(hostPorts, ", "), "hostPort", "ports", strings.Join(hostPorts, ", "))
	}
	if len(caps) > 0 {
		add("pss.capabilities", "", strings.Join(caps, "; "), "capabilities", "added", strings.Join(capsAdded, "; "))
	}
	if len(other) > 0 {
		sort.Strings(other)
		add("pss.other-baseline", "", strings.Join(other, "; "), "otherBaseline", "items", strings.Join(other, "; "))
	}
	if r := restrictedGaps(p, containers, psc); len(r) > 0 {
		add("pss.restricted", "", "restricted: "+strings.Join(r, ", "), "restricted", "controls", strings.Join(r, ", "))
	}
	if p.Namespace == "default" {
		add("ns.default-used", "", "runs in the default namespace", "defaultNamespace")
	}
	if (spec.ServiceAccountName == "" || spec.ServiceAccountName == "default") && mountsServiceAccountToken(spec) {
		add("sa.default-token", "", "default ServiceAccount token mounted", "defaultToken")
	}
	return out
}

// restrictedGaps lists the PSS restricted controls the pod does not meet.
func restrictedGaps(p corev1.Pod, containers []hygieneContainer, psc *corev1.PodSecurityContext) []string {
	linux := p.Spec.OS == nil || p.Spec.OS.Name != corev1.Windows
	var gaps []string
	for _, v := range p.Spec.Volumes {
		vs := v.VolumeSource
		if vs.ConfigMap == nil && vs.CSI == nil && vs.DownwardAPI == nil && vs.EmptyDir == nil && vs.Ephemeral == nil &&
			vs.PersistentVolumeClaim == nil && vs.Projected == nil && vs.Secret == nil {
			gaps = append(gaps, "volume types")
			break
		}
	}
	escalation, nonRoot, rootUser, seccomp, capsAll := false, false, psc.RunAsUser != nil && *psc.RunAsUser == 0, false, false
	podNonRoot := psc.RunAsNonRoot != nil && *psc.RunAsNonRoot
	podSeccomp := psc.SeccompProfile != nil && (psc.SeccompProfile.Type == corev1.SeccompProfileTypeRuntimeDefault || psc.SeccompProfile.Type == corev1.SeccompProfileTypeLocalhost)
	for _, c := range containers {
		sc := c.sc
		if sc == nil {
			sc = &corev1.SecurityContext{}
		}
		if linux && (sc.AllowPrivilegeEscalation == nil || *sc.AllowPrivilegeEscalation) {
			escalation = true
		}
		if sc.RunAsNonRoot != nil {
			if !*sc.RunAsNonRoot {
				nonRoot = true
			}
		} else if !podNonRoot {
			nonRoot = true
		}
		if sc.RunAsUser != nil && *sc.RunAsUser == 0 {
			rootUser = true
		}
		if linux {
			if sc.SeccompProfile != nil {
				if t := sc.SeccompProfile.Type; t != corev1.SeccompProfileTypeRuntimeDefault && t != corev1.SeccompProfileTypeLocalhost {
					seccomp = true
				}
			} else if !podSeccomp {
				seccomp = true
			}
			dropsAll := false
			if sc.Capabilities != nil {
				for _, d := range sc.Capabilities.Drop {
					if d == "ALL" {
						dropsAll = true
					}
				}
				for _, a := range sc.Capabilities.Add {
					if a != "NET_BIND_SERVICE" {
						dropsAll = false
					}
				}
			}
			if !dropsAll {
				capsAll = true
			}
		}
	}
	if escalation {
		gaps = append(gaps, "allowPrivilegeEscalation")
	}
	if nonRoot {
		gaps = append(gaps, "runAsNonRoot")
	}
	if rootUser {
		gaps = append(gaps, "runAsUser 0")
	}
	if seccomp {
		gaps = append(gaps, "seccomp")
	}
	if capsAll {
		gaps = append(gaps, "capabilities drop ALL")
	}
	return gaps
}

func probeHost(probes []*corev1.Probe, lc *corev1.Lifecycle) bool {
	for _, p := range probes {
		if p == nil {
			continue
		}
		if (p.HTTPGet != nil && p.HTTPGet.Host != "") || (p.TCPSocket != nil && p.TCPSocket.Host != "") {
			return true
		}
	}
	if lc != nil {
		for _, h := range []*corev1.LifecycleHandler{lc.PostStart, lc.PreStop} {
			if h != nil && ((h.HTTPGet != nil && h.HTTPGet.Host != "") || (h.TCPSocket != nil && h.TCPSocket.Host != "")) {
				return true
			}
		}
	}
	return false
}

func seLinuxViolation(o *corev1.SELinuxOptions) string {
	if o == nil {
		return ""
	}
	switch {
	case !baselineSELinuxTypes[o.Type]:
		return "SELinux type " + o.Type
	case o.User != "":
		return "SELinux user " + o.User
	case o.Role != "":
		return "SELinux role " + o.Role
	}
	return ""
}

// imageLatest reports an image with neither a digest nor a tag other than latest.
func imageLatest(image string) bool {
	if image == "" || strings.Contains(image, "@") {
		return false
	}
	last := image[strings.LastIndex(image, "/")+1:]
	i := strings.LastIndex(last, ":")
	return i < 0 || last[i+1:] == "latest"
}

func mountsServiceAccountToken(spec corev1.PodSpec) bool {
	for _, v := range spec.Volumes {
		if v.Projected == nil {
			continue
		}
		for _, src := range v.Projected.Sources {
			if src.ServiceAccountToken != nil {
				return true
			}
		}
	}
	return false
}

// podOwner names the workload a pod belongs to, with its apiVersion (a ReplicaSet's Deployment by
// its pod-template-hash; static pods stay pods).
func podOwner(p corev1.Pod) (string, string, string) {
	for _, o := range p.OwnerReferences {
		if o.Controller == nil || !*o.Controller {
			continue
		}
		switch o.Kind {
		case "Node":
			return "Pod", p.Name, "v1"
		case "ReplicaSet":
			if h := p.Labels["pod-template-hash"]; h != "" && strings.HasSuffix(o.Name, "-"+h) {
				return "Deployment", strings.TrimSuffix(o.Name, "-"+h), "apps/v1"
			}
		}
		return o.Kind, o.Name, o.APIVersion
	}
	return "Pod", p.Name, "v1"
}

// --- RBAC and TLS ---------------------------------------------------------

func builtinClusterAdminBinding(name string) bool {
	return name == "cluster-admin" || name == "kubeadm:cluster-admins" || strings.HasPrefix(name, "system:") || strings.HasPrefix(name, "eks:")
}

func builtinClusterRole(name string) bool {
	switch name {
	case "cluster-admin", "admin", "edit", "view":
		return true
	}
	return strings.HasPrefix(name, "system:") || strings.HasPrefix(name, "eks:")
}

func wildcardFinding(rules []rbacv1.PolicyRule) (HygieneFinding, bool) {
	for _, r := range rules {
		if contains(r.Verbs, "*") || contains(r.Resources, "*") {
			verbs, resources := strings.Join(r.Verbs, " "), strings.Join(r.Resources, " ")
			return HygieneFinding{Check: "rbac.wildcard", Message: fmt.Sprintf("rule with verbs [%s] resources [%s]", verbs, resources),
				MessageKey: "wildcard", MessageArgs: msgArgs("verbs", verbs, "resources", resources)}, true
		}
	}
	return HygieneFinding{}, false
}

func subjectNames(subjects []rbacv1.Subject) []string {
	var out []string
	for _, s := range subjects {
		name := s.Name
		if s.Namespace != "" {
			name = s.Namespace + "/" + s.Name
		}
		out = append(out, s.Kind+":"+name)
	}
	return out
}

func subjectList(subjects []rbacv1.Subject) string {
	if len(subjects) == 0 {
		return "no subjects"
	}
	return strings.Join(subjectNames(subjects), ", ")
}

// subjectArgs fills the binding's subjects into the UI sentence; a binding with none gets its own sentence.
func subjectArgs(f *HygieneFinding, subjects []rbacv1.Subject) {
	if len(subjects) == 0 {
		f.MessageKey += "NoSubjects"
		return
	}
	f.MessageArgs = msgArgs("subjects", strings.Join(subjectNames(subjects), ", "))
}

func tlsFinding(s corev1.Secret, now time.Time, warnDays, critDays int) (HygieneFinding, bool) {
	f := HygieneFinding{Check: "tls.expiry", Kind: "Secret", Namespace: s.Namespace, Name: s.Name}
	block, _ := pem.Decode(s.Data[corev1.TLSCertKey])
	if block == nil {
		f.Severity, f.Message, f.MessageKey = HygieneWarning, "tls.crt is not a readable certificate", "tlsUnreadable"
		return f, true
	}
	cert, err := x509.ParseCertificate(block.Bytes)
	if err != nil {
		f.Severity, f.Message, f.MessageKey = HygieneWarning, "tls.crt is not a readable certificate", "tlsUnreadable"
		return f, true
	}
	days := int(cert.NotAfter.Sub(now).Hours() / 24)
	date := cert.NotAfter.UTC().Format("2006-01-02")
	switch {
	case cert.NotAfter.Before(now):
		f.Severity = HygieneCritical
		f.Message, f.MessageKey = "expired "+date, "tlsExpired"
	case days <= critDays:
		f.Severity = HygieneCritical
		f.Message, f.MessageKey = fmt.Sprintf("expires %s (%d days)", date, days), "tlsExpires"
	case days <= warnDays:
		f.Severity = HygieneWarning
		f.Message, f.MessageKey = fmt.Sprintf("expires %s (%d days)", date, days), "tlsExpires"
	default:
		return f, false
	}
	suffix := ""
	subject := cert.Subject.CommonName
	if len(cert.DNSNames) > 0 {
		names := cert.DNSNames
		if len(names) > 3 {
			names = append(names[:3:3], "…")
		}
		subject = strings.Join(names, ", ")
	}
	if subject != "" {
		suffix += " · " + subject
	}
	if s.Annotations["cert-manager.io/certificate-name"] != "" {
		suffix += " · cert-manager"
	}
	f.Message += suffix
	f.MessageArgs = msgArgs("date", date, "days", strconv.Itoa(days), "suffix", suffix)
	return f, true
}

// --- exemptions and assembly ---------------------------------------------

type hygieneExemption struct {
	checks map[string]bool
	all    bool
	reason string
	set    bool
}

func parseExemption(ann map[string]string) hygieneExemption {
	v, ok := ann[HygieneExemptAnnotation]
	if !ok {
		return hygieneExemption{}
	}
	ex := hygieneExemption{checks: map[string]bool{}, reason: strings.TrimSpace(ann[HygieneExemptReasonAnnotation]), set: true}
	for _, c := range strings.Split(v, ",") {
		c = strings.TrimSpace(c)
		if c == "*" {
			ex.all = true
		} else if c != "" {
			ex.checks[c] = true
		}
	}
	return ex
}

func (e hygieneExemption) covers(check string) bool { return e.set && (e.all || e.checks[check]) }

// mergeExemptions: the object's own annotation wins; the namespace's applies otherwise.
func mergeExemptions(own, ns hygieneExemption) []hygieneExemption { return []hygieneExemption{own, ns} }

type hygieneBuilder struct {
	findings    []HygieneFinding
	index       map[string]int
	reliability bool
}

func (b *hygieneBuilder) add(f HygieneFinding, ex hygieneExemption) {
	b.addPod(f, []hygieneExemption{ex})
}

// addPods adds a finding n pods gave.
func (b *hygieneBuilder) addPods(f HygieneFinding, exs []hygieneExemption, n int) {
	b.addPod(f, exs)
	if i := b.index[hygieneRowKey(f, exs)]; b.findings[i].Pods > 0 {
		b.findings[i].Pods += n - 1
	}
}

func (b *hygieneBuilder) addPod(f HygieneFinding, exs []hygieneExemption) {
	key := hygieneRowKey(f, exs)
	if i, seen := b.index[key]; seen {
		if b.findings[i].Pods > 0 {
			b.findings[i].Pods++
		}
		return
	}
	if f.Severity == "" {
		f.Severity = checkSeverity(f.Check)
	}
	if f.Kind != "Namespace" && f.Kind != "Secret" && f.Kind != "ClusterRoleBinding" && f.Kind != "RoleBinding" && f.Kind != "ClusterRole" && f.Kind != "Role" && !workloadLevelCheck(f.Check) {
		f.Pods = 1
	}
	for _, ex := range exs {
		if !ex.covers(f.Check) {
			continue
		}
		if ex.reason == "" {
			f.Message += " (" + HygieneExemptAnnotation + " without " + HygieneExemptReasonAnnotation + ")"
			f.ExemptNoReason = true
		} else {
			f.Exempt, f.ExemptReason = true, ex.reason
		}
		break
	}
	b.index[key] = len(b.findings)
	b.findings = append(b.findings, f)
}

func (b *hygieneBuilder) report(now time.Time, excluded []string, collectors []HygieneCollector) HygieneReport {
	order := map[string]int{}
	checks := hygieneCheckList(b.reliability)
	for i, c := range checks {
		order[c.ID] = i
	}
	rank := map[string]int{HygieneCritical: 0, HygieneWarning: 1, HygieneInfo: 2}
	sort.SliceStable(b.findings, func(i, j int) bool {
		a, c := b.findings[i], b.findings[j]
		if a.Exempt != c.Exempt {
			return !a.Exempt
		}
		if rank[a.Severity] != rank[c.Severity] {
			return rank[a.Severity] < rank[c.Severity]
		}
		if order[a.Check] != order[c.Check] {
			return order[a.Check] < order[c.Check]
		}
		if a.Namespace != c.Namespace {
			return a.Namespace < c.Namespace
		}
		if a.Name != c.Name {
			return a.Name < c.Name
		}
		return a.Container < c.Container
	})
	rep := HygieneReport{
		GeneratedAt:        now.UTC().Format(time.RFC3339),
		ExcludedNamespaces: append([]string{}, excluded...),
		Collectors:         append([]HygieneCollector{}, collectors...),
		Findings:           []HygieneFinding{},
	}
	per := map[string]*HygieneCheckSummary{}
	for _, c := range checks {
		s := HygieneCheckSummary{HygieneCheck: c}
		rep.Checks = append(rep.Checks, s)
	}
	for i := range rep.Checks {
		per[rep.Checks[i].ID] = &rep.Checks[i]
	}
	for _, f := range b.findings {
		if s := per[f.Check]; s != nil {
			if f.Exempt {
				s.Exempt++
			} else {
				s.Findings++
				if s.Severities == nil {
					s.Severities = map[string]int{}
				}
				s.Severities[f.Severity]++
			}
		}
		switch {
		case f.Exempt:
			rep.Counts.Exempt++
		case f.Severity == HygieneCritical:
			rep.Counts.Critical++
		case f.Severity == HygieneWarning:
			rep.Counts.Warning++
		default:
			rep.Counts.Info++
		}
	}
	rep.Findings = append(rep.Findings, b.findings...)
	if len(rep.Findings) > hygieneMaxFindings {
		rep.Findings, rep.Truncated = rep.Findings[:hygieneMaxFindings], true
	}
	return rep
}

func checkSeverity(id string) string {
	for _, c := range hygieneCheckList(true) {
		if c.ID == id {
			return c.Severity
		}
	}
	return HygieneInfo
}

func setOf(items ...string) map[string]bool {
	m := make(map[string]bool, len(items))
	for _, i := range items {
		m[i] = true
	}
	return m
}

func contains(list []string, v string) bool {
	for _, x := range list {
		if x == v {
			return true
		}
	}
	return false
}
