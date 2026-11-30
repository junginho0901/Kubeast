package handler

import (
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/junginho0901/kubeast/services/pkg/auth"
	"github.com/junginho0901/kubeast/services/pkg/limits"
	"github.com/junginho0901/kubeast/services/session-service-go/internal/model"
)

// Messages past the service's cap, which main.go sets with limits.MaxBody, are a 413 naming the cap, where they
// answered 400, and none is saved; a body within it that is not JSON is still a 400.
func TestMessagesPastTheCapAreA413(t *testing.T) {
	f := &fakeSessions{sessions: map[string]*model.Session{"s1": {ID: "s1", UserID: "u1"}}}
	h := &SessionHandler{repo: f, auditStore: &memAudit{}}
	save := func(body string) *httptest.ResponseRecorder {
		w := httptest.NewRecorder()
		limits.MaxBody(256)(http.HandlerFunc(h.SaveMessages)).ServeHTTP(w, sessionRequest(http.MethodPost, "s1", body, auth.TokenPayload{UserID: "u1"}))
		return w
	}
	want := `{"detail":"The request body is larger than 256 bytes, the most this address takes"}` + "\n"
	if w := save(`{"messages":[{"role":"user","content":"` + strings.Repeat("a", 300) + `"}]}`); w.Code != http.StatusRequestEntityTooLarge || w.Body.String() != want || len(f.messages) != 0 {
		t.Fatalf("past the cap: %d %s, %d saved", w.Code, w.Body, len(f.messages))
	}
	if w := save(`{"messages":`); w.Code != http.StatusBadRequest {
		t.Fatalf("within the cap, not JSON: %d %s", w.Code, w.Body)
	}
}
