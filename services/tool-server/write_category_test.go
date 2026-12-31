package main

import (
	"net/http"
	"slices"
	"strings"
	"testing"
)

// A write names types, never a category: what a category holds is the cluster's to say, and the approval shows none of
// it. /tools/call is the way of the chat's approved writes and of MCP, which has no approval card.
func TestAWriteOfACategoryRunsNothing(t *testing.T) {
	const (
		category = "category"
		asks     = "asks"    // no namespace: the call is asked for one
		noKind   = "no kind" // the cluster lists no type of that word
		runs     = ""
	)
	for _, c := range []struct{ resourceType, inNamespace, without, ran string }{
		{"all", category, category, ""},
		{"ALL", category, category, ""},
		{"api-extensions", category, category, ""},
		{"Api-Extensions", category, category, ""},
		{"gateway-api", category, category, ""},
		{"pods,all", category, category, ""},
		{"services,gateway-api,pods", category, category, ""},
		{"api-extensions,customresourcedefinitions", category, category, ""},
		{"pods", runs, asks, "pods.v1."},
		{"pods,services", runs, asks, "pods.v1.,services.v1."},
		{"karpenter", noKind, noKind, ""},
	} {
		for _, byName := range []bool{false, true} {
			for _, namespace := range []string{"shop", ""} {
				name := c.resourceType + map[bool]string{false: " every", true: " by name"}[byName] + " in " + namespace
				t.Run(name, func(t *testing.T) {
					calls := maskedWriteRig(t)
					apiResourcesCache = map[string]apiResourcesEntry{}
					args := map[string]interface{}{"resource_type": c.resourceType, "namespace": namespace}
					if byName {
						args["resource_name"] = "x"
					} else {
						args["all"] = true
					}
					rec := callMaskedWrite(t, "k8s_delete_resource", args)
					deleted := slices.IndexFunc(*calls, func(k maskedWriteCall) bool { return slices.Contains(k.args, "delete") })
					want := c.inNamespace
					if namespace == "" {
						want = c.without
					}
					if want == runs {
						if rec.Code != http.StatusOK || deleted < 0 || !slices.Contains((*calls)[deleted].args, c.ran) {
							t.Fatalf("status %d, kubectl %+v: %s", rec.Code, *calls, rec.Body)
						}
						return
					}
					said := map[string]string{category: "is a kubectl category", asks: "no namespace was given", noKind: "lists no kind"}[want]
					if rec.Code == http.StatusOK || deleted >= 0 || !strings.Contains(rec.Body.String(), said) {
						t.Fatalf("status %d, kubectl %+v: %s", rec.Code, *calls, rec.Body)
					}
					if want == category && (len(*calls) != 0 || !strings.Contains(rec.Body.String(), "such as ")) {
						t.Errorf("kubectl %+v: %s", *calls, rec.Body)
					}
				})
			}
		}
	}
}

func TestEveryWriteByTypeRefusesACategory(t *testing.T) {
	type m = map[string]interface{}
	for tool, more := range map[string]m{
		"k8s_patch_resource":    {"patch": m{"a": "b"}},
		"k8s_scale":             {"replicas": 0},
		"k8s_label_resource":    {"labels": m{"a": "b"}},
		"k8s_remove_label":      {"keys": []string{"a"}},
		"k8s_annotate_resource": {"annotations": m{"a": "b"}},
		"k8s_remove_annotation": {"keys": []string{"a"}},
		"k8s_rollout":           {"action": "restart"},
	} {
		for _, namespace := range []string{"shop", ""} {
			calls := maskedWriteRig(t, "resource.workload.rollback")
			args := m{"resource_type": "all", "resource_name": "x", "namespace": namespace}
			for k, v := range more {
				args[k] = v
			}
			rec := callMaskedWrite(t, tool, args)
			if rec.Code != http.StatusBadRequest || len(*calls) != 0 || !strings.Contains(rec.Body.String(), "is a kubectl category") {
				t.Errorf("%s in %q: status %d, kubectl %+v: %s", tool, namespace, rec.Code, *calls, rec.Body)
			}
		}
	}
}

// The categories a write refuses are the ones the permission table takes for several kinds.
func TestTheRefusedCategoriesAreThePermissionTables(t *testing.T) {
	if len(categoryTypes) != len(kubectlCategories) {
		t.Fatalf("%v, %v", categoryTypes, kubectlCategories)
	}
	for word := range kubectlCategories {
		if categoryTypes[word] == "" {
			t.Errorf("%s has no types to name", word)
		}
	}
}
