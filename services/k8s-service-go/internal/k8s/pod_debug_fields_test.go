package k8s

import (
	"context"
	"testing"

	corev1 "k8s.io/api/core/v1"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
)

// The Pod drawer's Debug containers table reads the pod's ephemeral containers from its describe.
func TestAPodsDescribeListsItsDebugContainers(t *testing.T) {
	api := &clusterDrawersAPI{objects: map[string]interface{}{
		"/api/v1/namespaces/shop/pods/web-0": corev1.Pod{
			TypeMeta:   metav1.TypeMeta{Kind: "Pod", APIVersion: "v1"},
			ObjectMeta: metav1.ObjectMeta{Name: "web-0", Namespace: "shop"},
			Spec: corev1.PodSpec{
				Containers: []corev1.Container{{Name: "app"}},
				EphemeralContainers: []corev1.EphemeralContainer{
					{EphemeralContainerCommon: corev1.EphemeralContainerCommon{Name: "kubeast-debug-abcde", Image: "busybox:1.38.0"}, TargetContainerName: "app"},
					{EphemeralContainerCommon: corev1.EphemeralContainerCommon{Name: "kubeast-debug-fghij", Image: "busybox:1.38.0"}, TargetContainerName: "app"},
				},
			},
			Status: corev1.PodStatus{EphemeralContainerStatuses: []corev1.ContainerStatus{
				{Name: "kubeast-debug-abcde", State: corev1.ContainerState{Running: &corev1.ContainerStateRunning{}}},
				{Name: "kubeast-debug-fghij", State: corev1.ContainerState{Waiting: &corev1.ContainerStateWaiting{Reason: "ImagePullBackOff"}}},
			}},
		},
		"/api/v1/namespaces/shop/pods/plain": corev1.Pod{
			TypeMeta:   metav1.TypeMeta{Kind: "Pod", APIVersion: "v1"},
			ObjectMeta: metav1.ObjectMeta{Name: "plain", Namespace: "shop"},
		},
	}}
	s := newClusterDrawersService(t, api)
	out, err := s.DescribePod(context.Background(), "shop", "web-0")
	if err != nil {
		t.Fatal(err)
	}
	rows, _ := out["ephemeral_containers"].([]map[string]interface{})
	if len(rows) != 2 || rows[0]["name"] != "kubeast-debug-abcde" || rows[0]["target"] != "app" || rows[0]["state"] != "running" ||
		rows[1]["state"] != "waiting: ImagePullBackOff" || rows[1]["image"] != "busybox:1.38.0" {
		t.Fatalf("rows %v", rows)
	}
	out, err = s.DescribePod(context.Background(), "shop", "plain")
	if err != nil {
		t.Fatal(err)
	}
	if rows, ok := out["ephemeral_containers"].([]map[string]interface{}); !ok || len(rows) != 0 {
		t.Fatalf("a pod with none: %v", out["ephemeral_containers"])
	}
}
