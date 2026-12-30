package k8s

import (
	"context"
	"testing"
	"time"
)

// WorkloadPages is a Service whose workload page for the returned caller ends the way kind says, for the HTTP answers.
func WorkloadPages(t *testing.T, kind string) (*Service, context.Context) {
	t.Helper()
	read := 5 * time.Second
	if kind == "slow" {
		read = 200 * time.Millisecond
	}
	passiveLimits(t, 100*time.Millisecond, read, 100)
	old := passiveWorkloadCap
	t.Cleanup(func() { passiveWorkloadCap = old })
	api := kindsAPI()
	switch kind {
	case "too-many":
		passiveWorkloadCap, api.deployments = 3, manyDeployments("a", 5)
	case "slow":
		api.hang = true
	}
	s, _ := workloadService(t, api, "default")
	if kind == "busy" {
		for range passiveListsPerCluster {
			give, err := passiveLists.take(context.Background(), "default")
			if err != nil {
				t.Fatal(err)
			}
			t.Cleanup(give)
		}
	}
	return s, passiveCaller("default", "a@example.com")
}
