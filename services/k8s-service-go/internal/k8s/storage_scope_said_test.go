package k8s

import (
	"context"
	"net/http"
	"net/http/httptest"
	"slices"
	"strings"
	"testing"

	"k8s.io/client-go/kubernetes"
	"k8s.io/client-go/rest"

	"github.com/junginho0901/kubeast/services/pkg/auth"
)

// The claims of a StorageClass are counted in the namespaces of a limited grant, and the answer names them.
func TestAStorageClassNamesTheNamespacesItsClaimsWereCountedIn(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		if strings.HasSuffix(r.URL.Path, "/storageclasses/fast") {
			_, _ = w.Write([]byte(`{"kind":"StorageClass","apiVersion":"storage.k8s.io/v1","metadata":{"name":"fast"},"provisioner":"p"}`))
			return
		}
		_, _ = w.Write([]byte(`{"items":[]}`))
	}))
	t.Cleanup(srv.Close)
	cs, err := kubernetes.NewForConfig(&rest.Config{Host: srv.URL})
	if err != nil {
		t.Fatal(err)
	}
	s := &Service{}
	s.defaultBundle.Store(&clientBundle{clientset: cs, discovery: cs.Discovery()})

	limited := auth.WithPayload(context.Background(), auth.TokenPayload{UserID: "u", Namespaces: map[string][]string{"default": {"a", "b"}}})
	got, err := s.DescribeStorageClass(limited, "fast")
	if err != nil {
		t.Fatal(err)
	}
	if ns, _ := got["claims_counted_in"].([]string); !slices.Equal(ns, []string{"a", "b"}) {
		t.Fatalf("claims_counted_in = %v", got["claims_counted_in"])
	}
	got, err = s.DescribeStorageClass(context.Background(), "fast")
	if err != nil {
		t.Fatal(err)
	}
	if _, said := got["claims_counted_in"]; said {
		t.Fatal("an unlimited grant counts every claim")
	}
}
