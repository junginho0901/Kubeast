package handler

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/netflows"
)

// nodeLookup is retinaLookup that also says the node of each pod, as the reader's pod rows do.
type nodeLookup struct{ retinaLookup }

func (l *nodeLookup) PodNodes(_ context.Context, ns string) (map[string]string, error) {
	l.asked = append(l.asked, "nodes "+ns)
	switch ns {
	case "flows-demo":
		return map[string]string{"client-7bc956576c-2j5zw": "node-a", "web-787b7df48d-9h4c6": "node-b"}, nil
	case "kube-system":
		return map[string]string{"coredns-559f6c778d-jmv5l": "node-a", "coredns-559f6c778d-7nrtm": "node-b"}, nil
	}
	return nil, nil
}

func nodesOf(res netflows.Result) map[string]string {
	out := map[string]string{}
	for _, g := range res.Groups {
		for _, e := range []netflows.End{g.Source, g.Destination} {
			if e.Pod != "" || e.Node != "" {
				out[e.Namespace+"/"+e.Pod] = e.Node
			}
		}
	}
	return out
}

func readNodes(t *testing.T, f *netflowsFixture, query string, scope []string) netflows.Result {
	t.Helper()
	payload := flowReader
	if scope != nil {
		payload.Namespaces = map[string][]string{"self": scope}
	}
	w := httptest.NewRecorder()
	f.h.NetworkFlows(w, logSearchRequestAs("/api/v1/namespaces/flows-demo/networkflows?kind=Deployment&name=web&since=15m"+query, "self", "flows-demo", payload))
	if w.Code != http.StatusOK {
		t.Fatalf("status %d %s", w.Code, w.Body)
	}
	var res netflows.Result
	if err := json.Unmarshal(w.Body.Bytes(), &res); err != nil {
		t.Fatal(err)
	}
	return res
}

// nodes=1 puts the node on each pod end the reader may see; without it the answer carries no node and the pods' nodes are not asked for.
func TestNetworkFlowsNodesOnlyWhenAsked(t *testing.T) {
	f := newNetflowsFixtureFrom(t, 20, "getflows-retina.bin", retinaRecorded)
	l := &nodeLookup{}
	f.h.netflowsLook = l

	plain := readNodes(t, f, "", nil)
	for _, g := range plain.Groups {
		if g.Source.Node != "" || g.Destination.Node != "" {
			t.Fatalf("no nodes without the parameter: %+v", g)
		}
	}
	for _, a := range l.asked {
		if len(a) > 5 && a[:5] == "nodes" {
			t.Fatalf("the pods' nodes were asked for without the parameter: %v", l.asked)
		}
	}

	l.asked = nil
	withNodes := readNodes(t, f, "&nodes=1", nil)
	got := nodesOf(withNodes)
	if got["flows-demo/client-7bc956576c-2j5zw"] != "node-a" || got["flows-demo/web-787b7df48d-9h4c6"] != "node-b" {
		t.Fatalf("the app's pods have their nodes: %v", got)
	}
	// the groups are the same connections as without the parameter
	if len(withNodes.Groups) != len(plain.Groups) {
		t.Fatalf("groups %d, want %d", len(withNodes.Groups), len(plain.Groups))
	}
}

// A peer outside a namespace-limited reader's namespaces gets no node, and its namespace's pods are not even asked for.
func TestNetworkFlowsNodesLeaveOutOfScopePeersAlone(t *testing.T) {
	f := newNetflowsFixtureFrom(t, 20, "getflows-retina.bin", retinaRecorded)
	l := &nodeLookup{}
	f.h.netflowsLook = l
	res := readNodes(t, f, "&nodes=1", []string{"flows-demo"})
	for _, g := range res.Groups {
		for _, e := range []netflows.End{g.Source, g.Destination} {
			if e.Namespace == "kube-system" && e.Node != "" {
				t.Fatalf("a hidden peer carries a node: %+v", e)
			}
		}
	}
	for _, a := range l.asked {
		if a == "nodes kube-system" {
			t.Fatalf("the nodes of a namespace outside the grant were looked up: %v", l.asked)
		}
	}
	if got := nodesOf(res); got["flows-demo/web-787b7df48d-9h4c6"] != "node-b" {
		t.Fatalf("the reader's own pods keep theirs: %v", got)
	}
}
