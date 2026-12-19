package k8s

import (
	"testing"
	"time"

	appsv1 "k8s.io/api/apps/v1"
	corev1 "k8s.io/api/core/v1"
	discoveryv1 "k8s.io/api/discovery/v1"
	networkingv1 "k8s.io/api/networking/v1"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/client-go/kubernetes/fake"
)

func relFindings(rep HygieneReport, check string) []HygieneFinding {
	var out []HygieneFinding
	for _, f := range rep.Findings {
		if f.Check == check {
			out = append(out, f)
		}
	}
	return out
}

func relWorkload(kind, ns, name string, replicas *int32, ports bool, probe bool) *workloadSummary {
	c := corev1.Container{Name: "app"}
	if ports {
		c.Ports = []corev1.ContainerPort{{ContainerPort: 80}}
	}
	if probe {
		c.ReadinessProbe = &corev1.Probe{}
	}
	w := &workloadSummary{}
	w.add(kind, "apps/v1", metav1.ObjectMeta{Namespace: ns, Name: name}, replicas, false, corev1.PodTemplateSpec{Spec: corev1.PodSpec{Containers: []corev1.Container{c}}})
	return w
}

func TestReliability_OffAddsNoCheck(t *testing.T) {
	in := HygieneInput{Failed: map[string]bool{}, Workloads: relWorkload("Deployment", "a", "web", ptr(int32(1)), true, false)}
	rep := EvaluateHygiene(in, HygieneOptions{Now: hygieneNow})
	if len(rep.Checks) != len(HygieneChecks) || len(rep.Findings) != 0 {
		t.Fatalf("checks=%d findings=%d, want the report before", len(rep.Checks), len(rep.Findings))
	}
}

func TestReliability_WorkloadChecks(t *testing.T) {
	in := HygieneInput{Failed: map[string]bool{}, Workloads: relWorkload("Deployment", "a", "web", ptr(int32(1)), true, false)}
	rep := EvaluateHygiene(in, HygieneOptions{Now: hygieneNow, Reliability: true})
	if len(rep.Checks) != len(HygieneChecks)+len(HygieneReliabilityChecks) {
		t.Fatalf("checks = %d", len(rep.Checks))
	}
	if got := relFindings(rep, "reliability.single-replica"); len(got) != 1 || got[0].Pods != 0 || got[0].Name != "web" {
		t.Fatalf("single-replica = %+v", got)
	}
	if got := relFindings(rep, "reliability.no-readiness-probe"); len(got) != 1 || got[0].Container != "app" {
		t.Fatalf("no-readiness-probe = %+v", got)
	}
}

func TestReliability_WorkloadBoundaries(t *testing.T) {
	cases := map[string]*workloadSummary{
		"scaled to zero":      relWorkload("Deployment", "a", "w", ptr(int32(0)), true, false),
		"two replicas, probe": relWorkload("Deployment", "a", "w", ptr(int32(2)), true, true),
		"no port (a worker)":  relWorkload("Deployment", "a", "w", ptr(int32(2)), false, false),
	}
	for name, w := range cases {
		rep := EvaluateHygiene(HygieneInput{Failed: map[string]bool{}, Workloads: w}, HygieneOptions{Now: hygieneNow, Reliability: true})
		if len(rep.Findings) != 0 {
			t.Errorf("%s: findings %+v", name, rep.Findings)
		}
	}
	owned := &workloadSummary{}
	owned.add("Deployment", "apps/v1", metav1.ObjectMeta{Namespace: "a", Name: "op", OwnerReferences: []metav1.OwnerReference{{Controller: ptr(true), Kind: "Thing"}}}, ptr(int32(1)), false, corev1.PodTemplateSpec{})
	if len(owned.findings) != 0 {
		t.Errorf("an operator's workload is judged: %+v", owned.findings)
	}
	ds := &workloadSummary{}
	ds.add("DaemonSet", "apps/v1", metav1.ObjectMeta{Namespace: "a", Name: "d"}, nil, true, corev1.PodTemplateSpec{})
	if len(ds.findings) != 0 {
		t.Errorf("a DaemonSet has no replica count: %+v", ds.findings)
	}
}

