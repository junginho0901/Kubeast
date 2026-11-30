package handler

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

// A sign-off note is refused past 2 000 characters, as the 400 says: 2 000 Korean letters (6 000 bytes) are signed
// off with the report, where the byte count refused anything past 666 of them.
func TestAHygieneSignoffNoteIsCountedInCharacters(t *testing.T) {
	h, _, reviews := hygieneHandler(true)
	sign := func(note string) *httptest.ResponseRecorder {
		body, _ := json.Marshal(hygieneSignoffRequest{Note: note})
		w := httptest.NewRecorder()
		h.SignoffHygiene(w, hygieneRequest(http.MethodPost, "/api/v1/hygiene/signoff", body, "admin.hygiene.signoff"))
		return w
	}
	if w := sign(strings.Repeat("가", hygieneNoteMax+1)); w.Code != http.StatusBadRequest || !strings.Contains(w.Body.String(), "note must be at most 2000 characters") || len(reviews.reviews) != 0 {
		t.Fatalf("2 001 Korean letters: %d %s, %d stored", w.Code, w.Body, len(reviews.reviews))
	}
	note := strings.Repeat("가", hygieneNoteMax)
	if w := sign(note); w.Code != http.StatusCreated || len(reviews.reviews) != 1 || reviews.reviews[0].Note != note {
		t.Fatalf("2 000 Korean letters: %d %s, %d stored", w.Code, w.Body, len(reviews.reviews))
	}
}
