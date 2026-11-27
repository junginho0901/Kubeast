package main

import (
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/junginho0901/kubeast/services/pkg/limits"
)

// A body past the service's cap, which main.go sets with limits.MaxBody, is a 413 naming the cap from a route that
// reads it — sign-in, and a person's password change — where those answered 400; a body within it that is not JSON
// is still a 400.
func TestABodyPastTheCapIsA413(t *testing.T) {
	api := newAuthAPI(t, pendingRequest{owner: "requester"})
	capped := limits.MaxBody(256)(api.router)
	post := func(token, path, body string) *httptest.ResponseRecorder {
		req := httptest.NewRequest(http.MethodPost, "/api/v1/auth"+path, strings.NewReader(body))
		req.Header.Set("Authorization", "Bearer "+token)
		req.Header.Set("Content-Type", "application/json")
		w := httptest.NewRecorder()
		capped.ServeHTTP(w, req)
		return w
	}
	big := `{"email":"` + strings.Repeat("a", 300) + `@example.com","password":"x"}`
	want := `{"detail":"The request body is larger than 256 bytes, the most this address takes"}` + "\n"
	for name, w := range map[string]*httptest.ResponseRecorder{
		"sign-in":           post("", "/login", big),
		"a password change": post(api.sessionToken(), "/change-password", big),
	} {
		if w.Code != http.StatusRequestEntityTooLarge || w.Body.String() != want {
			t.Errorf("%s past the cap: %d %s", name, w.Code, w.Body)
		}
	}
	if w := post("", "/login", `{"email":`); w.Code != http.StatusBadRequest {
		t.Errorf("sign-in within the cap, not JSON: %d %s", w.Code, w.Body)
	}
}
