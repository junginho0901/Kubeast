package handler

import (
	"context"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	apierrors "k8s.io/apimachinery/pkg/api/errors"

	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/k8s"
	"github.com/junginho0901/kubeast/services/pkg/auth"
)

// A cluster that refuses Kubeast's credentials gets no report, no file and no sign-off: each answer names the refusal,
// and the failure is recorded.
func TestHygieneOfARefusedClusterIsNamedAndNotSigned(t *testing.T) {
	h, store, reviews := hygieneHandler(true)
	h.hygieneScan = func(context.Context, k8s.HygieneOptions) (k8s.HygieneReport, error) {
		return k8s.HygieneReport{}, apierrors.NewUnauthorized("Unauthorized")
	}
	for _, c := range []struct {
		method, target, perm string
		body                 []byte
		run                  http.HandlerFunc
	}{
		{http.MethodGet, "/api/v1/hygiene", "admin.hygiene.read", nil, h.GetHygiene},
		{http.MethodGet, "/api/v1/hygiene?format=csv", "admin.hygiene.export", nil, h.GetHygiene},
		{http.MethodGet, "/api/v1/hygiene?format=json", "admin.hygiene.export", nil, h.GetHygiene},
		{http.MethodPost, "/api/v1/hygiene/signoff", "admin.hygiene.signoff", []byte(`{"note":"n"}`), h.SignoffHygiene},
	} {
		w := httptest.NewRecorder()
		w.Header().Set(auth.HeaderAccess, auth.Access{Cluster: "self", User: "u1"}.Header())
		c.run(w, hygieneRequest(c.method, c.target, c.body, c.perm))
		if w.Code != http.StatusBadGateway || !strings.Contains(w.Body.String(), codeClusterCredentials) || w.Header().Get("Content-Disposition") != "" {
			t.Errorf("%s: %d %s", c.target, w.Code, w.Body)
		}
		if last := store.rows[len(store.rows)-1]; last.Result != "failure" {
			t.Errorf("%s: audit %+v", c.target, last)
		}
	}
	if len(reviews.reviews) != 0 {
		t.Errorf("stored sign-offs: %+v", reviews.reviews)
	}
}
