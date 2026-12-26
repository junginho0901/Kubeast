package main

import (
	"context"
	"strings"
	"testing"

	"github.com/junginho0901/kubeast/services/pkg/auth"
)

// A name looked for in every namespace and found in none is not "only default was looked in"; a list that failed or was
// cut is not "nothing similar".
func TestNotFoundSaysWhatWasSearched(t *testing.T) {
	answer := func(t *testing.T, ctx context.Context, list func(args []string) (string, error)) map[string]interface{} {
		t.Helper()
		fakeKubectl(t, func(args []string) (string, error) {
			if v := verb(args); v[0] == "get" && has(v, "--no-headers") {
				return list(v)
			}
			return kubectlErr(`Error from server (NotFound): deployments.apps "web" not found`)
		})
		out, err := handleGetResources(ctx, map[string]interface{}{"resource_type": "deployments", "resource_name": "web"}, nil)
		if err != nil {
			t.Fatal(err)
		}
		return decode(t, out)
	}
	note := func(m map[string]interface{}) string { s, _ := m["note"].(string); return s }

	m := answer(t, context.Background(), func([]string) (string, error) { return "shop   api\n", nil })
	if strings.Contains(note(m), "only default") || !strings.Contains(note(m), "no object of this name") || m["searched"] != "all namespaces" {
		t.Errorf("in none: %v", m)
	}
	m = answer(t, context.Background(), func([]string) (string, error) { return "shop   web\n", nil })
	if !strings.Contains(note(m), "is in another namespace") {
		t.Errorf("elsewhere: %v", m)
	}
	m = answer(t, context.Background(), func([]string) (string, error) { return kubectlErr("Error from server (Forbidden): no list") })
	if m["searched"] != nil || !strings.Contains(m["similar_unread"].(string), "no list") || note(m) != defaultOnlyNote {
		t.Errorf("failed: %v", m)
	}
	m = answer(t, context.Background(), func([]string) (string, error) {
		return "shop   api\nshop   we" + truncatedMarkerLead + " 9 bytes]", nil
	})
	if m["searched_truncated"] != true || note(m) != defaultOnlyNote {
		t.Errorf("cut: %v", m)
	}
	scoped := auth.WithPayload(withClusterID(context.Background(), "c"), auth.TokenPayload{Namespaces: map[string][]string{"c": {"shop", "web"}}})
	m = answer(t, scoped, func(v []string) (string, error) {
		if has(v, "web") {
			return kubectlErr("Error from server (Forbidden): no list")
		}
		return "shop   api\n", nil
	})
	if s, _ := marshalJSON(m["searched"]); strings.Contains(s, "web") || !strings.Contains(m["similar_unread"].(string), "web") {
		t.Errorf("one of a grant: %v", m)
	}
}
