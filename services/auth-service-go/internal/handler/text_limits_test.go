package handler

import (
	"bytes"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strconv"
	"strings"
	"testing"

	"github.com/junginho0901/kubeast/services/pkg/auth"
)

// An access request's reason and the decision and sign-off notes are refused past so many characters, as their 400
// says: 500 Korean letters (1 500 bytes) pass where the byte count refused anything past 166 of them.
func TestReasonsAndNotesAreCountedInCharacters(t *testing.T) {
	for _, letter := range []string{"r", "가"} {
		for _, max := range []int{accessRequestReasonMax, reviewNoteMax} {
			if msg := textTooLong("note", strings.Repeat(letter, max), max); msg != "" {
				t.Errorf("%d of %q: %q, want none", max, letter, msg)
			}
			want := "note must be at most " + strconv.Itoa(max) + " characters"
			if msg := textTooLong("note", strings.Repeat(letter, max+1), max); msg != want {
				t.Errorf("%d of %q: %q, want %q", max+1, letter, msg, want)
			}
		}
	}
}

func TestAnAccessRequestReasonOfFiveHundredKoreanLettersIsTaken(t *testing.T) {
	in := accessRequestInput{ClusterID: "alpha", Role: "Write", DurationMinutes: 60, Reason: strings.Repeat("가", accessRequestReasonMax)}
	if err := validateAccessRequestInput(in, testAccessCfg); err != nil {
		t.Fatalf("500 Korean letters: %v", err)
	}
	in.Reason += "가"
	if err := validateAccessRequestInput(in, testAccessCfg); err == nil || err.Error() != "reason must be at most 500 characters" {
		t.Fatalf("501 Korean letters: %v", err)
	}
}

// The sign-off refuses a note past 2 000 characters before it reads anything. 2 000 Korean letters go on to the report,
// which reads a database this handler has not: whatever answers then, it is not the note's refusal.
func TestAnAccessReviewNoteIsCountedInCharacters(t *testing.T) {
	h := reviewHandler(true)
	signoff := func(note string) *httptest.ResponseRecorder {
		body, _ := json.Marshal(signoffRequest{Note: note})
		r := httptest.NewRequest(http.MethodPost, "/auth/admin/access-review/signoff", bytes.NewReader(body))
		r = r.WithContext(auth.WithPayload(r.Context(), auth.TokenPayload{UserID: "u1", Email: "admin@example.com", Perms: auth.PermissionMatrix{"*": {"admin.review.signoff"}}}))
		w := httptest.NewRecorder()
		func() {
			defer func() { _ = recover() }()
			h.AdminAccessReviewSignoff(w, r)
		}()
		return w
	}
	over := signoff(strings.Repeat("가", reviewNoteMax+1))
	if over.Code != http.StatusBadRequest || !strings.Contains(over.Body.String(), "note must be at most 2000 characters") {
		t.Fatalf("2 001 Korean letters: %d %s", over.Code, over.Body)
	}
	if within := signoff(strings.Repeat("가", reviewNoteMax)); strings.Contains(within.Body.String(), "note must be at most") {
		t.Fatalf("2 000 Korean letters refused for the length: %d %s", within.Code, within.Body)
	}
}
