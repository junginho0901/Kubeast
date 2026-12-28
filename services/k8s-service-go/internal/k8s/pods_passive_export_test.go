package k8s

import (
	"context"
	"testing"
	"time"
)

// PassivePods is a Service whose passive page of the returned caller ends the way kind says, for the HTTP answers.
func PassivePods(t *testing.T, kind string) (*Service, context.Context) {
	t.Helper()
	read := 5 * time.Second
	if kind == "slow" {
		read = 200 * time.Millisecond // short only here: the other kinds send pages that a loaded runner takes longer over
	}
	passiveLimits(t, 100*time.Millisecond, read, 3)
	api := &passiveAPI{pods: runningPods("a", 5)}
	switch kind {
	case "answered":
		api.pods = runningPods("a", 2)
	case "too-many":
	case "refused":
		api.refused = true
	case "too-many-no-count":
		passivePodCap = 3
		api.noRemainer, api.pods = true, runningPods("a", 600)
	case "slow", "busy":
		api.hang = func(string) bool { return true }
	default:
		t.Fatalf("no stand-in cluster %q", kind)
	}
	s, _ := passiveService(t, api, "default")
	if kind == "busy" {
		for range passivePodListsPerCluster {
			give, err := passivePodLists.take(context.Background(), "default")
			if err != nil {
				t.Fatal(err)
			}
			t.Cleanup(give)
		}
	}
	return s, passiveCaller("default", "a@example.com")
}
