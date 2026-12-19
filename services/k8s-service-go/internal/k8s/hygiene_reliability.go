package k8s

import (
	"context"
	"fmt"
	"sort"
	"strings"
	"time"

	appsv1 "k8s.io/api/apps/v1"
	batchv1 "k8s.io/api/batch/v1"
	corev1 "k8s.io/api/core/v1"
	discoveryv1 "k8s.io/api/discovery/v1"
	networkingv1 "k8s.io/api/networking/v1"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/client-go/kubernetes"

	pkgconfig "github.com/junginho0901/kubeast/services/pkg/config"
)

// Reliability and efficiency checks of the cluster hygiene report. They run only with HYGIENE_RELIABILITY_CHECKS
// (features.hygiene.reliabilityChecks): the check list, the lists they read and the report then carry them; off, the
// report is the one before. Nothing is watched or cached: each list is read when the report is asked, a page at a
// time, and folded into findings as it comes, as the pods are (hygienePodSummary).

// HygieneReliabilityChecks are listed after HygieneChecks when the switch is on.
var HygieneReliabilityChecks = []HygieneCheck{
	{"reliability.single-replica", HygieneInfo, "Kubernetes: Disruptions · one replica has no spare during a drain"},
	{"reliability.no-readiness-probe", HygieneWarning, "Kubernetes: Liveness, Readiness and Startup Probes"},
	{"reliability.terminating-stuck", HygieneWarning, "Kubernetes: Pod lifecycle, termination of Pods"},
	{"reliability.service-no-endpoints", HygieneInfo, "Kubernetes: Service selector and EndpointSlices"},
	{"reliability.ingress-backend-missing", HygieneWarning, "Kubernetes: Ingress backend Service"},
	{"efficiency.pv-released", HygieneInfo, "Kubernetes: Persistent Volumes, reclaiming"},
	{"efficiency.pvc-unused", HygieneInfo, "Kubernetes: Persistent Volumes, a claim no Pod uses"},
	{"reliability.no-pdb", HygieneInfo, "Kubernetes: Specifying a Disruption Budget for your Application"},
	{"reliability.no-topology-spread", HygieneInfo, "Kubernetes: Pod Topology Spread Constraints"},
	{"efficiency.orphan-configmap", HygieneInfo, "Kubernetes: ConfigMaps no workload mounts or reads"},
	{"efficiency.orphan-secret", HygieneInfo, "Kubernetes: Secrets no workload mounts or reads"},
}

// HygieneReliabilityOn is the switch (HYGIENE_RELIABILITY_CHECKS), read when a report is made.
func HygieneReliabilityOn() bool { return pkgconfig.EnvSwitch("HYGIENE_RELIABILITY_CHECKS") }

const (
	// terminatingStuckAfter is how long past its deletion time a pod may still be there: a pod ends by its grace
	// period, so one still listed this long after is stuck (a node that is gone, a finalizer).
	terminatingStuckAfter = 15 * time.Minute
	// unusedClaimAge keeps a claim just made, which its workload may not have started to use, out of the check.
	unusedClaimAge = 24 * time.Hour
	workloadChunk  = 500
)

// workloadLevelCheck: a finding of these checks is about the object itself, so it counts no pods.
func workloadLevelCheck(check string) bool {
	switch check {
	case "reliability.single-replica", "reliability.no-readiness-probe", "reliability.service-no-endpoints",
		"reliability.ingress-backend-missing", "efficiency.pv-released", "efficiency.pvc-unused",
		"reliability.no-pdb", "reliability.no-topology-spread", "efficiency.orphan-configmap", "efficiency.orphan-secret":
		return true
	}
	return false
}

// hygieneCheckList is the check list of a report: with the reliability checks after the others when they are on.
func hygieneCheckList(reliability bool) []HygieneCheck {
	if !reliability {
		return HygieneChecks
	}
	return append(append([]HygieneCheck{}, HygieneChecks...), HygieneReliabilityChecks...)
}

