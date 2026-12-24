package handler

import (
	"errors"
	"net/http/httptest"
	"testing"

	"github.com/junginho0901/kubeast/services/pkg/audit"
	"github.com/junginho0901/kubeast/services/pkg/auth"
)

// A cluster audit row names its result itself, so a store that keeps the record as given (no default on write)
// still holds "success" for a change that went through and "failure" with the error for one that did not.
func TestWriteClusterAudit_NamesTheResult(t *testing.T) {
	payload := auth.TokenPayload{UserID: "a1", Email: "admin@example.com"}
	store := &memAuditStore{}
	r := httptest.NewRequest("PATCH", "/api/v1/clusters/c1", nil)

	writeClusterAudit(store, r, "admin.cluster.update", payload, "c1", nil, nil, nil)
	writeClusterAudit(store, r, "admin.cluster.update", payload, "c1", nil, nil, errors.New("boom"))

	if len(store.written) != 2 {
		t.Fatalf("rows %+v", store.written)
	}
	if got := store.written[0]; got.Result != audit.ResultSuccess || got.Error != "" {
		t.Errorf("success row: result %q error %q", got.Result, got.Error)
	}
	if got := store.written[1]; got.Result != audit.ResultFailure || got.Error != "boom" {
		t.Errorf("failure row: result %q error %q", got.Result, got.Error)
	}
}
