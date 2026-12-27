package k8s

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"slices"
	"strconv"
	"strings"
	"sync"
	"testing"
	"time"

	authorizationv1 "k8s.io/api/authorization/v1"
	"k8s.io/apimachinery/pkg/runtime"
	"k8s.io/client-go/kubernetes"
	"k8s.io/client-go/kubernetes/fake"
	"k8s.io/client-go/rest"
	k8stesting "k8s.io/client-go/testing"

	"github.com/junginho0901/kubeast/services/pkg/auth"
)

// countsAPI answers one-item lists: path → the body, or 403 for a path it does not hold.
type countsAPI struct {
	mu    sync.Mutex
	asked []string
	lists map[string]string
}

func (a *countsAPI) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Content-Type", "application/json")
	if r.URL.Path == "/version" {
		_, _ = w.Write([]byte(`{"gitVersion":"v1.34.2"}`))
		return
	}
	a.mu.Lock()
	a.asked = append(a.asked, r.URL.Path+"?"+r.URL.RawQuery)
	body, ok := a.lists[r.URL.Path]
	a.mu.Unlock()
	if !ok {
		w.WriteHeader(http.StatusForbidden)
		_ = json.NewEncoder(w).Encode(map[string]any{"kind": "Status", "apiVersion": "v1", "status": "Failure", "reason": "Forbidden", "code": 403})
		return
	}
	_, _ = w.Write([]byte(body))
}

func countsService(t *testing.T, lists map[string]string) (*Service, *countsAPI) {
	t.Helper()
	api := &countsAPI{lists: lists}
	srv := httptest.NewServer(api)
	t.Cleanup(srv.Close)
	cs, err := kubernetes.NewForConfig(&rest.Config{Host: srv.URL})
	if err != nil {
		t.Fatal(err)
	}
	s := &Service{}
	s.defaultBundle.Store(&clientBundle{clientset: cs, discovery: cs.Discovery()})
	return s, api
}

func lineCount(n *int) string {
	if n == nil {
		return "?"
	}
	return strconv.Itoa(*n)
}

const onePodOfMany = `{"kind":"PodList","apiVersion":"v1","metadata":{"continue":"c","remainingItemCount":41},"items":[{}]}`

func TestGetClusterCounts_FromOneItemOfEachList(t *testing.T) {
	for _, c := range []struct {
		name               string
		lists              map[string]string
		scope              []string
		pods, nodes        string
		refused, estimated []string
		partial            []string
	}{
		{name: "the server says how many more", pods: "42", nodes: "1", estimated: []string{"pods"},
			lists: map[string]string{"/api/v1/pods": onePodOfMany, "/api/v1/nodes": `{"kind":"NodeList","apiVersion":"v1","metadata":{},"items":[{}]}`}},
		{name: "more and no number is not known", pods: "?", nodes: "0",
			lists: map[string]string{"/api/v1/pods": `{"kind":"PodList","apiVersion":"v1","metadata":{"continue":"c"},"items":[{}]}`,
				"/api/v1/nodes": `{"kind":"NodeList","apiVersion":"v1","metadata":{},"items":[]}`}},
		{name: "refused nodes", pods: "42", nodes: "?", refused: []string{"nodes"}, estimated: []string{"pods"},
			lists: map[string]string{"/api/v1/pods": onePodOfMany}},
		{name: "a grant of namespaces", scope: []string{"a", "b", "c"}, partial: []string{"pods"}, pods: "43", nodes: "?", refused: []string{"nodes"}, estimated: []string{"pods"},
			lists: map[string]string{"/api/v1/namespaces/a/pods": onePodOfMany, "/api/v1/namespaces/b/pods": `{"kind":"PodList","apiVersion":"v1","metadata":{},"items":[{}]}`}},
		{name: "a grant of namespaces refused in all", scope: []string{"a"}, pods: "?", nodes: "?", refused: []string{"pods", "nodes"}, lists: map[string]string{}},
	} {
		t.Run(c.name, func(t *testing.T) {
			s, api := countsService(t, c.lists)
			ctx := context.Background()
			if c.scope != nil {
				ctx = auth.WithPayload(ctx, auth.TokenPayload{UserID: "u", Namespaces: map[string][]string{"default": c.scope}})
			}
			got, err := s.GetClusterCounts(ctx)
			if err != nil {
				t.Fatal(err)
			}
			if lineCount(got.Pods) != c.pods || lineCount(got.Nodes) != c.nodes || got.Version != "v1.34.2" {
				t.Errorf("pods %s nodes %s version %q, want %s %s", lineCount(got.Pods), lineCount(got.Nodes), got.Version, c.pods, c.nodes)
			}
			if !slices.Equal(got.Refused, c.refused) || !slices.Equal(got.Estimated, c.estimated) {
				t.Errorf("refused %v estimated %v, want %v %v", got.Refused, got.Estimated, c.refused, c.estimated)
			}
			if !slices.Equal(got.Partial, c.partial) {
				t.Errorf("partial %v, want %v", got.Partial, c.partial)
			}
			for _, call := range api.asked {
				if !strings.HasSuffix(call, "?limit=1") {
					t.Errorf("%s: want one item and nothing else asked (no watch)", call)
				}
			}
		})
	}
}

