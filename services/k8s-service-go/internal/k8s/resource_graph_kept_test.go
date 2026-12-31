package k8s

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"

	"github.com/alicebob/miniredis/v2"
	"github.com/alicebob/miniredis/v2/server"
	appsv1 "k8s.io/api/apps/v1"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/client-go/kubernetes"
	"k8s.io/client-go/rest"

	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/cache"
	"github.com/junginho0901/kubeast/services/pkg/gitops"
)

// Each annotation kept of a ReplicaSet names something in the answer: each set here has no owner and no label, so only
// its annotations say which application it is of. "of-unread"
// has an owner the caller may not list, and its tracking id names that owner.
func TestResourceGraphReplicaSetAnnotationsNameItsApplication(t *testing.T) {
	two := int32(2)
	set := func(name string, annotations map[string]string) appsv1.ReplicaSet {
		return appsv1.ReplicaSet{ObjectMeta: metav1.ObjectMeta{Namespace: "a", Name: name, Annotations: annotations},
			Spec: appsv1.ReplicaSetSpec{Replicas: &two}}
	}
	tracked := func(name string) string { return "argo-" + name + ":apps/ReplicaSet:a/" + name }
	owned := set("of-unread", map[string]string{rsTracking: "argo-owner:apps/Deployment:a/web"})
	yes := true
	owned.OwnerReferences = []metav1.OwnerReference{{APIVersion: "apps/v1", Kind: "Deployment", Name: "web", Controller: &yes}}
	list := appsv1.ReplicaSetList{Items: []appsv1.ReplicaSet{
		set("tracked", map[string]string{rsTracking: tracked("tracked")}),
		set("installed", map[string]string{rsTracking: tracked("installed"), "argocd.argoproj.io/installation-id": "one"}),
		set("helmed", map[string]string{"meta.helm.sh/release-name": "rel", "meta.helm.sh/release-namespace": "releases"}),
		owned,
	}}
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		if strings.HasSuffix(r.URL.Path, "/replicasets") {
			_ = json.NewEncoder(w).Encode(list)
			return
		}
		if strings.HasSuffix(r.URL.Path, "/deployments") {
			w.WriteHeader(http.StatusForbidden)
			_, _ = w.Write([]byte(`{"kind":"Status","apiVersion":"v1","status":"Failure","reason":"Forbidden","code":403}`))
			return
		}
		_, _ = w.Write([]byte(`{"items":[]}`))
	}))
	t.Cleanup(srv.Close)
	cs, err := kubernetes.NewForConfig(&rest.Config{Host: srv.URL, QPS: -1})
	if err != nil {
		t.Fatal(err)
	}
	s := &Service{cache: cache.New("", 0, 0, ""), gitops: gitops.Config{Enabled: true, TrackingAnnotation: rsTracking}}
	s.defaultBundle.Store(&clientBundle{clientset: cs})
	answer, err := s.GetResourceGraph(context.Background(), []string{"a"}, ResourceGraphOptions{GroupBy: "app"})
	if err != nil {
		t.Fatal(err)
	}
	got := map[string]string{}
	for _, n := range answer["nodes"].([]map[string]interface{}) {
		key, _ := n["groupKey"].(string)
		got[n["name"].(string)] = key
	}
	for name, want := range map[string]string{"tracked": "argocd/argo-tracked/", "installed": "argocd/argo-installed/one", "helmed": "releases/rel", "of-unread": "argocd/argo-owner/"} {
		if got[name] != want {
			t.Errorf("%s is of %q, want %q", name, got[name], want)
		}
	}
}

// The place is still the graph's while its answer is stored: the check is made as the store receives it.
func TestResourceGraphKeepsItsPlaceUntilTheAnswerIsCached(t *testing.T) {
	mr := miniredis.RunT(t)
	var stored, held atomic.Int64
	mr.Server().SetPreHook(func(_ *server.Peer, cmd string, args ...string) bool {
		if strings.EqualFold(cmd, "SET") && len(args) > 0 && strings.Contains(args[0], "resource-graph") {
			held.Store(int64(graphReadShare.all.InUse()))
			stored.Add(1)
		}
		return false
	})
	p := newPlaceServer(t, "")
	p.s.cache = redisCache(t, mr)
	if err := graphEnded(t, p.graph(context.Background(), "big-a")); err != nil {
		t.Fatal(err)
	}
	if stored.Load() != 1 || held.Load() != 1 {
		t.Fatalf("answers stored %d, graph places held while storing %d; want 1 and 1", stored.Load(), held.Load())
	}
	noPlaceTaken(t)
}
