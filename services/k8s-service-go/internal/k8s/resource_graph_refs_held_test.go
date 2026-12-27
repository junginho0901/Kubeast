package k8s

import (
	"slices"
	"testing"

	corev1 "k8s.io/api/core/v1"
	networkingv1 "k8s.io/api/networking/v1"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
)

func ephemeralPod(name, owner string) corev1.Pod {
	opts := []podOpt{func(p *corev1.Pod) {
		p.Spec.Volumes = append(p.Spec.Volumes, corev1.Volume{Name: "scratch", VolumeSource: corev1.VolumeSource{Ephemeral: &corev1.EphemeralVolumeSource{}}})
	}}
	p := groupTestPod(name, "ReplicaSet", owner, "node-a", opts...)
	if owner == "" {
		p.OwnerReferences = nil
	}
	return p
}

// A generic ephemeral volume's claim (<pod>-<volume>), a pod without an owner's ServiceAccount and an Ingress's TLS
// Secret are linked: without an edge an object in use reads as unused.
func TestResourceGraphReferencesHeldByPodsAndIngresses(t *testing.T) {
	bare := ephemeralPod("solo", "")
	bare.Spec.ServiceAccountName = "runner"
	owned := ephemeralPod("web-rs-00", "web-rs")
	owned.Spec.ServiceAccountName = "runner"
	meta := func(name string) metav1.ObjectMeta { return metav1.ObjectMeta{Namespace: "shop", Name: name} }
	res := &rgResources{
		pods:            []rgPod{toRGPod(&bare), toRGPod(&owned)},
		serviceAccounts: []corev1.ServiceAccount{{ObjectMeta: meta("runner")}},
		secrets:         []corev1.Secret{{ObjectMeta: meta("web-tls")}},
		pvcs:            []corev1.PersistentVolumeClaim{{ObjectMeta: meta("solo-scratch")}, {ObjectMeta: meta("web-rs-00-scratch")}},
		ingresses: []networkingv1.Ingress{{ObjectMeta: meta("web"), Spec: networkingv1.IngressSpec{TLS: []networkingv1.IngressTLS{
			{SecretName: "web-tls"}, {SecretName: "gone-tls"}, {Hosts: []string{"default-cert.example"}}, {SecretName: "web-tls"},
		}}}},
	}
	nodes, edges := buildResourceGraph(res, nil, ResourceGraphOptions{})
	var got []string
	for _, e := range edges {
		if e.Target == "PersistentVolumeClaim/shop/solo-scratch" || e.Target == "PersistentVolumeClaim/shop/web-rs-00-scratch" ||
			e.Type == RGEdgeSAUsedBy || e.Source == "Ingress/shop/web" {
			got = append(got, e.Source+" "+e.Type+" "+e.Target)
		}
	}
	slices.Sort(got)
	want := []string{
		"Ingress/shop/web tls Secret/shop/gone-tls",
		"Ingress/shop/web tls Secret/shop/web-tls",
		"Pod/shop/solo mounts PersistentVolumeClaim/shop/solo-scratch",
		"Pod/shop/web-rs-00 mounts PersistentVolumeClaim/shop/web-rs-00-scratch",
		"ServiceAccount/shop/runner sa_used_by Pod/shop/solo",
	}
	if !slices.Equal(got, want) {
		t.Errorf("edges %q, want %q", got, want)
	}
	if n := nodes["Secret/shop/gone-tls"]; n.Status != "Missing" || n.Health != "warn" {
		t.Errorf("a TLS Secret that is not there: %q %q", n.Status, n.Health)
	}
}

// The claim each pod of a template makes for itself does not keep the pods out of a group.
func TestResourceGraphGroupsPodsWithEphemeralVolumes(t *testing.T) {
	res := &rgResources{}
	for i := 0; i < 12; i++ {
		p := ephemeralPod("web-rs-"+string(rune('a'+i)), "web-rs")
		res.pods = append(res.pods, toRGPod(&p))
		res.pvcs = append(res.pvcs, corev1.PersistentVolumeClaim{ObjectMeta: metav1.ObjectMeta{Namespace: "shop", Name: p.Name + "-scratch"},
			Status: corev1.PersistentVolumeClaimStatus{Phase: corev1.ClaimBound}})
	}
	nodes, edges := buildResourceGraph(res, nil, ResourceGraphOptions{GroupPods: true})
	var groups []string
	for _, n := range groupsOf(nodes) {
		groups = append(groups, n.Kind+" "+n.Name)
		if n.Count != 12 {
			t.Errorf("%s stands for %d", n.Name, n.Count)
		}
	}
	slices.Sort(groups)
	want := []string{"PersistentVolumeClaim web-rs-*-scratch", "Pod web-rs"}
	if !slices.Equal(groups, want) {
		t.Errorf("groups %q, want %q (edges %v)", groups, want, edges)
	}
}
