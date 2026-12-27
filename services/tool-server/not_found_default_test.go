package main

import (
	"errors"
	"strings"
	"testing"
)

// A read given no namespace looked in default alone, and says so when it finds nothing there and the list of every
// namespace's names was not read whole.
func TestNotFoundWithoutANamespaceSaysDefault(t *testing.T) {
	fakeKubectl(t, func(args []string) (string, error) {
		if v := verb(args); (v[0] == "describe" || v[0] == "get") && len(v) > 2 && v[2] == "web" {
			return `Error from server (NotFound): deployments.apps "web" not found`, errors.New("exit status 1")
		}
		if has(args, "--all-namespaces") {
			return "Error from server (Forbidden): no list", errors.New("exit status 1")
		}
		return "", nil
	})
	for _, read := range []ToolHandler{handleDescribeResource, handleGetResourceYAML} {
		out, err := read(ctxFor("c1"), map[string]interface{}{"resource_type": "deployment", "resource_name": "web"}, bearer())
		if err != nil || !strings.Contains(out, "only default was looked in") {
			t.Errorf("%q %v", out, err)
		}
	}
}