func TestGetClusterCounts_AnUnreadableClusterIsAnErrorNotZero(t *testing.T) {
	cs, err := kubernetes.NewForConfig(&rest.Config{Host: "http://127.0.0.1:1"})
	if err != nil {
		t.Fatal(err)
	}
	s := &Service{}
	s.defaultBundle.Store(&clientBundle{clientset: cs, discovery: cs.Discovery()})
	if got, err := s.GetClusterCounts(context.Background()); err == nil {
		t.Errorf("counts = %+v, want an error", got)
	}
}

func TestGetClusterCounts_FromRunningInformersWithoutKeepingThem(t *testing.T) {
	allow := map[string]bool{"pods@": true}
	authz := fake.NewSimpleClientset()
	authz.PrependReactor("create", "selfsubjectaccessreviews", func(a k8stesting.Action) (bool, runtime.Object, error) {
		ra := a.(k8stesting.CreateAction).GetObject().(*authorizationv1.SelfSubjectAccessReview).Spec.ResourceAttributes
		ok := allow[ra.Resource+"@"+ra.Namespace]
		return true, &authorizationv1.SelfSubjectAccessReview{Status: authorizationv1.SubjectAccessReviewStatus{Allowed: ok}}, nil
	})
	s := &Service{}
	b := &clientBundle{cacheClient: fake.NewSimpleClientset(overviewObjects()...), authz: authz.AuthorizationV1()}
	s.defaultBundle.Store(b)
	t.Cleanup(func() { _ = b.Close() })
	ci := b.overviewInformers()
	if ci == nil || !ci.waitSynced(context.Background(), 5*time.Second) {
		t.Fatal("informers did not sync")
	}
	before := ci.lastUsed()
	time.Sleep(2 * time.Millisecond)
	got, err := s.GetClusterCounts(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	if lineCount(got.Pods) != strconv.Itoa(len(ci.pods.ListKeys())) || got.Nodes != nil || !slices.Equal(got.Refused, []string{"nodes"}) {
		t.Errorf("counts = pods %s nodes %s refused %v", lineCount(got.Pods), lineCount(got.Nodes), got.Refused)
	}
	allow["pods@a"] = true
	scoped := auth.WithPayload(context.Background(), auth.TokenPayload{UserID: "u", Namespaces: map[string][]string{"default": {"a", "b"}}})
	got, err = s.GetClusterCounts(scoped)
	if err != nil {
		t.Fatal(err)
	}
	if lineCount(got.Pods) != "2" || !slices.Equal(got.Refused, []string{"nodes"}) {
		t.Errorf("scoped counts = pods %s refused %v, want a's 2", lineCount(got.Pods), got.Refused)
	}
	if !slices.Equal(got.Partial, []string{"pods"}) {
		t.Errorf("b was refused: partial = %v", got.Partial)
	}
	if !ci.lastUsed().Equal(before) {
		t.Error("the counts must not put off the informers' idle stop")
	}
}
