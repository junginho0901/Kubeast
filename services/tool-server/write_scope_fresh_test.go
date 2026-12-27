package main

import (
	"context"
	"net/http"
	"slices"
	"strings"
	"testing"
	"time"
)

// A kind made again with another scope: the list of kinds read before does not decide a write.
func TestAWriteReadsTheScopeOfAKindAnew(t *testing.T) {
	apiResourcesCache = map[string]apiResourcesEntry{"": {at: time.Now(), resources: []map[string]interface{}{
		{"apiVersion": "example.com/v1", "kind": "Widget", "namespaced": false},
	}}}
	t.Cleanup(func() { apiResourcesCache = map[string]apiResourcesEntry{} })
	calls := fakeKubectl(t, func(args []string) (string, error) {
		if slices.Contains(args, "api-resources") {
			return "NAME SHORTNAMES APIVERSION NAMESPACED KIND\nwidgets example.com/v1 true Widget\n", nil
		}
		return "created", nil
	})
	const manifest = "apiVersion: v1\nkind: ConfigMap\nmetadata: {name: c, namespace: shop}\n---\napiVersion: example.com/v1\nkind: Widget\nmetadata: {name: w}\n"
	_, err := buildToolRegistry()["k8s_apply_manifest"].Handler(context.Background(), map[string]interface{}{"yaml_content": manifest}, http.Header{})
	if err == nil || !strings.Contains(err.Error(), "no namespace was given") || len(*calls) != 1 {
		t.Fatalf("%v, kubectl %v", err, *calls)
	}
}
