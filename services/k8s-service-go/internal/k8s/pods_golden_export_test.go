package k8s

import (
	"context"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"k8s.io/client-go/kubernetes"
	"k8s.io/client-go/rest"

	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/cache"
)

// GoldenPods is a Service over a stand-in cluster for the answers pinned in testdata/pods_passive_golden, and the
// context of the caller who asks. The informer set's revision is fixed, as it is random in a running set.
func GoldenPods(t *testing.T, kind string) (*Service, context.Context) {
	t.Helper()
	caller := wideCaller("a@example.com")
	grants := map[string][]string{"a@example.com": {""}}
	switch kind {
	case "index", "index-403":
		if kind == "index-403" {
			grants = map[string][]string{}
		}
		api := &clusterAPI{review: rbac(grants)}
		s, b := api.start(t, pagePods()...)
		b.inf.epoch = "golden"
		b.inf.podRev.Store(0)
		s.podClock = func() time.Time { return shareNow }
		return s, caller
	case "list", "list-403":
		if kind == "list-403" {
			grants = map[string][]string{}
		}
		return listingService(t, &clusterAPI{pods: podsOnNodes(), review: rbac(grants)}, true), caller
	case "list-503":
		srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
			writeStatus(w, http.StatusServiceUnavailable, "ServiceUnavailable", "the apiserver is shutting down")
		}))
		t.Cleanup(srv.Close)
		cs, err := kubernetes.NewForConfig(&rest.Config{Host: srv.URL, QPS: -1})
		if err != nil {
			t.Fatal(err)
		}
		s := &Service{cache: cache.New("", 0, 0, "")}
		s.defaultBundle.Store(&clientBundle{clientset: cs, id: "default", noInformers: true})
		return s, caller
	}
	t.Fatalf("no stand-in cluster %q", kind)
	return nil, nil
}
