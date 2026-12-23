package k8s

import (
	"encoding/json"
	"testing"

	appsv1 "k8s.io/api/apps/v1"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"

	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/callgraph"
)

// The App map reads one answer of the namespace's Resource Graph asked with group_pods=1 and group_by=node and with the calls on.
// It finds the app's pods by the owns lines from the app's box and a call's end by the box's id, so this holds both to the
// answer's real shape: the ids of the boxes are <Kind>/<namespace>/<name>, a call end placed on a workload carries that id,
// the owns lines run workload → ReplicaSet → pod box, and a folded box of healthy pods keeps its members and its node.
func TestAppMapReadsTheGroupedAnswerAndTheCallEndsByBoxID(t *testing.T) {
	res := webGraph(24)
	res.deployments = []appsv1.Deployment{{ObjectMeta: metav1.ObjectMeta{Namespace: "shop", Name: "web"}}}
	res.replicaSets[0].OwnerReferences = []metav1.OwnerReference{{Kind: "Deployment", Name: "web"}}
	nodes, edges := buildResourceGraph(res, []string{"shop"}, ResourceGraphOptions{GroupPods: true, GroupBy: "node"})
	raw, err := json.Marshal(buildResourceGraphResponse(nodes, edges))
	if err != nil {
		t.Fatal(err)
	}
	var answer struct {
		Nodes []struct {
			callgraph.Node
			NodeName string   `json:"nodeName"`
			Members  []string `json:"members"`
			Count    int      `json:"count"`
		} `json:"nodes"`
		Edges []callgraph.GraphEdge `json:"edges"`
	}
	if err := json.Unmarshal(raw, &answer); err != nil {
		t.Fatal(err)
	}

	byID := map[string]int{}
	for i, n := range answer.Nodes {
		byID[n.ID] = i
	}
	const app = "Deployment/shop/web"
	if _, ok := byID[app]; !ok {
		t.Fatalf("the workload's box has the id %s, got %v", app, byID)
	}

	// the pods of the app: owns lines workload → ReplicaSet → pod boxes, which are two groups of 12, one per node
	owned := map[string][]string{}
	for _, e := range answer.Edges {
		if e.Type == RGEdgeOwns {
			owned[e.Source] = append(owned[e.Source], e.Target)
		}
	}
	if len(owned[app]) != 1 {
		t.Fatalf("the Deployment owns its ReplicaSet: %v", owned[app])
	}
	members, nodeNames := 0, map[string]bool{}
	for _, podBox := range owned[owned[app][0]] {
		n := answer.Nodes[byID[podBox]]
		if n.Kind != "Pod" || !n.Group || len(n.Members) != n.Count || n.NodeName == "" {
			t.Fatalf("a folded box of pods has its members and its node: %+v", n)
		}
		members += len(n.Members)
		nodeNames[n.NodeName] = true
	}
	if members != 24 || len(nodeNames) != 2 {
		t.Fatalf("24 pods on 2 nodes through the owns lines, got %d on %v", members, nodeNames)
	}

	// a call end placed on the workload is that box's id, whatever the pods were folded into
	nodesOf := make([]callgraph.Node, 0, len(answer.Nodes))
	for _, n := range answer.Nodes {
		nodesOf = append(nodesOf, n.Node)
	}
	ix := callgraph.NewIndex("shop", nodesOf, answer.Edges)
	tr := &callgraph.Traces{Shape: callgraph.Shape{Workloads: map[string]string{}},
		Requests: []callgraph.Sample{{Labels: map[string]string{"client": "web", "server": "elsewhere"}, Value: 5}},
	}
	calls, _, _ := callgraph.Build(ix, tr, nil)
	if len(calls) != 1 || calls[0].From.ID != app {
		t.Fatalf("the call's end carries the box's id %s: %+v", app, calls)
	}
}
