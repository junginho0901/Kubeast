package main

import (
	"context"
	"net/http"
	"slices"
	"strings"
	"testing"
)

const kindList = "NAME SHORTNAMES APIVERSION NAMESPACED KIND\n" +
	"widgets example.com/v1 true Widget\n" +
	"gateways gw gateway.networking.k8s.io/v1 true Gateway\n" +
	"gateways gw networking.istio.io/v1 true Gateway\n"

func kindRig(t *testing.T) *[][]string {
	t.Helper()
	apiResourcesCache = map[string]apiResourcesEntry{}
	t.Cleanup(func() { apiResourcesCache = map[string]apiResourcesEntry{} })
	return fakeKubectl(t, func(args []string) (string, error) {
		if slices.Contains(args, "api-resources") {
			return kindList, nil
		}
		return "done\n", nil
	})
}

func wrote(calls [][]string) bool {
	return slices.ContainsFunc(calls, func(c []string) bool { return !slices.Contains(c, "api-resources") && verb(c)[0] != "get" })
}

// A word that is no kind of the cluster's may be a category over several: without a namespace nothing is written.
func TestAWordThatIsNoOneKindWritesNothingWithoutANamespace(t *testing.T) {
	calls := kindRig(t)
	_, err := buildToolRegistry()["k8s_delete_resource"].Handler(context.Background(),
		map[string]interface{}{"resource_type": "karpenter", "all": true}, http.Header{})
	if err == nil || !strings.Contains(err.Error(), "nothing was changed") || !strings.Contains(err.Error(), "category") || wrote(*calls) {
		t.Fatalf("%v, kubectl %v", err, *calls)
	}
}

// A kind name of two API groups: a write names neither, so it does not run; a read says it holds one of them.
func TestAKindOfTwoGroups(t *testing.T) {
	calls := kindRig(t)
	_, err := buildToolRegistry()["k8s_delete_resource"].Handler(context.Background(),
		map[string]interface{}{"resource_type": "gateways", "resource_name": "g", "namespace": "shop"}, http.Header{})
	if err == nil || !strings.Contains(err.Error(), "gateways.networking.istio.io") || wrote(*calls) {
		t.Fatalf("%v, kubectl %v", err, *calls)
	}
	for _, read := range []ToolHandler{handleGetResources, handleDescribeResource, handleGetResourceYAML} {
		out, err := read(ctxFor("c1"), map[string]interface{}{"resource_type": "gateway", "resource_name": "g", "namespace": "shop"}, bearer())
		if err != nil || !strings.Contains(out, "gateways.networking.istio.io") || !strings.Contains(out, "one of them") {
			t.Errorf("%q %v", out, err)
		}
	}
}
