package k8s

import (
	"context"
	"strings"
	"time"

	corev1 "k8s.io/api/core/v1"
	networkingv1 "k8s.io/api/networking/v1"
	policyv1 "k8s.io/api/policy/v1"
	storagev1 "k8s.io/api/storage/v1"
	apierrors "k8s.io/apimachinery/pkg/api/errors"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/apis/meta/v1/unstructured"
	"k8s.io/apimachinery/pkg/labels"
	"k8s.io/apimachinery/pkg/runtime/schema"
	"k8s.io/client-go/kubernetes"
)

// Checks of hygiene_reliability.go that need a list of names: a ConfigMap or Secret nothing uses, and a workload no
// PodDisruptionBudget covers. Only names and a few metadata fields of ConfigMaps and Secrets are read — the lists go
// out as PartialObjectMetadataList, so no data field is asked for (annotations come with the metadata, and are not
// kept: a kubectl-applied Secret's last-applied annotation holds its data, which stays in memory for the page only) —
// and nothing is kept past the report.

// namedObject is what the orphan check keeps of a ConfigMap or Secret.
type namedObject struct {
	Namespace, Name string
	Created         time.Time
	Exempt          hygieneExemption
	// Skip marks one that is not the caller's to remove or that something else uses by design.
	Skip bool
}