// podReliabilityFindings are the pod's own: it was told to end and has not.
func podReliabilityFindings(p corev1.Pod, now time.Time) []HygieneFinding {
	if p.DeletionTimestamp == nil || now.Sub(p.DeletionTimestamp.Time) < terminatingStuckAfter {
		return nil
	}
	node := p.Spec.NodeName
	if node == "" {
		node = "no node"
	}
	after := fmt.Sprintf("%d minutes", int(terminatingStuckAfter.Minutes()))
	return []HygieneFinding{{Check: "reliability.terminating-stuck", Message: "still terminating, past its grace period by more than " + after + " (" + node + ")",
		MessageKey: "terminatingStuck", MessageArgs: msgArgs("after", after, "node", node)}}
}

// podClaims are the PersistentVolumeClaims a pod mounts, as namespace/name.
// podUses are the claims a pod mounts (namespace/name) and the ConfigMaps and Secrets it names (Kind/namespace/name).
func podUses(p *corev1.Pod) []string {
	out := podClaims(p)
	specRefs(p.Spec, func(kind, name string) { out = append(out, kind+"/"+p.Namespace+"/"+name) })
	return out
}

func podClaims(p *corev1.Pod) []string {
	var out []string
	for _, v := range p.Spec.Volumes {
		if v.PersistentVolumeClaim != nil {
			out = append(out, p.Namespace+"/"+v.PersistentVolumeClaim.ClaimName)
		}
		// a generic ephemeral volume makes the claim <pod>-<volume>
		if v.Ephemeral != nil {
			out = append(out, p.Namespace+"/"+p.Name+"-"+v.Name)
		}
	}
	return out
}

type reliabilityFinding struct {
	finding HygieneFinding
	own     hygieneExemption
}

// workloadSummary holds the findings of the workloads, folded as their pages are read.
type workloadSummary struct {
	findings []reliabilityFinding
	// used are the ConfigMaps and Secrets the workloads' templates name, as Kind/namespace/name (an owned or scaled
	// down workload names them too: it is what an orphan check must not count as unused)
	used map[string]bool
	// spare are the workloads of two or more replicas, for the PodDisruptionBudget check, which needs the PDB list
	spare []pdbCandidate
}

// pdbCandidate is a workload with spare replicas: its pods' labels are what a PodDisruptionBudget must select.
type pdbCandidate struct {
	finding HygieneFinding
	own     hygieneExemption
	labels  map[string]string
}

// specRefs gives each ConfigMap and Secret a pod spec names, optional or not (an optional one is still used).
func specRefs(spec corev1.PodSpec, fn func(kind, name string)) {
	for _, v := range spec.Volumes {
		if v.ConfigMap != nil {
			fn("ConfigMap", v.ConfigMap.Name)
		}
		if v.Secret != nil {
			fn("Secret", v.Secret.SecretName)
		}
		if v.Projected != nil {
			for _, src := range v.Projected.Sources {
				if src.ConfigMap != nil {
					fn("ConfigMap", src.ConfigMap.Name)
				}
				if src.Secret != nil {
					fn("Secret", src.Secret.Name)
				}
			}
		}
		if v.CSI != nil && v.CSI.NodePublishSecretRef != nil {
			fn("Secret", v.CSI.NodePublishSecretRef.Name)
		}
	}
	for _, c := range append(append([]corev1.Container{}, spec.InitContainers...), spec.Containers...) {
		for _, e := range c.EnvFrom {
			if e.ConfigMapRef != nil {
				fn("ConfigMap", e.ConfigMapRef.Name)
			}
			if e.SecretRef != nil {
				fn("Secret", e.SecretRef.Name)
			}
		}
		for _, e := range c.Env {
			if e.ValueFrom == nil {
				continue
			}
			if r := e.ValueFrom.ConfigMapKeyRef; r != nil {
				fn("ConfigMap", r.Name)
			}
			if r := e.ValueFrom.SecretKeyRef; r != nil {
				fn("Secret", r.Name)
			}
		}
	}
	for _, s := range spec.ImagePullSecrets {
		fn("Secret", s.Name)
	}
}

func (w *workloadSummary) useName(kind, namespace, name string) {
	if w.used == nil {
		w.used = map[string]bool{}
	}
	w.used[kind+"/"+namespace+"/"+name] = true
}

