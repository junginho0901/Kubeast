package k8s

import (
	"context"
	"testing"

	corev1 "k8s.io/api/core/v1"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
)

// The Attach button reads what each container opened from the pod's describe.
func TestAPodsDescribeSaysWhatEachContainerOpened(t *testing.T) {
	ownUser, podUser := int64(1000), int64(2000)
	api := &clusterDrawersAPI{objects: map[string]interface{}{
		"/api/v1/namespaces/shop/pods/web-0": corev1.Pod{
			TypeMeta:   metav1.TypeMeta{Kind: "Pod", APIVersion: "v1"},
			ObjectMeta: metav1.ObjectMeta{Name: "web-0", Namespace: "shop"},
			Spec: corev1.PodSpec{Containers: []corev1.Container{
				{Name: "app", Stdin: true, TTY: true, StdinOnce: true},
				{Name: "side"},
				{Name: "owned", SecurityContext: &corev1.SecurityContext{RunAsUser: &ownUser}},
			}, SecurityContext: &corev1.PodSecurityContext{RunAsUser: &podUser}},
		},
	}}
	out, err := newClusterDrawersService(t, api).DescribePod(context.Background(), "shop", "web-0")
	if err != nil {
		t.Fatal(err)
	}
	rows, _ := out["containers"].([]map[string]interface{})
	if len(rows) != 3 {
		t.Fatalf("containers %v", out["containers"])
	}
	for _, c := range []struct {
		i                     int
		stdin, tty, stdinOnce bool
	}{{0, true, true, true}, {1, false, false, false}} {
		r := rows[c.i]
		if r["stdin"] != c.stdin || r["tty"] != c.tty || r["stdin_once"] != c.stdinOnce {
			t.Errorf("%v: stdin %v tty %v stdin_once %v, want %v %v %v", r["name"], r["stdin"], r["tty"], r["stdin_once"], c.stdin, c.tty, c.stdinOnce)
		}
	}
}