func TestReliability_ExemptionAndExcludedNamespace(t *testing.T) {
	w := &workloadSummary{}
	w.add("Deployment", "apps/v1", metav1.ObjectMeta{Namespace: "a", Name: "w", Annotations: map[string]string{HygieneExemptAnnotation: "reliability.single-replica", HygieneExemptReasonAnnotation: "batch"}}, ptr(int32(1)), false, corev1.PodTemplateSpec{})
	w.add("Deployment", "apps/v1", metav1.ObjectMeta{Namespace: "kube-system", Name: "x"}, ptr(int32(1)), false, corev1.PodTemplateSpec{})
	rep := EvaluateHygiene(HygieneInput{Failed: map[string]bool{}, Workloads: w}, HygieneOptions{Now: hygieneNow, Reliability: true, ExcludeNamespaces: []string{"kube-system"}})
	got := relFindings(rep, "reliability.single-replica")
	if len(got) != 1 || !got[0].Exempt || got[0].ExemptReason != "batch" {
		t.Fatalf("got %+v", got)
	}
}

func TestReliability_ServiceAndIngress(t *testing.T) {
	svc := func(name string, sel map[string]string, typ corev1.ServiceType) corev1.Service {
		return corev1.Service{ObjectMeta: metav1.ObjectMeta{Namespace: "a", Name: name}, Spec: corev1.ServiceSpec{Selector: sel, Type: typ}}
	}
	slice := discoveryv1.EndpointSlice{ObjectMeta: metav1.ObjectMeta{Namespace: "a", Name: "s1-x", Labels: map[string]string{discoveryv1.LabelServiceName: "s1"}},
		Endpoints: []discoveryv1.Endpoint{{Addresses: []string{"10.0.0.1"}}}}
	backend := func(name string) networkingv1.IngressBackend {
		return networkingv1.IngressBackend{Service: &networkingv1.IngressServiceBackend{Name: name}}
	}
	ing := networkingv1.Ingress{ObjectMeta: metav1.ObjectMeta{Namespace: "a", Name: "ing"}, Spec: networkingv1.IngressSpec{
		DefaultBackend: ptr(backend("gone")),
		Rules:          []networkingv1.IngressRule{{IngressRuleValue: networkingv1.IngressRuleValue{HTTP: &networkingv1.HTTPIngressRuleValue{Paths: []networkingv1.HTTPIngressPath{{Backend: backend("s1")}, {Backend: backend("gone")}}}}}}}}
	in := HygieneInput{Failed: map[string]bool{},
		Services:       []corev1.Service{svc("s1", map[string]string{"a": "b"}, ""), svc("empty", map[string]string{"a": "c"}, ""), svc("ext", nil, ""), svc("name", map[string]string{"a": "d"}, corev1.ServiceTypeExternalName)},
		EndpointSlices: []discoveryv1.EndpointSlice{slice},
		Ingresses:      []networkingv1.Ingress{ing}}
	rep := EvaluateHygiene(in, HygieneOptions{Now: hygieneNow, Reliability: true})
	if got := relFindings(rep, "reliability.service-no-endpoints"); len(got) != 1 || got[0].Name != "empty" {
		t.Fatalf("service-no-endpoints = %+v", got)
	}
	got := relFindings(rep, "reliability.ingress-backend-missing")
	if len(got) != 1 || got[0].MessageArgs["services"] != "gone" {
		t.Fatalf("ingress = %+v", got)
	}
	in.Failed["services"] = true
	rep = EvaluateHygiene(in, HygieneOptions{Now: hygieneNow, Reliability: true})
	if len(relFindings(rep, "reliability.ingress-backend-missing"))+len(relFindings(rep, "reliability.service-no-endpoints")) != 0 {
		t.Fatalf("a Service list that failed gave findings")
	}
}