// namedObjectOf keeps the metadata fields the check reads. Skipped: what a controller owns, what Helm keeps its
// releases in (`owner: helm`, `sh.helm.release.v1.*`), the root CA ConfigMap every namespace has, a Secret that
// holds a ServiceAccount's token, and a Secret cert-manager keeps a Certificate in (it has no owner by default and is
// named by a Gateway, an Ingress or nothing the check can see).
func namedObjectOf(m *metav1.ObjectMeta) namedObject {
	skip := len(m.OwnerReferences) > 0 || m.Labels["owner"] == "helm" || strings.HasPrefix(m.Name, "sh.helm.release.v1.") ||
		m.Name == "kube-root-ca.crt" || m.Annotations["kubernetes.io/service-account.name"] != "" ||
		m.Annotations["cert-manager.io/certificate-name"] != ""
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

// csiSecretUses are the Secrets a PersistentVolume's CSI source names, as Secret/namespace/name.
func csiSecretUses(pv corev1.PersistentVolume) []string {
	if pv.Spec.CSI == nil {
		return nil
	}
	var out []string
	for _, r := range []*corev1.SecretReference{pv.Spec.CSI.ControllerPublishSecretRef, pv.Spec.CSI.NodeStageSecretRef,
		pv.Spec.CSI.NodePublishSecretRef, pv.Spec.CSI.ControllerExpandSecretRef, pv.Spec.CSI.NodeExpandSecretRef} {
		if r != nil && r.Name != "" {
			out = append(out, "Secret/"+r.Namespace+"/"+r.Name)
		}
	}
	return out
}

// storageClassUses are the Secrets a StorageClass's CSI parameters name (`csi.storage.k8s.io/<role>-secret-name` and
// `-secret-namespace`). A name or namespace written as a template (`${pvc.namespace}`) is read as any namespace; a
// templated name names nothing the check can know.
func storageClassUses(sc storagev1.StorageClass) []string {
	const prefix, nameSuffix, nsSuffix = "csi.storage.k8s.io/", "-secret-name", "-secret-namespace"
	var out []string
	for k, name := range sc.Parameters {
		if !strings.HasPrefix(k, prefix) || !strings.HasSuffix(k, nameSuffix) || name == "" || strings.Contains(name, "${") {
			continue
		}
		ns := sc.Parameters[strings.TrimSuffix(k, nameSuffix)+nsSuffix]
		if ns == "" || strings.Contains(ns, "${") {
			ns = "*"
		}
		out = append(out, "Secret/"+ns+"/"+name)
	}
	return out
}

// gatewayUses are the Secrets a Gateway's listeners name as certificates (certificateRefs of the Secret kind, in the
// Gateway's namespace unless a ref names one).
func gatewayUses(u *unstructured.Unstructured) []string {
	listeners, _, _ := unstructured.NestedSlice(u.Object, "spec", "listeners")
	var out []string
	for _, l := range listeners {
		lm, _ := l.(map[string]interface{})
		refs, _, _ := unstructured.NestedSlice(lm, "tls", "certificateRefs")
		for _, r := range refs {
			rm, _ := r.(map[string]interface{})
			if kind := mapStr(rm, "kind"); (kind != "" && kind != "Secret") || (mapStr(rm, "group") != "" && mapStr(rm, "group") != "core") {
				continue
			}
			ns := mapStr(rm, "namespace")
			if ns == "" {
				ns = u.GetNamespace()
			}
			if name := mapStr(rm, "name"); name != "" {
				out = append(out, "Secret/"+ns+"/"+name)
			}
		}
	}
	return out
}

var gatewayGVR = schema.GroupVersionResource{Group: "gateway.networking.k8s.io", Version: "v1", Resource: "gateways"}

// collectOrphanUses reads what else names a Secret: StorageClasses and Gateways, kept only as the names they use. An
// API that is not served (no Gateway API) is no failure; a list that fails is named in Failed, and no orphan is judged.
func collectOrphanUses(ctx context.Context, s *Service, cs kubernetes.Interface, ok func(string, error) bool, in *HygieneInput) {
	in.ExtraUses = map[string]bool{}
	if l, err := cs.StorageV1().StorageClasses().List(ctx, metav1.ListOptions{}); ok("storageclasses", err) {
		for _, sc := range l.Items {
			for _, u := range storageClassUses(sc) {
				in.ExtraUses[u] = true
			}
		}
	}
	dyn := s.dynamicCtx(ctx)
	if dyn == nil {
		return
	}
	err := eachPage(ctx, metav1.ListOptions{Limit: workloadChunk}, func(o metav1.ListOptions) (*unstructured.UnstructuredList, error) {
		page, err := dyn.Resource(gatewayGVR).List(ctx, o)
		return page, laterPageFailed(err, o.Continue)
	}, func(l *unstructured.UnstructuredList) {
		for i := range l.Items {
			for _, u := range gatewayUses(&l.Items[i]) {
				in.ExtraUses[u] = true
			}
		}
	})
	if apierrors.IsNotFound(err) {
		err = nil
	}
	ok("gateways", err)
}

// orphanUseLists are the lists the uses of a ConfigMap or Secret come from.
var orphanUseLists = []string{"pods", "deployments", "statefulsets", "daemonsets", "cronjobs", "jobs", "serviceaccounts", "ingresses", "gateways", "storageclasses", "persistentvolumes"}

// orphanFindings: a ConfigMap or Secret no pod, workload template, Job, CronJob, Ingress, Gateway, ServiceAccount,
// PersistentVolume or StorageClass names. Not judged unless every list the uses come from was read; one made in the
// last day is left alone. What operators and controllers read by
// label or by a name they build (a Grafana dashboard sidecar, a Prometheus rule selector, an Argo CD repository) is
// not visible here and shows as unused: the exemption annotation or the namespace's is the way to say it is used.
func orphanFindings(in HygieneInput, now time.Time, excluded map[string]bool, nsAnnotations map[string]map[string]string, podUsed map[string]bool, b *hygieneBuilder) {
	for _, list := range orphanUseLists {
		if in.Failed[list] {
			return
		}
	}
	if in.Workloads == nil {
		return
	}
	pvUses := map[string]bool{}
	for _, pv := range in.PVs {
		for _, u := range csiSecretUses(pv) {
			pvUses[u] = true
		}
	}
	used := func(kind, ns, name string) bool {
		k := kind + "/" + ns + "/" + name
		return podUsed[k] || in.Workloads.used[k] || in.ExtraUses[k] || in.ExtraUses[kind+"/*/"+name] || pvUses[k]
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
