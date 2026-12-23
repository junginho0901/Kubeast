package main

import (
	"testing"

	"github.com/junginho0901/kubeast/services/pkg/audit"
	"github.com/junginho0901/kubeast/services/pkg/cluster"
)

// A registration stored as the server is told to stop ends, with its audit row, inside the shutdown's wait.
func TestAShutdownWaitsForARegistrationAndItsAuditRow(t *testing.T) {
	if need := cluster.RegistrationLimit() + audit.WriteGrace; need > serverShutdownWait {
		t.Fatalf("a registration and its row may take %v, the server waits %v", need, serverShutdownWait)
	}
}
