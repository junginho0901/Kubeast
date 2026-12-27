package main

import (
	"context"
	"strings"
	"testing"

	"github.com/junginho0901/kubeast/services/pkg/auth"
)

// A grant of several namespaces: the cut lists are named in one note of the kind.
func TestFindResource_CutListsOfAGrantAreNamed(t *testing.T) {
	fakeKubectl(t, func(args []string) (string, error) {
		return "shop web-a <none>\nsh" + truncatedMarkerLead + " 9 bytes]", nil
	})
	ctx := auth.WithPayload(withClusterID(context.Background(), "c"), auth.TokenPayload{Namespaces: map[string][]string{"c": {"one", "two"}}})
	out, err := handleFindResource(ctx, map[string]interface{}{"query": "zzz", "kinds": []interface{}{"deployments"}}, nil)
	if err != nil {
		t.Fatal(err)
	}
	if strings.Count(out, "was cut at the output limit") != 1 || !strings.Contains(out, "one, two") {
		t.Fatalf("%s", out)
	}
}
