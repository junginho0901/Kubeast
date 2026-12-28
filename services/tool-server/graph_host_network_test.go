package main

import (
	"net/http"
	"strings"
	"testing"
)

// resource_graph keeps what the objects it is told of are mounted by ahead in a cut answer, and says beside a policy line
// to a pod on the host network that the policy may not apply.
func TestResourceGraphNamedObjectsAndHostNetwork(t *testing.T) {
	edges := `{"type":"mounts","source":"Pod/shop/other","target":"ConfigMap/shop/x"},` +
		`{"type":"mounts","source":"Pod/shop/p","target":"ConfigMap/shop/settings"},` +
		`{"type":"network_policy","source":"NetworkPolicy/shop/deny","target":"Pod/shop/p"},` +
		`{"type":"owns","source":"ReplicaSet/shop/r","target":"Pod/shop/p"},` +
		`{"type":"owns","source":"ReplicaSet/shop/o","target":"Pod/shop/other"}`
	get := func(pod string, args map[string]interface{}) string {
		body := `{"nodes":[{"id":"Pod/shop/p","kind":"Pod","name":"p"` + pod + `}],"edges":[` + edges + `]}`
		fakeK8sService(t, func(*http.Request) (int, string) { return 200, body })
		out, err := handleResourceGraph(ctxFor("c1"), args, bearer())
		if err != nil {
			t.Fatal(err)
		}
		return out
	}
	at := func(out, part string) int { return strings.Index(out, part) }
	plain := get("", map[string]interface{}{"namespace": "shop"})
	named := get("", map[string]interface{}{"namespace": "shop", "around": []interface{}{"ConfigMap/settings"}})
	first, other := "ConfigMap/shop/settings", "ConfigMap/shop/x"
	if at(plain, other) > at(plain, first) || at(named, first) > at(named, other) {
		t.Errorf("order without around %s, with %s", plain, named)
	}
	if strings.Contains(plain, "host_network_note") {
		t.Errorf("a note with no host network pod: %s", plain)
	}
	host := get(`,"hostNetwork":true`, map[string]interface{}{"namespace": "shop"})
	if !strings.Contains(host, `"host_network_note":"`+graphHostNetworkNote+`"`) || at(host, "host_network_note") > at(host, `"nodes":`) {
		t.Errorf("no note, or after the objects: %s", host)
	}
}
