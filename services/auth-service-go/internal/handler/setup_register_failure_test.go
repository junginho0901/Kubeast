package handler

import (
	"errors"
	"strings"
	"testing"
)

// The first-run wizard's in-cluster registration failure names its reason (as the other cluster screens do), not the address it failed at.
func TestInClusterRegisterFailureSaysWhyWithoutAnAddress(t *testing.T) {
	got := inClusterRegisterFailure(errors.New("probe: dial tcp 10.1.2.3:443: connect: connection refused"))
	if got != "Failed to register cluster: probe: server unreachable (connection refused)" {
		t.Errorf("%q", got)
	}
	if strings.Contains(got, "10.1.2.3") {
		t.Errorf("address left in %q", got)
	}
}
