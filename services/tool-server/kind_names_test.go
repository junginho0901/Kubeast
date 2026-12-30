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

// kubectl takes a bare word for a category before it takes it for a kind, so the write names the kind's group.
func TestAWriteNamesTheOneKindByItsGroup(t *testing.T) {
	for _, namespace := range []string{"", "shop"} {
		calls := kindRig(t)
		if _, err := buildToolRegistry()["k8s_delete_resource"].Handler(context.Background(),
			map[string]interface{}{"resource_type": "widget", "all": true, "namespace": namespace}, http.Header{}); err != nil {
			t.Fatal(err)
		}
		if last := (*calls)[len(*calls)-1]; !slices.Contains(last, "widgets.v1.example.com") || slices.Contains(last, "widget") {
			t.Fatalf("kubectl %v", last)
		}
	}
}

// The model reads the start of a long answer: the note is there, and the answer after it is as it came.
func TestTheNoteOfTwoGroupsComesFirst(t *testing.T) {
	for in, want := range map[string]string{
		"NAME\ng": "# n\nNAME\ng", "No resources found\n": "No resources found\n# n", "{}": `{"k":"n"}`, `{"b":9007199254740993,"a":1.0}`: `{"k":"n","b":9007199254740993,"a":1.0}`,
		"<<<SERVICE_CONTEXT x\nName: g": "<<<SERVICE_CONTEXT x\n# n\nName: g",
	} {
		if got := noted(in, "k", "n"); got != want {
			t.Errorf("%q: %q", in, got)
		}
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
