package k8s

import (
	"strings"
	"testing"

	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/connectioncheck"
)

// The connection check's exporter query is scoped to a cluster of a shared store: every one of its selectors, the one
// without a metric name and the one with an offset included.
func TestTheExporterQueryOfTheCheckIsScoped(t *testing.T) {
	got, err := injectMatcher(connectioncheck.AWSExporterQuery("namespace"), "cluster", "alpha")
	if err != nil {
		t.Fatal(err)
	}
	if n := strings.Count(got, `cluster="alpha"`); n != 11 {
		t.Errorf("%d of 11 selectors scoped: %s", n, got)
	}
}
