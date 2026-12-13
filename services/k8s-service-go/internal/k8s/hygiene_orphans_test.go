package k8s

import (
	"testing"
	"time"

	corev1 "k8s.io/api/core/v1"
	networkingv1 "k8s.io/api/networking/v1"
	policyv1 "k8s.io/api/policy/v1"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
)

var oldEnough = hygieneNow.Add(-72 * time.Hour)

func obj1(ns, name string) namedObject {
	return namedObject{Namespace: ns, Name: name, Created: oldEnough}
}

func orphanInput() HygieneInput {
	spec := corev1.PodSpec{
		Volumes:    []corev1.Volume{{Name: "c", VolumeSource: corev1.VolumeSource{ConfigMap: &corev1.ConfigMapVolumeSource{LocalObjectReference: corev1.LocalObjectReference{Name: "cfg-pod"}}}}},
		Containers: []corev1.Container{{Name: "c", EnvFrom: []corev1.EnvFromSource{{SecretRef: &corev1.SecretEnvSource{LocalObjectReference: corev1.LocalObjectReference{Name: "sec-tmpl"}, Optional: ptr(true)}}}}},
	}
	w := &workloadSummary{}
	w.add("Deployment", "apps/v1", metav1.ObjectMeta{Namespace: "a", Name: "d"}, ptr(int32(0)), false, corev1.PodTemplateSpec{Spec: spec})
	pod := compliantPod("a", "p")
	pod.Spec.Volumes = append(pod.Spec.Volumes, corev1.Volume{Name: "c", VolumeSource: corev1.VolumeSource{ConfigMap: &corev1.ConfigMapVolumeSource{LocalObjectReference: corev1.LocalObjectReference{Name: "cfg-live"}}}})
	ing := networkingv1.Ingress{ObjectMeta: metav1.ObjectMeta{Namespace: "a", Name: "i", Annotations: map[string]string{"nginx.ingress.kubernetes.io/auth-secret": "auth-sec"}},
		Spec: networkingv1.IngressSpec{TLS: []networkingv1.IngressTLS{{SecretName: "tls-sec"}}}}
	owned := obj1("a", "owned")
	owned.Skip = true
	young := obj1("a", "young")
	young.Created = hygieneNow.Add(-time.Hour)
	exempt := obj1("a", "kept")
	exempt.Exempt = parseExemption(map[string]string{HygieneExemptAnnotation: "efficiency.orphan-configmap", HygieneExemptReasonAnnotation: "read by a dashboard sidecar"})
	return HygieneInput{Failed: map[string]bool{}, Workloads: w, Pods: []corev1.Pod{pod}, Ingresses: []networkingv1.Ingress{ing},
		ConfigMaps: []namedObject{obj1("a", "cfg-pod"), obj1("a", "cfg-live"), obj1("a", "cfg-orphan"), owned, young, exempt, obj1("kube-system", "other")},
		Secrets:    []namedObject{obj1("a", "sec-tmpl"), obj1("a", "tls-sec"), obj1("a", "auth-sec"), obj1("a", "sec-orphan")}}
}

func TestOrphans_OnlyWhatNothingNames(t *testing.T) {
	rep := EvaluateHygiene(orphanInput(), HygieneOptions{Now: hygieneNow, Reliability: true, ExcludeNamespaces: []string{"kube-system"}})
	cms := relFindings(rep, "efficiency.orphan-configmap")
	var names []string
	for _, f := range cms {
		names = append(names, f.Name)
		if f.Pods != 0 {
			t.Errorf("a ConfigMap row counts pods: %+v", f)
		}
	}
	// "kept" is exempt (still a row, marked), "owned", "young" and the excluded namespace's are left out
	if len(cms) != 2 || cms[0].Name != "cfg-orphan" || cms[1].Name != "kept" || !cms[1].Exempt {
		t.Fatalf("orphan ConfigMaps = %v %+v", names, cms)
	}
	secrets := relFindings(rep, "efficiency.orphan-secret")
	if len(secrets) != 1 || secrets[0].Name != "sec-orphan" {
		t.Fatalf("orphan Secrets = %+v", secrets)
	}
}

func TestOrphans_NotJudgedWhenAUsesListFailed(t *testing.T) {
	for _, list := range []string{"pods", "deployments", "statefulsets", "daemonsets", "cronjobs", "ingresses"} {
		in := orphanInput()
		in.Failed[list] = true
		rep := EvaluateHygiene(in, HygieneOptions{Now: hygieneNow, Reliability: true})
		if len(relFindings(rep, "efficiency.orphan-configmap"))+len(relFindings(rep, "efficiency.orphan-secret")) != 0 {
			t.Errorf("%s failed but orphans were judged", list)
		}
	}
	in := orphanInput()
	in.Failed["secrets"] = true
	rep := EvaluateHygiene(in, HygieneOptions{Now: hygieneNow, Reliability: true})
	if len(relFindings(rep, "efficiency.orphan-secret")) != 0 || len(relFindings(rep, "efficiency.orphan-configmap")) == 0 {
		t.Errorf("a failed Secret list should skip only the Secret check")
	}
}

