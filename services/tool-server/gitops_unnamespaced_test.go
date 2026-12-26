package main

import (
	"context"
	"net/http"
	"slices"
	"testing"

	"github.com/junginho0901/kubeast/services/pkg/gitops"
)

// A custom object that names no namespace is written under noNamespace, so the guard reads it there, not in default.
func TestTheGuardDoesNotReadDefaultForAnObjectOfNoNamespace(t *testing.T) {
	setGitopsMode(t, gitops.ModeBlock)
	calls := kubectlScript(t, func(args []string) (string, error) {
		if slices.Contains(args, noNamespace) {
			return kubectlErr(`Error from server (NotFound): widgets.example.com "w" not found`)
		}
		return argoTracked("example.com", "Widget", "default", "w"), nil // default's object, which this write cannot reach
	})
	manifest := "apiVersion: example.com/v1\nkind: Widget\nmetadata: {name: w}\n"
	out, err := buildToolRegistry()["k8s_apply_manifest"].Handler(context.Background(), map[string]interface{}{"yaml_content": manifest}, http.Header{})
	if err != nil || out != "done" || len(writesIn(*calls)) != 1 {
		t.Fatalf("%q, %v, kubectl %v", out, err, *calls)
	}
}
