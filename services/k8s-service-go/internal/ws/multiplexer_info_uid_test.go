package ws

import (
	"testing"

	"k8s.io/apimachinery/pkg/apis/meta/v1/unstructured"
)

// An open drawer tells a NetworkPolicy or an Ingress made again from the one it read by the uid, and follows the events
// of that uid: the list's row, which is also the describe answer's and a watch frame's, carries it.
func TestTheRowsOfPoliciesAndIngressesCarryTheUID(t *testing.T) {
	for kind, info := range map[string]func(*unstructured.Unstructured) map[string]interface{}{
		"NetworkPolicy": networkPolicyToInfo, "Ingress": ingressToInfo,
	} {
		obj := &unstructured.Unstructured{Object: map[string]interface{}{"apiVersion": "networking.k8s.io/v1", "kind": kind,
			"metadata": map[string]interface{}{"name": "web", "namespace": "shop", "uid": "u-2"}}}
		if got := info(obj)["uid"]; got != "u-2" {
			t.Errorf("%s: uid %v", kind, got)
		}
	}
}