// use records what a pod template names; a claim it mounts counts as used while no pod of it runs (a CronJob's
// between runs, a Job's after its pods were removed).
func (w *workloadSummary) use(namespace string, spec corev1.PodSpec) {
	specRefs(spec, func(kind, name string) { w.useName(kind, namespace, name) })
	for _, v := range spec.Volumes {
		if v.PersistentVolumeClaim != nil {
			w.useName("PersistentVolumeClaim", namespace, v.PersistentVolumeClaim.ClaimName)
		}
	}
}

// add folds one Deployment, StatefulSet or DaemonSet. An object a controller owns (an operator's) is not the
// caller's to change, so it is left out; replicas is nil for a DaemonSet.
func (w *workloadSummary) add(kind, apiVersion string, meta metav1.ObjectMeta, replicas *int32, daemon bool, tmpl corev1.PodTemplateSpec) {
	w.use(meta.Namespace, tmpl.Spec)
	for _, o := range meta.OwnerReferences {
		if o.Controller != nil && *o.Controller {
			return
		}
	}
	own := parseExemption(meta.Annotations)
	put := func(f HygieneFinding) {
		f.Kind, f.APIVersion, f.Namespace, f.Name = kind, apiVersion, meta.Namespace, meta.Name
		w.findings = append(w.findings, reliabilityFinding{finding: f, own: own})
	}
	n := int32(1)
	if replicas != nil {
		n = *replicas
	}
	if !daemon && n == 0 {
		return // scaled down on purpose
	}
	if !daemon && n == 1 {
		put(HygieneFinding{Check: "reliability.single-replica", Message: "one replica: a drain or a node loss takes the workload down", MessageKey: "singleReplica"})
	}
	if !daemon && n >= 2 {
		f := HygieneFinding{Check: "reliability.no-pdb", Kind: kind, APIVersion: apiVersion, Namespace: meta.Namespace, Name: meta.Name,
			Message: "no PodDisruptionBudget selects its pods: a drain may take every replica at once", MessageKey: "noPDB"}
		w.spare = append(w.spare, pdbCandidate{finding: f, own: own, labels: tmpl.Labels})
	}
	// a template that asks for neither spread nor anti-affinity. kube-scheduler v1.37 spreads such pods by its own soft
	// defaults (hostname maxSkew 3, zone maxSkew 5, ScheduleAnyway, podtopologyspread/plugin.go), so this says the
	// workload has no constraint of its own, not that its pods will share a node
	if !daemon && n >= 3 && len(tmpl.Spec.TopologySpreadConstraints) == 0 && (tmpl.Spec.Affinity == nil || tmpl.Spec.Affinity.PodAntiAffinity == nil) {
		put(HygieneFinding{Check: "reliability.no-topology-spread", Message: "three or more replicas with no topology spread constraint or pod anti-affinity of their own: only the scheduler's soft default spread applies", MessageKey: "noTopologySpread"})
	}
	var bare []string
	for _, c := range tmpl.Spec.Containers {
		if len(c.Ports) > 0 && c.ReadinessProbe == nil {
			bare = append(bare, c.Name)
		}
	}
	if len(bare) > 0 {
		list := strings.Join(bare, ", ")
		put(HygieneFinding{Check: "reliability.no-readiness-probe", Container: list, Message: "no readinessProbe on a container that serves a port: " + list, MessageKey: "noReadinessProbe", MessageArgs: msgArgs("containers", list)})
	}
}

