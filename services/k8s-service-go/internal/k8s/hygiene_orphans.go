package k8s

import (
	"context"
	"strings"
	"time"

	networkingv1 "k8s.io/api/networking/v1"
	policyv1 "k8s.io/api/policy/v1"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/labels"
)

// Checks of hygiene_reliability.go that need a list of names: a ConfigMap or Secret nothing uses, and a workload no
// PodDisruptionBudget covers. Only names and a few metadata fields of ConfigMaps and Secrets are read — the lists go
// out as PartialObjectMetadataList, so no value leaves the API server — and nothing is kept past the report.

// namedObject is what the orphan check keeps of a ConfigMap or Secret.
type namedObject struct {
	Namespace, Name string
	Created         time.Time
	Exempt          hygieneExemption
	// Skip marks one that is not the caller's to remove or that something else uses by design.
	Skip bool
}

// namedObjectOf keeps the metadata fields the check reads. Skipped: what a controller owns, what Helm keeps its
// releases in (`owner: helm`, `sh.helm.release.v1.*`), the root CA ConfigMap every namespace has, and a Secret that
// holds a ServiceAccount's token.
func namedObjectOf(m *metav1.ObjectMeta) namedObject {
	skip := len(m.OwnerReferences) > 0 || m.Labels["owner"] == "helm" || strings.HasPrefix(m.Name, "sh.helm.release.v1.") ||
		m.Name == "kube-root-ca.crt" || m.Annotations["kubernetes.io/service-account.name"] != ""
	return namedObject{Namespace: m.Namespace, Name: m.Name, Created: m.CreationTimestamp.Time, Exempt: parseExemption(m.Annotations), Skip: skip}
}

// collectNamed lists a core resource's names across namespaces as metadata only, as the caller.
func collectNamed(ctx context.Context, s *Service, resource string, ok func(string, error) bool) []namedObject {
	var out []namedObject
	err := s.eachMetadataIn(ctx, []string{"api", "v1"}, "", resource, func(m *metav1.ObjectMeta) { out = append(out, namedObjectOf(m)) })
	if !ok(resource, err) {
		return nil
	}
	return out
}

// ingressUses are the Secrets an Ingress names — its TLS secrets, and the annotations controllers read a Secret
// from (a value is `name` or `namespace/name`) — as Secret/namespace/name; a ConfigMap an annotation names too.
func ingressUses(ing networkingv1.Ingress) []string {
	var out []string
	for _, t := range ing.Spec.TLS {
		if t.SecretName != "" {
			out = append(out, "Secret/"+ing.Namespace+"/"+t.SecretName)
		}
	}
	for k, v := range ing.Annotations {
		kind := ""
		switch {
		case strings.Contains(k, "secret"):
			kind = "Secret"
		case strings.Contains(k, "configmap"):
			kind = "ConfigMap"
		default:
			continue
		}
		if strings.Contains(v, "/") {
			out = append(out, kind+"/"+v)
		} else if v != "" {
			out = append(out, kind+"/"+ing.Namespace+"/"+v)
		}
	}
	return out
}

// orphanFindings: a ConfigMap or Secret no pod, workload template, CronJob or Ingress names. Not judged unless every
// list the uses come from was read; one made in the last day is left alone. What operators and controllers read by
// label or by a name they build (a Grafana dashboard sidecar, a Prometheus rule selector, an Argo CD repository) is
// not visible here and shows as unused: the exemption annotation or the namespace's is the way to say it is used.
func orphanFindings(in HygieneInput, now time.Time, excluded map[string]bool, nsAnnotations map[string]map[string]string, podUsed map[string]bool, b *hygieneBuilder) {
	for _, list := range []string{"pods", "deployments", "statefulsets", "daemonsets", "cronjobs", "ingresses"} {
		if in.Failed[list] {
			return
		}
	}
	if in.Workloads == nil {
		return
	}
	used := func(kind, ns, name string) bool {
		k := kind + "/" + ns + "/" + name
		return podUsed[k] || in.Workloads.used[k]
	}
	for _, ing := range in.Ingresses {
		for _, u := range ingressUses(ing) {
			if in.Workloads.used == nil {
				in.Workloads.used = map[string]bool{}
			}
			in.Workloads.used[u] = true
		}
	}
	judge := func(objs []namedObject, kind, check, key string) {
		for _, o := range objs {
			if o.Skip || excluded[o.Namespace] || now.Sub(o.Created) < unusedClaimAge || used(kind, o.Namespace, o.Name) {
				continue
			}
			b.addPod(HygieneFinding{Check: check, Kind: kind, Namespace: o.Namespace, Name: o.Name,
				Message: "no pod, workload template, CronJob or Ingress names it", MessageKey: key},
				mergeExemptions(o.Exempt, parseExemption(nsAnnotations[o.Namespace])))
		}
	}
	if !in.Failed["configmaps"] {
		judge(in.ConfigMaps, "ConfigMap", "efficiency.orphan-configmap", "orphanConfigMap")
	}
	if !in.Failed["secrets"] {
		judge(in.Secrets, "Secret", "efficiency.orphan-secret", "orphanSecret")
	}
}

// selectedByAnyPDB: some PodDisruptionBudget of the namespace selects pods with these labels. A PDB with no selector
// selects none; an empty one selects every pod of the namespace.
func selectedByAnyPDB(pdbs []policyv1.PodDisruptionBudget, namespace string, podLabels map[string]string) bool {
	for _, p := range pdbs {
		if p.Namespace != namespace {
			continue
		}
		sel, err := metav1.LabelSelectorAsSelector(p.Spec.Selector)
		if err != nil {
			continue
		}
		if sel.Matches(labels.Set(podLabels)) {
			return true
		}
	}
	return false
}
