package k8s

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"k8s.io/client-go/kubernetes"
	"k8s.io/client-go/rest"
)

// A kind the caller may not list has no count in a namespace's description: null, not 0.
func TestAKindThatMayNotBeListedHasNoCount(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		switch {
		case strings.HasSuffix(r.URL.Path, "/secrets"):
			w.WriteHeader(http.StatusForbidden)
			_, _ = w.Write([]byte(`{"kind":"Status","apiVersion":"v1","status":"Failure","reason":"Forbidden","code":403,"message":"forbidden"}`))
		case strings.HasSuffix(r.URL.Path, "/namespaces/a"):
			_, _ = w.Write([]byte(`{"metadata":{"name":"a"},"status":{"phase":"Active"}}`))
		default:
			_, _ = w.Write([]byte(`{"metadata":{},"items":[]}`))
		}
	}))
	defer srv.Close()
	cs, err := kubernetes.NewForConfig(&rest.Config{Host: srv.URL, QPS: 1000, Burst: 1000})
	if err != nil {
		t.Fatal(err)
	}
	s := &Service{}
	s.defaultBundle.Store(&clientBundle{clientset: cs})
	res, err := s.DescribeNamespace(context.Background(), "a")
	if err != nil {
		t.Fatal(err)
	}
	raw, err := json.Marshal(res["resource_counts"])
	if err != nil {
		t.Fatal(err)
	}
	var counts map[string]*int
	if err := json.Unmarshal(raw, &counts); err != nil {
		t.Fatal(err)
	}
	if v, ok := counts["secrets"]; !ok || v != nil {
		t.Errorf("secrets = %v, want null: %s", v, raw)
	}
	if v := counts["services"]; v == nil || *v != 0 {
		t.Errorf("services = %v, want 0: %s", v, raw)
	}
}
