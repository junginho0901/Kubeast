package main

import (
	"strings"
	"testing"
)

// A list asked with no namespace and no all_namespaces reads the default namespace only, and the answer says so.
func TestGetResources_AListWithNoNamespaceSaysOnlyDefaultWasRead(t *testing.T) {
	const note = "only the default one was read"
	for _, c := range []struct {
		name string
		args map[string]interface{}
		out  string
		said bool
	}{
		{"table", map[string]interface{}{"resource_type": "configmaps"}, "NAME               DATA   AGE\nkube-root-ca.crt   1      3d\n", true},
		{"json", map[string]interface{}{"resource_type": "configmaps", "output": "json"}, `{"apiVersion":"v1","kind":"List","items":[{}]}`, true},
		{"empty json", map[string]interface{}{"resource_type": "configmaps", "output": "json"}, `{"apiVersion":"v1","items":[],"kind":"List"}`, true},
		{"empty names", map[string]interface{}{"resource_type": "configmaps", "output": "name"}, "", true},
		{"all", map[string]interface{}{"resource_type": "configmaps", "all_namespaces": true}, "NAME   DATA\na      1\n", false},
		{"named namespace", map[string]interface{}{"resource_type": "configmaps", "namespace": "shop"}, "NAME   DATA\na      1\n", false},
		{"one object", map[string]interface{}{"resource_type": "configmaps", "resource_name": "a"}, "NAME   DATA\na      1\n", false},
		{"an expression", map[string]interface{}{"resource_type": "configmaps", "output": "jsonpath={.items[*].metadata.name}"}, "a b", true},
		{"columns", map[string]interface{}{"resource_type": "configmaps", "output": "custom-columns=N:.metadata.name"}, "N\na\n", true},
	} {
		fakeKubectl(t, func(a []string) (string, error) {
			if has(a, "api-resources") {
				return "", nil
			}
			return c.out, nil
		})
		out, err := handleGetResources(ctxFor("c1"), c.args, bearer())
		if err != nil || strings.Contains(out, note) != c.said || strings.Count(out, note) > 1 {
			t.Errorf("%s: %v %q", c.name, err, out)
		}
		if strings.HasSuffix(c.name, "json") {
			decode(t, out)
		}
	}
}

// The prompt names "pvcs" and "pvs"; kubectl knows "pvc" and "pv".
func TestGetResources_PluralShortNamesReachKubectlAsItKnowsThem(t *testing.T) {
	for given, want := range map[string]string{"pvcs": "pvc", "PVS": "pv", "pods": "pods"} {
		calls := fakeKubectl(t, func([]string) (string, error) { return "NAME\na\n", nil })
		if _, err := handleGetResources(ctxFor("c1"), map[string]interface{}{"resource_type": given, "namespace": "shop"}, bearer()); err != nil {
			t.Fatal(err)
		}
		if got := verb((*calls)[len(*calls)-1]); len(got) < 2 || got[1] != want {
			t.Errorf("%s: %v", given, got)
		}
	}
}

// What an expression printed stays as it is: the note comes after it, also when it looks like a JSON object.
func TestDefaultNamespaceNote_AnExpressionsOutputIsNotRewritten(t *testing.T) {
	printed := `{"name":"a"}`
	if got := withDefaultNamespaceNote(printed, true); !strings.HasPrefix(got, printed+"\n# ") {
		t.Fatalf("%q", got)
	}
}