// collectWorkloads reads the three kinds a page at a time into in. A list that fails is named in Failed and the
// collectors, as the others are.
func collectWorkloads(ctx context.Context, cs kubernetes.Interface, ok func(string, error) bool, in *HygieneInput) {
	sum := &workloadSummary{}
	lo := metav1.ListOptions{Limit: workloadChunk}
	if ok("deployments", eachPage(ctx, lo, func(o metav1.ListOptions) (*appsv1.DeploymentList, error) {
		return cs.AppsV1().Deployments("").List(ctx, o)
	}, func(l *appsv1.DeploymentList) {
		for i := range l.Items {
			d := &l.Items[i]
			sum.add("Deployment", "apps/v1", d.ObjectMeta, d.Spec.Replicas, false, d.Spec.Template)
		}
	})) {
		in.Workloads = sum
	}
	if ok("statefulsets", eachPage(ctx, lo, func(o metav1.ListOptions) (*appsv1.StatefulSetList, error) {
		return cs.AppsV1().StatefulSets("").List(ctx, o)
	}, func(l *appsv1.StatefulSetList) {
		for i := range l.Items {
			d := &l.Items[i]
			sum.add("StatefulSet", "apps/v1", d.ObjectMeta, d.Spec.Replicas, false, d.Spec.Template)
		}
	})) {
		in.Workloads = sum
	}
	if ok("daemonsets", eachPage(ctx, lo, func(o metav1.ListOptions) (*appsv1.DaemonSetList, error) {
		return cs.AppsV1().DaemonSets("").List(ctx, o)
	}, func(l *appsv1.DaemonSetList) {
		for i := range l.Items {
			d := &l.Items[i]
			sum.add("DaemonSet", "apps/v1", d.ObjectMeta, nil, true, d.Spec.Template)
		}
	})) {
		in.Workloads = sum
	}
	// CronJobs only name what they use (their pods exist for a moment each run); no check is made of them
	ok("cronjobs", eachPage(ctx, lo, func(o metav1.ListOptions) (*batchv1.CronJobList, error) {
		return cs.BatchV1().CronJobs("").List(ctx, o)
	}, func(l *batchv1.CronJobList) {
		for i := range l.Items {
			sum.use(l.Items[i].Namespace, l.Items[i].Spec.JobTemplate.Spec.Template.Spec)
		}
	}))
	// a Job on its own (or held by a queue before its pods exist) names what it will mount
	ok("jobs", eachPage(ctx, lo, func(o metav1.ListOptions) (*batchv1.JobList, error) {
		return cs.BatchV1().Jobs("").List(ctx, o)
	}, func(l *batchv1.JobList) {
		for i := range l.Items {
			sum.use(l.Items[i].Namespace, l.Items[i].Spec.Template.Spec)
		}
	}))
	// a ServiceAccount's pull secrets are added to the pods made under it, which may not exist now
	ok("serviceaccounts", eachPage(ctx, lo, func(o metav1.ListOptions) (*corev1.ServiceAccountList, error) {
		return cs.CoreV1().ServiceAccounts("").List(ctx, o)
	}, func(l *corev1.ServiceAccountList) {
		for i := range l.Items {
			sa := &l.Items[i]
			for _, r := range sa.ImagePullSecrets {
				sum.useName("Secret", sa.Namespace, r.Name)
			}
			for _, r := range sa.Secrets {
				sum.useName("Secret", sa.Namespace, r.Name)
			}
		}
	}))
}

// anyEndpoint counts the addresses of a Service's EndpointSlices, ready or not: none means no pod is selected.
func anyEndpoint(slices []discoveryv1.EndpointSlice, namespace, service string) int {
	n := 0
	for _, s := range slices {
		if s.Namespace == namespace && s.Labels[discoveryv1.LabelServiceName] == service {
			n += len(s.Endpoints)
		}
	}
	return n
}

// ingressBackendNames are the Services an Ingress sends to, by name.
func ingressBackendNames(ing networkingv1.Ingress) []string {
	seen := map[string]bool{}
	var out []string
	add := func(b *networkingv1.IngressBackend) {
		// the AWS Load Balancer Controller's `use-annotation` port names an action annotation, not a Service
		if b != nil && b.Service != nil && b.Service.Name != "" && b.Service.Port.Name != "use-annotation" && !seen[b.Service.Name] {
			seen[b.Service.Name] = true
			out = append(out, b.Service.Name)
		}
	}
	add(ing.Spec.DefaultBackend)
	for _, r := range ing.Spec.Rules {
		if r.HTTP == nil {
			continue
		}
		for _, p := range r.HTTP.Paths {
			add(&p.Backend)
		}
	}
	return out
}

