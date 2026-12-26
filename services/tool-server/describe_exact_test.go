package main

import (
	"strings"
	"testing"
)

// kubectl describe of a name no object has describes the objects whose name starts with it: those are candidates, not
// the answer.
func TestDescribeOfANameNoObjectHas(t *testing.T) {
	prefixed := "Name:                   checkout-mock\nNamespace:              shop\nLabels:                 app=mock\nContainers:\n  Name:  inner\n\n\nName:         checkout-worker\nNamespace:    shop\n"
	fakeKubectl(t, func([]string) (string, error) { return prefixed, nil })
	out, err := handleDescribeResource(ctxFor("c1"), map[string]interface{}{"resource_type": "deployment", "resource_name": "checkout", "namespace": "shop"}, bearer())
	if err != nil {
		t.Fatal(err)
	}
	for _, want := range []string{`"not_found"`, `"name": "checkout"`, "checkout-mock", "checkout-worker"} {
		if !strings.Contains(strings.ReplaceAll(out, `":"`, `": "`), want) {
			t.Errorf("no %s in %s", want, out)
		}
	}
	for _, not := range []string{"app=mock", "inner"} {
		if strings.Contains(out, not) {
			t.Errorf("the other object's description (%s) is in %s", not, out)
		}
	}

	// given no namespace, the candidates say that default alone was looked in
	out, err = handleDescribeResource(ctxFor("c1"), map[string]interface{}{"resource_type": "deployment", "resource_name": "checkout"}, bearer())
	if err != nil || !strings.Contains(out, defaultOnlyNote[:40]) {
		t.Errorf("no note: %s %v", out, err)
	}

	// the object asked for is described as it is
	for _, namespace := range []string{"shop", ""} {
		exact := "Name:  checkout\nNamespace:  shop\nContainers:\n  Name:  checkout-mock\n"
		fakeKubectl(t, func([]string) (string, error) { return exact, nil })
		out, err = handleDescribeResource(ctxFor("c1"), map[string]interface{}{"resource_type": "deployment", "resource_name": "checkout", "namespace": namespace}, bearer())
		if err != nil || !strings.HasPrefix(out, "Name:  checkout\n") {
			t.Errorf("%q %v", out, err)
		}
	}
}
