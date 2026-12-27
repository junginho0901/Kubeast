package k8s

import (
	"strings"
	"testing"

	corev1 "k8s.io/api/core/v1"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/apis/meta/v1/unstructured"
)

func nsFinding(t *testing.T, in HygieneInput) HygieneFinding {
	t.Helper()
	in.Namespaces = []corev1.Namespace{{ObjectMeta: metav1.ObjectMeta{Name: "shop"}}}
	for _, f := range EvaluateHygiene(in, HygieneOptions{}).Findings {
		if f.Check == "ns.network-policy" {
			return f
		}
	}
	t.Fatal("no ns.network-policy finding")
	return HygieneFinding{}
}

// Pods that could not be read are not "0 pods".
func TestHygiene_UnreadPodsAreNotZeroPods(t *testing.T) {
	f := nsFinding(t, HygieneInput{Failed: map[string]bool{"pods": true}})
	if strings.Contains(f.Message, "0 pods") || f.MessageKey != "networkPolicyPodsUnread" {
		t.Errorf("%+v", f)
	}
}

// A cluster with Cilium's or Calico's policy kinds does not get "no NetworkPolicy": those are not read.
func TestHygiene_OtherPolicyKindsAreSaidNotRead(t *testing.T) {
	crd := unstructured.Unstructured{Object: map[string]interface{}{"metadata": map[string]interface{}{"name": "ciliumnetworkpolicies.cilium.io"}}}
	f := nsFinding(t, HygieneInput{CRDs: []unstructured.Unstructured{crd}})
	if !strings.Contains(f.Message, "CiliumNetworkPolicy") || !strings.Contains(f.Message, "not read") || f.MessageKey != "networkPolicyOther" {
		t.Errorf("%+v", f)
	}
}

// kube-proxy started with --proxy-mode=ipvs uses ipvs with no ConfigMap; with --config the flag is ignored.
func TestHygiene_KubeProxyIPVSByFlag(t *testing.T) {
	pod := func(args ...string) corev1.Pod {
		return corev1.Pod{ObjectMeta: metav1.ObjectMeta{Name: "kube-proxy-a", Namespace: "kube-system"},
			Spec: corev1.PodSpec{Containers: []corev1.Container{{Name: "kube-proxy", Command: []string{"/usr/local/bin/kube-proxy"}, Args: args}}}}
	}
	for name, c := range map[string]struct {
		args []string
		want int
	}{"flag": {[]string{"--proxy-mode=ipvs"}, 1}, "two words": {[]string{"--proxy-mode", "ipvs"}, 1},
		"config file wins": {[]string{"--config=/x", "--proxy-mode=ipvs"}, 0}, "iptables": {[]string{"--proxy-mode=iptables"}, 0}} {
		n := 0
		for _, f := range EvaluateHygiene(HygieneInput{ServerVersion: "v1.36.0", Pods: []corev1.Pod{pod(c.args...)}},
			HygieneOptions{ExcludeNamespaces: []string{"kube-system", "kube-public", "kube-node-lease"}}).Findings {
			if f.Check == "upgrade.kube-proxy.ipvs" {
				n++
			}
		}
		if n != c.want {
			t.Errorf("%s: %d findings, want %d", name, n, c.want)
		}
	}
}

func TestHygiene_CgroupV1OfEL8Rebuilds(t *testing.T) {
	for image, want := range map[string]bool{
		"Rocky Linux 8.9 (Green Obsidian)": true, "AlmaLinux 8.9 (Midnight Oncilla)": true, "Oracle Linux Server 8.9": true,
		"Rocky Linux 9.3 (Blue Onyx)": false, "Oracle Linux Server 9.3": false, "Red Hat Enterprise Linux 8.9 (Ootpa)": true,
	} {
		if cgroupV1OSImage.MatchString(image) != want {
			t.Errorf("%s: %v, want %v", image, !want, want)
		}
	}
}

// With CRDs unread, the check does not know what other policy kinds there are and says so.
func TestHygiene_UnreadCRDsAreSaid(t *testing.T) {
	f := nsFinding(t, HygieneInput{Failed: map[string]bool{"customresourcedefinitions": true}})
	if f.MessageKey != "networkPolicyCRDsUnread" || !strings.Contains(f.Message, "Kubernetes NetworkPolicy") {
		t.Errorf("%+v", f)
	}
}

// k3s runs kube-proxy in its own process and writes the arguments it started with on the Node.
func TestHygiene_KubeProxyIPVSByK3sNodeArgs(t *testing.T) {
	for name, c := range map[string]struct {
		args string
		want int
	}{
		"ipvs":                {`["server","--kube-proxy-arg","proxy-mode=ipvs"]`, 1},
		"with dashes":         {`["agent","--kube-proxy-arg","--proxy-mode=ipvs"]`, 1},
		"split at both":        {`["server","--kube-proxy-arg","--proxy-mode","ipvs"]`, 1},
		"the last one wins":   {`["server","--kube-proxy-arg","proxy-mode=ipvs","--kube-proxy-arg","proxy-mode=nftables"]`, 0},
		"kube-proxy disabled": {`["server","--disable-kube-proxy","--kube-proxy-arg","proxy-mode=ipvs"]`, 0},
		"another argument":    {`["server","--kubelet-arg","proxy-mode=ipvs"]`, 0},
		"not a list":          {`x`, 0},
	} {
		node := corev1.Node{ObjectMeta: metav1.ObjectMeta{Name: "n1", Annotations: map[string]string{"k3s.io/node-args": c.args}}}
		n := 0
		for _, f := range EvaluateHygiene(HygieneInput{ServerVersion: "v1.36.0", Nodes: []corev1.Node{node}}, HygieneOptions{}).Findings {
			if f.Check == "upgrade.kube-proxy.ipvs" && f.Kind == "Node" && f.Name == "n1" {
				n++
			}
		}
		if n != c.want {
			t.Errorf("%s: %d findings, want %d", name, n, c.want)
		}
	}
}
