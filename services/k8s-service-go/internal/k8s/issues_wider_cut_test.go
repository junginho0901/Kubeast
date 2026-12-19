package k8s

import (
	"context"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"k8s.io/apimachinery/pkg/runtime"
	"k8s.io/apimachinery/pkg/runtime/schema"
	fakedynamic "k8s.io/client-go/dynamic/fake"
	"k8s.io/client-go/kubernetes"
	"k8s.io/client-go/rest"
)

func collectorRow(issues []Issue, name string) (Issue, bool) {
	for _, is := range issues {
		if is.Kind == "Collector" && is.Name == name {
			return is, true
		}
	}
	return Issue{}, false
}

// Ingresses in more namespaces than the check looks in leave a Collector row that counts the namespaces not looked in.
func TestWiderIssues_IngressesPastTheNamespaceCapAreSaidInARow(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		var items []string
		if strings.HasSuffix(r.URL.Path, "/ingresses") {
			for i := 0; i < widerMaxNamespaces+1; i++ {
				items = append(items, fmt.Sprintf(`{"metadata":{"name":"i","namespace":"ns-%02d"},"spec":{"rules":[{"http":{"paths":[{"backend":{"service":{"name":"web","port":{"number":80}}}}]}}]}}`, i))
			}
		}
		_, _ = fmt.Fprintf(w, `{"metadata":{},"items":[%s]}`, strings.Join(items, ","))
	}))
	t.Cleanup(srv.Close)
	k, err := kubernetes.NewForConfig(&rest.Config{Host: srv.URL})
	if err != nil {
		t.Fatal(err)
	}
	s := &Service{}
	s.defaultBundle.Store(&clientBundle{clientset: k})
	issues, err := s.CollectIssues(context.Background(), IssuesOptions{Now: time.Now(), Window: time.Hour, Wider: true})
	if err != nil {
		t.Fatal(err)
	}
	row, ok := collectorRow(issues, "ingress-backends")
	if !ok || row.Message != "1 namespaces with Ingresses past the first 30: their backends were not checked" {
		t.Fatalf("the row: %+v (found %v)", row, ok)
	}
}

// A kind of more objects than the check reads leaves a note saying where it stopped, and none when it reads them all.
func TestWiderIssues_OperatorObjectsPastTheCapAreSaidInANote(t *testing.T) {
	var cert operatorKind
	for _, k := range operatorKinds {
		if k.kind == "Certificate" {
			cert = k
		}
	}
	read := func(n int) (string, error) {
		var objs []runtime.Object
		for i := 0; i < n; i++ {
			objs = append(objs, operatorObj("cert-manager.io/v1", "Certificate", fmt.Sprintf("c-%d", i), map[string]interface{}{"conditions": conds("Ready", "True", "Ready")}))
		}
		dyn := fakedynamic.NewSimpleDynamicClientWithCustomListKinds(runtime.NewScheme(), map[schema.GroupVersionResource]string{cert.gvr: "CertificateList"}, objs...)
		s := &Service{}
		s.defaultBundle.Store(&clientBundle{dynamic: dyn})
		_, note, err := s.operatorIssues(context.Background(), cert, "", time.Now())
		return note, err
	}
	if note, err := read(widerMaxObjects + 1); err != nil || note != fmt.Sprintf("read only the first %d objects in the cluster: the rest were not judged", widerMaxObjects) {
		t.Fatalf("over the cap: %q %v", note, err)
	}
	if note, err := read(3); err != nil || note != "" {
		t.Fatalf("under the cap: %q %v", note, err)
	}
}