// reliabilityFindings adds the checks that read whole lists; the pod and workload ones were folded as read.
func reliabilityFindings(in HygieneInput, now time.Time, excluded map[string]bool, nsAnnotations map[string]map[string]string, claims map[string]bool, b *hygieneBuilder) {
	nsEx := func(ns string) hygieneExemption { return parseExemption(nsAnnotations[ns]) }
	if in.Workloads != nil {
		for _, rf := range in.Workloads.findings {
			if excluded[rf.finding.Namespace] {
				continue
			}
			b.addPod(rf.finding, mergeExemptions(rf.own, nsEx(rf.finding.Namespace)))
		}
	}
	if !in.Failed["services"] && !in.Failed["endpointslices"] {
		for _, s := range in.Services {
			if excluded[s.Namespace] || len(s.Spec.Selector) == 0 || s.Spec.Type == corev1.ServiceTypeExternalName {
				continue
			}
			if anyEndpoint(in.EndpointSlices, s.Namespace, s.Name) == 0 {
				b.addPod(HygieneFinding{Check: "reliability.service-no-endpoints", Kind: "Service", Namespace: s.Namespace, Name: s.Name,
					Message: "its selector matches no pod", MessageKey: "serviceNoEndpoints"}, mergeExemptions(parseExemption(s.Annotations), nsEx(s.Namespace)))
			}
		}
	}
	if !in.Failed["ingresses"] && !in.Failed["services"] {
		have := map[string]bool{}
		for _, s := range in.Services {
			have[s.Namespace+"/"+s.Name] = true
		}
		for _, ing := range in.Ingresses {
			if excluded[ing.Namespace] {
				continue
			}
			var missing []string
			for _, name := range ingressBackendNames(ing) {
				if !have[ing.Namespace+"/"+name] {
					missing = append(missing, name)
				}
			}
			if len(missing) == 0 {
				continue
			}
			sort.Strings(missing)
			list := strings.Join(missing, ", ")
			b.addPod(HygieneFinding{Check: "reliability.ingress-backend-missing", Kind: "Ingress", APIVersion: "networking.k8s.io/v1", Namespace: ing.Namespace, Name: ing.Name,
				Message: "backend Service does not exist: " + list, MessageKey: "ingressBackendMissing", MessageArgs: msgArgs("services", list)},
				mergeExemptions(parseExemption(ing.Annotations), nsEx(ing.Namespace)))
		}
	}
	if in.Workloads != nil && !in.Failed["poddisruptionbudgets"] {
		for _, c := range in.Workloads.spare {
			if excluded[c.finding.Namespace] || len(c.labels) == 0 || selectedByAnyPDB(in.PDBs, c.finding.Namespace, c.labels) {
				continue
			}
			b.addPod(c.finding, mergeExemptions(c.own, nsEx(c.finding.Namespace)))
		}
	}
	orphanFindings(in, now, excluded, nsAnnotations, claims, b)
	if !in.Failed["persistentvolumes"] {
		for _, pv := range in.PVs {
			if pv.Status.Phase != corev1.VolumeReleased && pv.Status.Phase != corev1.VolumeFailed {
				continue
			}
			phase := string(pv.Status.Phase)
			policy := string(pv.Spec.PersistentVolumeReclaimPolicy)
			b.addPod(HygieneFinding{Check: "efficiency.pv-released", Kind: "PersistentVolume", Name: pv.Name,
				Message: "phase " + phase + ", reclaim policy " + policy + ": the volume is kept and costs storage", MessageKey: "pvReleased", MessageArgs: msgArgs("phase", phase, "policy", policy)},
				[]hygieneExemption{parseExemption(pv.Annotations)})
		}
	}
	templatesRead := true
	for _, list := range []string{"deployments", "statefulsets", "daemonsets", "cronjobs", "jobs"} {
		templatesRead = templatesRead && !in.Failed[list]
	}
	if !in.Failed["persistentvolumeclaims"] && !in.Failed["pods"] && templatesRead {
		for _, pvc := range in.PVCs {
			if excluded[pvc.Namespace] || pvc.Status.Phase != corev1.ClaimBound || now.Sub(pvc.CreationTimestamp.Time) < unusedClaimAge || claims[pvc.Namespace+"/"+pvc.Name] ||
				(in.Workloads != nil && in.Workloads.used["PersistentVolumeClaim/"+pvc.Namespace+"/"+pvc.Name]) {
				continue
			}
			b.addPod(HygieneFinding{Check: "efficiency.pvc-unused", Kind: "PersistentVolumeClaim", Namespace: pvc.Namespace, Name: pvc.Name,
				Message: "bound and mounted by no pod: its volume is kept and costs storage", MessageKey: "pvcUnused"},
				mergeExemptions(parseExemption(pvc.Annotations), nsEx(pvc.Namespace)))
		}
	}
}
