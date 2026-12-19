package k8s

import (
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"k8s.io/client-go/kubernetes"
	"k8s.io/client-go/rest"
)

// A caller limited to several namespaces has the pods read in them at the same time; the wider check's notes of the stuck
// pods are written from each of those reads. Run with -race: an unlocked map write there ends the process.
func TestWiderIssuesOfALimitedGrantReadPodsOfManyNamespacesAtOnce(t *testing.T) {
	const perNamespace = 40
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		parts := strings.Split(strings.Trim(r.URL.Path, "/"), "/")
		resource, namespace := parts[len(parts)-1], ""
		if len(parts) >= 3 && parts[len(parts)-3] == "namespaces" {
			namespace = parts[len(parts)-2]
		}
		var items []string
		if resource == "pods" && namespace != "" {
			for i := 0; i < perNamespace; i++ {
				items = append(items, fmt.Sprintf(`{"metadata":{"name":"web-%d","namespace":"%s"},`+
					`"spec":{"volumes":[{"name":"c","configMap":{"name":"cfg-%d"}},{"name":"s","secret":{"secretName":"sec-%d"}}]},`+
					`"status":{"phase":"Pending","conditions":[{"type":"PodScheduled","status":"False","reason":"Unschedulable","message":"0/3 nodes are available: 3 Insufficient cpu."}]}}`,
					i, namespace, i, i))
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

	issues, err := s.CollectIssues(scopedCaller([]string{"a", "b", "c", "d"}), IssuesOptions{Now: time.Now(), Window: time.Hour, Wider: true})
	if err != nil {
		t.Fatal(err)
	}
	unschedulable := 0
	for _, is := range issues {
		if is.Kind == "Pod" && strings.HasPrefix(is.Reason, "Unschedulable") {
			unschedulable++
		}
	}
	if unschedulable != 4*perNamespace {
		t.Fatalf("pods named unschedulable = %d, want %d", unschedulable, 4*perNamespace)
	}
}
