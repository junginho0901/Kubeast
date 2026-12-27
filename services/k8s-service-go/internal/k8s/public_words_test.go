package k8s

import (
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"k8s.io/apimachinery/pkg/runtime/schema"
	"k8s.io/client-go/dynamic"
	"k8s.io/client-go/kubernetes"
	"k8s.io/client-go/rest"

	apierrors "k8s.io/apimachinery/pkg/api/errors"
)

// What an issue row or a report list says of a failed read is in the words a caller may read.
func TestNotReadWordsAreTheCallersWords(t *testing.T) {
	refused := apierrors.NewGenericServerResponse(http.StatusForbidden, "get", schema.GroupResource{Resource: "secrets"}, "", "denied at 10.1.2.3", 0, true)
	check := func(where, got string) {
		t.Helper()
		if got == "" || strings.Contains(got, "10.1.2.3") {
			t.Errorf("%s: %q", where, got)
		}
	}
	w := newWantedRefs()
	w.by["b"] = map[string]map[string][]string{"Secret": {"x": {"p"}}}
	_, notRead := w.missing(func(string, string) (map[string]bool, error) { return nil, refused })
	check("references", strings.Join(notRead, "; "))

	_, note, err := operatorScoped([]string{"a", "b"}, func(ns string) ([]Issue, error) {
		if ns == "a" {
			return nil, refused
		}
		return []Issue{}, nil
	})
	if err != nil {
		t.Fatal(err)
	}
	check("a limited grant's list", note)

	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if strings.HasSuffix(r.URL.Path, "/clusterpolicyreports") {
			w.Header().Set("Content-Type", "text/plain")
			w.WriteHeader(http.StatusForbidden)
			_, _ = w.Write([]byte("denied at 10.1.2.3"))
			return
		}
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"apiVersion":"wgpolicyk8s.io/v1alpha2","kind":"PolicyReportList","metadata":{},"items":[]}`))
	}))
	t.Cleanup(srv.Close)
	cfg := &rest.Config{Host: srv.URL, QPS: -1}
	s := &Service{}
	s.defaultBundle.Store(&clientBundle{clientset: kubernetes.NewForConfigOrDie(cfg), dynamic: dynamic.NewForConfigOrDie(cfg)})
	set, err := s.readPolicyReports(t.Context(), "", nil)
	if err != nil {
		t.Fatal(err)
	}
	check("cluster policy reports", set.clusterError)
}

// The issue row of a limited grant's Ingress lists that were refused says it in the caller's words.
func TestTheIngressNotReadRowIsInTheCallersWords(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if strings.HasSuffix(r.URL.Path, "/namespaces/a/ingresses") {
			w.Header().Set("Content-Type", "text/plain")
			w.WriteHeader(http.StatusForbidden)
			_, _ = w.Write([]byte("denied at 10.1.2.3"))
			return
		}
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"metadata":{},"items":[]}`))
	}))
	t.Cleanup(srv.Close)
	s := &Service{}
	s.defaultBundle.Store(&clientBundle{clientset: kubernetes.NewForConfigOrDie(&rest.Config{Host: srv.URL, QPS: -1})})
	issues, err := s.CollectIssues(scopedCaller([]string{"a", "b"}), IssuesOptions{Now: time.Now(), Window: time.Hour, Wider: true})
	if err != nil {
		t.Fatal(err)
	}
	got := ""
	for _, is := range issues {
		if is.Kind == "Collector" && is.Name == "ingresses" {
			got = is.Message
		}
	}
	if got == "" || strings.Contains(got, "10.1.2.3") {
		t.Errorf("%q %v", got, issues)
	}
}