func TestNamedObjectOf_SkipsWhatIsNotTheCallersToRemove(t *testing.T) {
	cases := map[string]metav1.ObjectMeta{
		"owned":     {Name: "x", OwnerReferences: []metav1.OwnerReference{{Kind: "Thing"}}},
		"helm":      {Name: "sh.helm.release.v1.app.v3"},
		"helmLabel": {Name: "x", Labels: map[string]string{"owner": "helm"}},
		"rootCA":    {Name: "kube-root-ca.crt"},
		"saToken":   {Name: "x", Annotations: map[string]string{"kubernetes.io/service-account.name": "robot"}},
	}
	for name, m := range cases {
		if !namedObjectOf(&m).Skip {
			t.Errorf("%s not skipped", name)
		}
	}
	if namedObjectOf(&metav1.ObjectMeta{Name: "plain"}).Skip {
		t.Errorf("a plain object is skipped")
	}
}

func TestPDBAndTopologyChecks(t *testing.T) {
	tmpl := func(labels map[string]string, spread bool, anti bool) corev1.PodTemplateSpec {
		t := corev1.PodTemplateSpec{ObjectMeta: metav1.ObjectMeta{Labels: labels}}
		if spread {
			t.Spec.TopologySpreadConstraints = []corev1.TopologySpreadConstraint{{TopologyKey: "zone"}}
		}
		if anti {
			t.Spec.Affinity = &corev1.Affinity{PodAntiAffinity: &corev1.PodAntiAffinity{}}
		}
		return t
	}
	w := &workloadSummary{}
	meta := func(name string) metav1.ObjectMeta { return metav1.ObjectMeta{Namespace: "a", Name: name} }
	w.add("Deployment", "apps/v1", meta("covered"), ptr(int32(3)), false, tmpl(map[string]string{"app": "covered"}, true, false))
	w.add("Deployment", "apps/v1", meta("bare"), ptr(int32(3)), false, tmpl(map[string]string{"app": "bare"}, false, false))
	w.add("Deployment", "apps/v1", meta("anti"), ptr(int32(3)), false, tmpl(map[string]string{"app": "anti"}, false, true))
	w.add("Deployment", "apps/v1", meta("two"), ptr(int32(2)), false, tmpl(map[string]string{"app": "two"}, false, false))
	w.add("Deployment", "apps/v1", meta("single"), ptr(int32(1)), false, tmpl(map[string]string{"app": "single"}, false, false))
	pdbs := []policyv1.PodDisruptionBudget{{ObjectMeta: metav1.ObjectMeta{Namespace: "a", Name: "p"}, Spec: policyv1.PodDisruptionBudgetSpec{Selector: &metav1.LabelSelector{MatchLabels: map[string]string{"app": "covered"}}}}}
	rep := EvaluateHygiene(HygieneInput{Failed: map[string]bool{}, Workloads: w, PDBs: pdbs}, HygieneOptions{Now: hygieneNow, Reliability: true})
	var noPDB []string
	for _, f := range relFindings(rep, "reliability.no-pdb") {
		noPDB = append(noPDB, f.Name)
	}
	if len(noPDB) != 3 || noPDB[0] != "anti" || noPDB[1] != "bare" || noPDB[2] != "two" {
		t.Fatalf("no-pdb = %v", noPDB)
	}
	topo := relFindings(rep, "reliability.no-topology-spread")
	if len(topo) != 1 || topo[0].Name != "bare" {
		t.Fatalf("no-topology-spread = %+v", topo)
	}
	in := HygieneInput{Failed: map[string]bool{"poddisruptionbudgets": true}, Workloads: w, PDBs: pdbs}
	if got := relFindings(EvaluateHygiene(in, HygieneOptions{Now: hygieneNow, Reliability: true}), "reliability.no-pdb"); len(got) != 0 {
		t.Fatalf("PDB list failed but %d rows", len(got))
	}
	// a PDB with an empty selector selects every pod of its namespace
	all := []policyv1.PodDisruptionBudget{{ObjectMeta: metav1.ObjectMeta{Namespace: "a", Name: "all"}, Spec: policyv1.PodDisruptionBudgetSpec{Selector: &metav1.LabelSelector{}}}}
	if !selectedByAnyPDB(all, "a", map[string]string{"x": "y"}) || selectedByAnyPDB(all, "b", map[string]string{"x": "y"}) {
		t.Fatalf("empty selector rule")
	}
}
