package handler

import "testing"

// resource.pod.debug adds a container to a pod that Kubernetes cannot remove, so a role can be given it by name, and the
// catalog lists it where the Pod keys are.
func TestCatalogListsPodDebugWithThePodKeys(t *testing.T) {
	for _, c := range consolePermissions() {
		for _, p := range c.keys {
			if p.Key == "resource.pod.debug" {
				if c.name != "Pod" {
					t.Fatalf("resource.pod.debug is under %q", c.name)
				}
				return
			}
		}
	}
	t.Fatal("the catalog has no resource.pod.debug")
}
