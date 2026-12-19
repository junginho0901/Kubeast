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

// The note of a cut read names the namespaces it stopped in, at most five, and says "each of" only for more than one.
func TestOperatorCapNote(t *testing.T) {
	const head = "read only the first 2000 objects in "
	for name, c := range map[string]struct {
		in   []string
		want string
	}{
		"none":    {nil, ""},
		"cluster": {[]string{""}, head + "the cluster: the rest were not judged"},
		"one":     {[]string{"a"}, head + "a: the rest were not judged"},
		"two":     {[]string{"b", "a"}, head + "each of a, b: the rest were not judged"},
		"seven":   {[]string{"g", "f", "e", "d", "c", "b", "a"}, head + "each of a, b, c, d, e and 2 more: the rest were not judged"},
	} {
		if got := operatorCapNote(c.in); got != c.want {
			t.Errorf("%s: %q, want %q", name, got, c.want)
		}
	}
}

// A Certificate is measured against the time of the request, not the clock of the process.
func TestOperatorIssue_CertificateIssuingIsMeasuredFromTheRequestsNow(t *testing.T) {
	var cert operatorKind
	for _, k := range operatorKinds {
		if k.kind == "Certificate" {
			cert = k
		}
	}
	began := time.Date(2020, 1, 1, 10, 0, 0, 0, time.UTC)
	u := operatorObj("cert-manager.io/v1", "Certificate", "c", map[string]interface{}{"conditions": []interface{}{
		map[string]interface{}{"type": "Ready", "status": "False", "reason": "DoesNotExist", "message": "waiting"},
		map[string]interface{}{"type": "Issuing", "status": "True", "lastTransitionTime": began.Format(time.RFC3339)},
	}})
	if _, bad := operatorIssue(cert, u, began.Add(5*time.Minute)); bad {
		t.Error("5 minutes after it began: a row")
	}
	if is, bad := operatorIssue(cert, u, began.Add(30*time.Minute)); !bad || !strings.Contains(is.Message, "issuing for 30m0s") {
		t.Errorf("30 minutes after it began: %+v %v", is, bad)
	}
}

// An Ingress with no backend Service has nothing to look for: it does not take a namespace of the 30 the Services are read in.
func TestIngressServices_AnIngressWithNoBackendIsSkipped(t *testing.T) {
	var ings []map[string]interface{}
	for i := 0; i < widerMaxNamespaces; i++ {
		ings = append(ings, map[string]interface{}{"namespace": fmt.Sprintf("none-%02d", i), "name": "i"})
	}
	ings = append(ings, map[string]interface{}{"namespace": "last", "name": "i", "backends": []string{"web"}})
	read := map[string]bool{}
	_, _, _, skipped := ingressServices(ings, func(ns string) (map[string]bool, error) { read[ns] = true; return nil, nil })
	if skipped != 0 || len(read) != 1 || !read["last"] {
		t.Fatalf("skipped %d, read %v", skipped, read)
	}
}
