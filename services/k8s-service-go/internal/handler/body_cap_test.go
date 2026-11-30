package handler

import (
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/config"
	"github.com/junginho0901/kubeast/services/pkg/auth"
	"github.com/junginho0901/kubeast/services/pkg/limits"
)

// A body past the service's cap, which main.go sets with limits.MaxBody, is a 413 naming the cap from a route that
// reads it, where the hygiene sign-off answered 400, and nothing is signed off; a body within it that is not JSON is
// still a 400.
func TestABodyPastTheServiceCapIsA413(t *testing.T) {
	h, _, reviews := hygieneHandler(true)
	sign := func(body string) *httptest.ResponseRecorder {
		w := httptest.NewRecorder()
		limits.MaxBody(256)(http.HandlerFunc(h.SignoffHygiene)).ServeHTTP(w, hygieneRequest(http.MethodPost, "/api/v1/hygiene/signoff", []byte(body), "admin.hygiene.signoff"))
		return w
	}
	want := `{"detail":"The request body is larger than 256 bytes, the most this address takes"}` + "\n"
	if w := sign(`{"note":"` + strings.Repeat("a", 300) + `"}`); w.Code != http.StatusRequestEntityTooLarge || w.Body.String() != want || len(reviews.reviews) != 0 {
		t.Fatalf("past the cap: %d %s, %d signed off", w.Code, w.Body, len(reviews.reviews))
	}
	if w := sign(`{"note":`); w.Code != http.StatusBadRequest {
		t.Fatalf("within the cap, not JSON: %d %s", w.Code, w.Body)
	}
}

// The routes with a cap of their own, a silence's and a resize's 64 KiB, answer a body past it 413 naming it, where
// they answered 400; nothing reaches the alert store.
func TestABodyPastARoutesOwnCapIsA413(t *testing.T) {
	big := `{"comment":"` + strings.Repeat("a", 64<<10) + `"}`
	h, _, writes := silenceFixture(t, true)
	w := httptest.NewRecorder()
	h.CreateAlertSilence(w, silenceRequest(http.MethodPost, "/api/v1/alertstore/silences", big, "", silencer))
	if w.Code != http.StatusRequestEntityTooLarge || !strings.Contains(w.Body.String(), "larger than 64 KiB") || len(*writes) != 0 {
		t.Errorf("a silence past 64 KiB: %d %s, store writes %v", w.Code, w.Body, *writes)
	}

	on := &Handler{cfg: config.Config{InPlaceResizeEnabled: true}, auditStore: &memAudit{}}
	w = httptest.NewRecorder()
	on.ResizeOptimization(w, resizeRequest(big, auth.PermissionMatrix{"self": {"resource.*.edit"}}))
	if w.Code != http.StatusRequestEntityTooLarge || !strings.Contains(w.Body.String(), "larger than 64 KiB") {
		t.Errorf("a resize past 64 KiB: %d %s", w.Code, w.Body)
	}
}
