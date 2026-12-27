package k8s

import (
	"context"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"k8s.io/client-go/kubernetes"
	"k8s.io/client-go/rest"
)

// A volume whose claim and pods may not be read says so, rather than leaving both out.
func TestAVolumeSaysItsClaimAndPodsWereNotRead(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		switch {
		case strings.HasSuffix(r.URL.Path, "/persistentvolumes/v"):
			_, _ = w.Write([]byte(`{"metadata":{"name":"v"},"spec":{"claimRef":{"namespace":"a","name":"c"}}}`))
		case strings.Contains(r.URL.Path, "/namespaces/a/"):
			w.WriteHeader(http.StatusForbidden)
			_, _ = w.Write([]byte(`{"kind":"Status","apiVersion":"v1","status":"Failure","reason":"Forbidden","code":403,"message":"forbidden"}`))
		default:
			_, _ = w.Write([]byte(`{"metadata":{},"items":[]}`))
		}
	}))
	defer srv.Close()
	cs, err := kubernetes.NewForConfig(&rest.Config{Host: srv.URL})
	if err != nil {
		t.Fatal(err)
	}
	s := &Service{}
	s.defaultBundle.Store(&clientBundle{clientset: cs})
	got, err := s.DescribePV(context.Background(), "v")
	if err != nil {
		t.Fatal(err)
	}
	for _, k := range []string{"bound_claim_error", "used_by_pods_error"} {
		if v, _ := got[k].(string); v == "" {
			t.Errorf("%s is not said", k)
		}
	}
}
