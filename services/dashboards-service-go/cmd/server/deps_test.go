package main

import (
	"os/exec"
	"strings"
	"testing"
)

// The dashboard files are mounted into the pod: the service reads them without a Kubernetes client, and needs no right
// in the cluster.
func TestTheServiceHoldsNoKubernetesClient(t *testing.T) {
	out, err := exec.Command("go", "list", "-deps", ".").Output()
	if err != nil {
		t.Fatalf("go list: %v", err)
	}
	for _, dep := range strings.Fields(string(out)) {
		if strings.HasPrefix(dep, "k8s.io/") || strings.HasPrefix(dep, "sigs.k8s.io/") {
			t.Errorf("the server depends on %s", dep)
		}
	}
}
