package handler

import (
	"net/http"
	"strings"
	"testing"
)

// The investigator token's own 4 KiB cap is a 413 naming it, where a body past it answered 400.
func TestInvestigatorTokenBodyPastItsCapIsA413(t *testing.T) {
	h, _ := investigatorHandler(t, true)
	rec := postInvestigatorToken(h, `{"cluster_id":"self","namespace":"`+strings.Repeat("a", 4096)+`"}`)
	if rec.Code != http.StatusRequestEntityTooLarge || !strings.Contains(rec.Body.String(), "larger than 4 KiB") {
		t.Fatalf("past 4 KiB: %d %s", rec.Code, rec.Body)
	}
	if rec := postInvestigatorToken(h, `{"cluster_id":`); rec.Code != http.StatusBadRequest {
		t.Fatalf("within the cap, not JSON: %d %s", rec.Code, rec.Body)
	}
}
