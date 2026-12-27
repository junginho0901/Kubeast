package k8s

import (
	"context"
	"strings"
	"testing"
	"time"

	corev1 "k8s.io/api/core/v1"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"

	"github.com/junginho0901/kubeast/services/pkg/auth"
)

// A grant limited to namespaces gets the node changes of the nodes its pods are on; with no such node known, none,
// and the answer says they are left out. A grant of the whole cluster gets every node's.
func TestTimelineChanges_NodesOfALimitedGrantsPods(t *testing.T) {
	now, since, until := chgWindow()
	node := func(name string) corev1.Node {
		return corev1.Node{ObjectMeta: metav1.ObjectMeta{Name: name, CreationTimestamp: metav1.NewTime(now.Add(-time.Hour))}}
	}
	limited := auth.WithPayload(context.Background(), auth.TokenPayload{UserID: "u1", Namespaces: map[string][]string{"default": {"shop"}}})
	pod := corev1.Pod{ObjectMeta: metav1.ObjectMeta{Name: "web-1", Namespace: "shop"}, Spec: corev1.PodSpec{NodeName: "node-own"}}
	for _, namespace := range []string{"", "shop"} {
		api := &changesAPI{nodes: []corev1.Node{node("node-own"), node("node-far")}, pods: []corev1.Pod{pod}}
		res := chgRead(t, api.service(t), limited, namespace, since, until)
		got := chgOfKind(res, "Node")
		if len(got) != 1 || got[0].Name != "node-own" || res.Summary["nodes_scope"] == nil {
			t.Errorf("%q: nodes %+v, summary %v", namespace, got, res.Summary)
		}
		if said, _ := res.Summary["nodes_scope"].(string); !strings.Contains(said, "are on now") || !strings.Contains(said, "a pod has left") {
			t.Errorf("%q: nodes_scope %q", namespace, said)
		}
		if by := res.Summary["by_source"].(map[string]interface{}); by["nodes"] != 1 {
			t.Errorf("%q: by_source %v", namespace, by)
		}
	}

	none := &changesAPI{nodes: []corev1.Node{node("node-far")}}
	res := chgRead(t, none.service(t), limited, "shop", since, until)
	skipped, _ := res.Summary["skipped"].(map[string]string)
	by := res.Summary["by_source"].(map[string]interface{})
	if len(chgOfKind(res, "Node")) != 0 || skipped["nodes"] == "" || by["nodes"] != nil {
		t.Errorf("no pod: %+v, summary %v", chgOfKind(res, "Node"), res.Summary)
	}
	for _, ask := range none.paths() {
		if ask.path == "/api/v1/nodes" {
			t.Error("the nodes were listed with no node to look for")
		}
	}

	whole := &changesAPI{nodes: []corev1.Node{node("node-own"), node("node-far")}, pods: []corev1.Pod{pod}}
	res = chgRead(t, whole.service(t), context.Background(), "shop", since, until)
	if len(chgOfKind(res, "Node")) != 2 || res.Summary["nodes_scope"] != nil || res.Summary["skipped"] != nil {
		t.Errorf("whole cluster: %+v", res.Summary)
	}
}
