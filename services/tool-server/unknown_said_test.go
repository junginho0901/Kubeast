package main

import (
	"context"
	"encoding/json"
	"net/http"
	"strings"
	"testing"
)

// A namespace that could not be read is not one that does not exist.
func TestANamespaceThatCouldNotBeReadIsNotSaidMissing(t *testing.T) {
	for said, want := range map[string]interface{}{
		`Error from server (Forbidden): namespaces "shop" is forbidden: no`: nil,
		`Error from server (NotFound): namespaces "shop" not found`:         false,
	} {
		fakeKubectl(t, func(args []string) (string, error) {
			if v := verb(args); v[0] == "get" && v[1] == "namespace" {
				return kubectlErr(said)
			} else if has(v, "--no-headers") {
				return "", nil
			}
			return kubectlErr(`Error from server (NotFound): deployments.apps "web" not found`)
		})
		out, err := handleGetResources(context.Background(), map[string]interface{}{"resource_type": "deployments", "resource_name": "web", "namespace": "shop"}, nil)
		if err != nil {
			t.Fatal(err)
		}
		if got := decode(t, out)["namespace_exists"]; got != want {
			t.Errorf("%q: %v", said, out)
		}
	}
}

// The search stops at its limit: the kinds after that were not searched.
func TestFindResourceNamesOnlyTheKindsItSearched(t *testing.T) {
	fakeKubectl(t, func([]string) (string, error) { return "shop web-a <none>\nshop web-b <none>\n", nil })
	out, err := handleFindResource(context.Background(), map[string]interface{}{"query": "web", "limit": 1,
		"kinds": []interface{}{"deployments", "services", "configmaps"}}, nil)
	if err != nil {
		t.Fatal(err)
	}
	m := decode(t, out)
	searched, _ := json.Marshal(m["searched"].(map[string]interface{})["kinds"])
	left, _ := json.Marshal(m["not_searched"])
	if string(searched) != `["deployments"]` || string(left) != `["services","configmaps"]` {
		t.Fatalf("%s", out)
	}
}

// Usage cut at the output limit is said to be a part.
func TestCutPodUsageSaysSo(t *testing.T) {
	fakeKubectl(t, func([]string) (string, error) {
		return "shop web-1 1m 2Mi\nshop web-2 1m" + truncatedMarkerLead + " 9 bytes]", nil
	})
	out, err := runKubectlToolPodMetrics(t)
	if err != nil {
		t.Fatal(err)
	}
	m := decode(t, out)
	if m["truncated"] != true || len(m["pods"].([]interface{})) != 1 || !strings.Contains(out, "do not") {
		t.Fatalf("%s", out)
	}
}

func runKubectlToolPodMetrics(t *testing.T) (string, error) {
	return buildToolRegistry()["get_pod_metrics"].Handler(context.Background(), map[string]interface{}{}, http.Header{})
}

// Sums and counts of a grant limited to namespaces say they are its namespaces' alone.
func TestAQueryOfALimitedGrantSaysSo(t *testing.T) {
	fakeK8sService(t, func(*http.Request) (int, string) {
		return 200, `{"available":true,"results":[{"metric":{},"value":[1700000000,"3"]}]}`
	})
	out, err := handlePrometheusQuery(ctxFor("c1", "shop", "web"), map[string]interface{}{"promql": "count(kube_pod_info)"}, bearer())
	if err != nil || !strings.Contains(out, "shop, web") {
		t.Fatalf("%s %v", out, err)
	}
}