func TestReliability_VolumesAndTerminatingPods(t *testing.T) {
	old := metav1.NewTime(hygieneNow.Add(-72 * time.Hour))
	pv := func(name string, ph corev1.PersistentVolumePhase) corev1.PersistentVolume {
		return corev1.PersistentVolume{ObjectMeta: metav1.ObjectMeta{Name: name}, Status: corev1.PersistentVolumeStatus{Phase: ph}}
	}
	pvc := func(name string, created metav1.Time) corev1.PersistentVolumeClaim {
		return corev1.PersistentVolumeClaim{ObjectMeta: metav1.ObjectMeta{Namespace: "a", Name: name, CreationTimestamp: created}, Status: corev1.PersistentVolumeClaimStatus{Phase: corev1.ClaimBound}}
	}
	used := compliantPod("a", "p")
	used.Spec.Volumes = append(used.Spec.Volumes, corev1.Volume{Name: "d", VolumeSource: corev1.VolumeSource{PersistentVolumeClaim: &corev1.PersistentVolumeClaimVolumeSource{ClaimName: "used"}}})
	gone := compliantPod("a", "q")
	del := metav1.NewTime(hygieneNow.Add(-time.Hour))
	gone.DeletionTimestamp = &del
	fresh := compliantPod("a", "r")
	soon := metav1.NewTime(hygieneNow.Add(-time.Minute))
	fresh.DeletionTimestamp = &soon
	in := HygieneInput{Failed: map[string]bool{}, Pods: []corev1.Pod{used, gone, fresh},
		PVs:  []corev1.PersistentVolume{pv("r", corev1.VolumeReleased), pv("b", corev1.VolumeBound), pv("f", corev1.VolumeFailed)},
		PVCs: []corev1.PersistentVolumeClaim{pvc("used", old), pvc("idle", old), pvc("new", metav1.NewTime(hygieneNow.Add(-time.Hour)))}}
	rep := EvaluateHygiene(in, HygieneOptions{Now: hygieneNow, Reliability: true})
	if got := relFindings(rep, "efficiency.pv-released"); len(got) != 2 {
		t.Fatalf("pv-released = %+v", got)
	}
	if got := relFindings(rep, "efficiency.pvc-unused"); len(got) != 1 || got[0].Name != "idle" {
		t.Fatalf("pvc-unused = %+v", got)
	}
	if got := relFindings(rep, "reliability.terminating-stuck"); len(got) != 1 || got[0].Name != "q" {
		t.Fatalf("terminating-stuck = %+v", got)
	}
	in.Failed["pods"] = true
	rep = EvaluateHygiene(in, HygieneOptions{Now: hygieneNow, Reliability: true})
	if len(relFindings(rep, "efficiency.pvc-unused")) != 0 {
		t.Fatalf("pods not read, claims judged")
	}
}

func TestReliability_CollectReadsTheListsAndFoldsThem(t *testing.T) {
	d := &appsv1.Deployment{ObjectMeta: metav1.ObjectMeta{Namespace: "a", Name: "web"}, Spec: appsv1.DeploymentSpec{Replicas: ptr(int32(1))}}
	cs := fake.NewClientset(d)
	var in HygieneInput
	in.Failed = map[string]bool{}
	collectWorkloads(t.Context(), cs, func(string, error) bool { return true }, &in)
	if in.Workloads == nil || len(in.Workloads.findings) != 1 {
		t.Fatalf("workloads = %+v", in.Workloads)
	}
}

// An Ingress backend whose port is the load balancer controller's `use-annotation` names an action annotation, not a Service.
func TestIngressBackendNames_UseAnnotationIsNoService(t *testing.T) {
	ing := networkingv1.Ingress{Spec: networkingv1.IngressSpec{Rules: []networkingv1.IngressRule{{IngressRuleValue: networkingv1.IngressRuleValue{HTTP: &networkingv1.HTTPIngressRuleValue{Paths: []networkingv1.HTTPIngressPath{
		{Backend: networkingv1.IngressBackend{Service: &networkingv1.IngressServiceBackend{Name: "ssl-redirect", Port: networkingv1.ServiceBackendPort{Name: "use-annotation"}}}},
		{Backend: networkingv1.IngressBackend{Service: &networkingv1.IngressServiceBackend{Name: "web", Port: networkingv1.ServiceBackendPort{Number: 80}}}},
	}}}}}}}
	if got := ingressBackendNames(ing); len(got) != 1 || got[0] != "web" {
		t.Fatalf("backends = %v", got)
	}
}
