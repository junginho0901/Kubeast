package k8s

import (
	"context"
	"testing"

	corev1 "k8s.io/api/core/v1"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
)

// A claim whose pods could not be listed is described without `used_by_pods`; it says why in `used_by_pods_error`, so a
// drawer does not wait for a list that will not come (the answer is a 200 with the claim's other fields).
func TestDescribePVCSaysWhyItsPodsWereNotListed(t *testing.T) {
	pvc := corev1.PersistentVolumeClaim{
		TypeMeta:   metav1.TypeMeta{Kind: "PersistentVolumeClaim", APIVersion: "v1"},
		ObjectMeta: metav1.ObjectMeta{Name: "data", Namespace: "ns", UID: "u1"},
	}
	s := newClusterDrawersService(t, &clusterDrawersAPI{objects: map[string]interface{}{"/api/v1/namespaces/ns/persistentvolumeclaims/data": pvc}})
	out, err := s.DescribePVC(context.Background(), "ns", "data")
	if err != nil {
		t.Fatalf("DescribePVC: %v", err)
	}
	if _, ok := out["used_by_pods"]; ok {
		t.Errorf("used_by_pods was sent for pods that were not listed: %v", out["used_by_pods"])
	}
	if msg, _ := out["used_by_pods_error"].(string); msg == "" {
		t.Errorf("no reason for the missing pods: %v", out)
	}
}
