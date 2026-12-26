package k8s

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"

	appsv1 "k8s.io/api/apps/v1"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/client-go/kubernetes"
	"k8s.io/client-go/rest"
)

// serviceAnswering is a Service whose API server answers each path with its body.
func serviceAnswering(t *testing.T, bodies map[string]string) *Service {
	t.Helper()
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(bodies[r.URL.Path]))
	}))
	t.Cleanup(srv.Close)
	cs, err := kubernetes.NewForConfig(&rest.Config{Host: srv.URL})
	if err != nil {
		t.Fatal(err)
	}
	s := &Service{}
	s.defaultBundle.Store(&clientBundle{clientset: cs, discovery: cs.Discovery()})
	return s
}

// The objects as a real cluster has them: no pod-template-hash on the Deployment.
func TestDeploymentRevisionHistory_MarksTheCurrentRevision(t *testing.T) {
	rs := func(name, rev, hash string) *appsv1.ReplicaSet {
		return &appsv1.ReplicaSet{ObjectMeta: metav1.ObjectMeta{
			Name: name, Namespace: "shop",
			Labels:          map[string]string{appsv1.DefaultDeploymentUniqueLabelKey: hash},
			Annotations:     map[string]string{"deployment.kubernetes.io/revision": rev},
			OwnerReferences: []metav1.OwnerReference{{Kind: "Deployment", Name: "web"}},
		}}
	}
	body := func(o any) string {
		b, err := json.Marshal(o)
		if err != nil {
			t.Fatal(err)
		}
		return string(b)
	}
	// After a rollback the current revision is the highest number, on an older ReplicaSet.
	deploy := &appsv1.Deployment{ObjectMeta: metav1.ObjectMeta{
		Name: "web", Namespace: "shop",
		Annotations: map[string]string{"deployment.kubernetes.io/revision": "3"},
	}}
	s := serviceAnswering(t, map[string]string{
		"/apis/apps/v1/namespaces/shop/deployments/web": body(deploy),
		"/apis/apps/v1/namespaces/shop/replicasets":     body(&appsv1.ReplicaSetList{Items: []appsv1.ReplicaSet{*rs("web-a", "3", "a"), *rs("web-b", "2", "b")}}),
	})

	got, err := s.GetRevisionHistory(context.Background(), "shop", "web", "Deployment")
	if err != nil {
		t.Fatal(err)
	}
	current := map[int64]bool{}
	for _, r := range got {
		current[r["revision"].(int64)] = r["is_current"].(bool)
	}
	if len(current) != 2 || !current[3] || current[2] {
		t.Fatalf("is_current by revision = %v, want only 3", current)
	}
}
