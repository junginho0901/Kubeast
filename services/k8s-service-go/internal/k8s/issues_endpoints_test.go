package k8s

import (
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"reflect"
	"strings"
	"sync"
	"testing"
	"time"

	authorizationv1 "k8s.io/api/authorization/v1"
	corev1 "k8s.io/api/core/v1"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/client-go/kubernetes"
	"k8s.io/client-go/kubernetes/scheme"
	"k8s.io/client-go/rest"
	"k8s.io/client-go/tools/cache"
)

// endpointPod is a running pod of namespace shop with labels, Ready or not.
func endpointPod(name string, ready bool, labels map[string]string) corev1.Pod {
	status := corev1.ConditionFalse
	if ready {
		status = corev1.ConditionTrue
	}
	return corev1.Pod{ObjectMeta: metav1.ObjectMeta{Name: name, Namespace: "shop", Labels: labels},
		Spec:   corev1.PodSpec{Containers: []corev1.Container{{Name: "main"}}},
		Status: corev1.PodStatus{Phase: corev1.PodRunning, Conditions: []corev1.PodCondition{{Type: corev1.PodReady, Status: status}}}}
}

func endpointService(name string, selector map[string]string) corev1.Service {
	return corev1.Service{ObjectMeta: metav1.ObjectMeta{Name: name, Namespace: "shop"}, Spec: corev1.ServiceSpec{Selector: selector, Type: corev1.ServiceTypeClusterIP}}
}

// endpointsFixture is a namespace where a Deployment was scaled to 0 (payments: a Service, no pod), one whose only pod is
// not ready (web), one that serves (cart), one that publishes not-ready addresses (web-peers), one whose pod is being
// deleted (leaving), one whose pod ended (batch), an ExternalName Service and one with no selector.
func endpointsFixture() ([]corev1.Pod, []corev1.Service) {
	leaving := endpointPod("leaving-1", true, map[string]string{"app": "leaving"})
	leaving.DeletionTimestamp = &metav1.Time{Time: time.Now()}
	ended := endpointPod("batch-1", false, map[string]string{"app": "batch"})
	ended.Status.Phase = corev1.PodSucceeded
	pods := []corev1.Pod{
		endpointPod("web-1", false, map[string]string{"app": "web", "tier": "front"}),
		endpointPod("cart-1", true, map[string]string{"app": "cart"}),
		leaving, ended,
	}
	external := endpointService("mail", nil)
	external.Spec.Type, external.Spec.ExternalName = corev1.ServiceTypeExternalName, "smtp.example.com"
	peers := endpointService("web-peers", map[string]string{"app": "web"})
	peers.Spec.PublishNotReadyAddresses = true
	services := []corev1.Service{
		endpointService("payments", map[string]string{"app": "payments"}),
		endpointService("web", map[string]string{"app": "web"}),
		endpointService("cart", map[string]string{"app": "cart"}),
		peers,
		endpointService("leaving", map[string]string{"app": "leaving"}),
		endpointService("batch", map[string]string{"app": "batch"}),
		external,
		endpointService("by-hand", nil),
	}
	return pods, services
}

// endpointsAPI answers the issue check's lists — the pods given, every other list empty, and a Service list it counts in
// what was asked — and, with refuseServices, an access review of listing Services with no.
func endpointsAPI(t *testing.T, pods []corev1.Pod, refuseServices bool) (*Service, func() []string) {
	t.Helper()
	var mu sync.Mutex
	var asked []string
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		mu.Lock()
		asked = append(asked, r.URL.Path)
		mu.Unlock()
		w.Header().Set("Content-Type", "application/json")
		switch {
		case strings.HasSuffix(r.URL.Path, "/selfsubjectaccessreviews"):
			review := &authorizationv1.SelfSubjectAccessReview{}
			body, _ := io.ReadAll(r.Body)
			if _, _, err := scheme.Codecs.UniversalDeserializer().Decode(body, nil, review); err != nil || review.Spec.ResourceAttributes == nil {
				http.Error(w, "unreadable review", http.StatusBadRequest)
				return
			}
			review.APIVersion, review.Kind = "authorization.k8s.io/v1", "SelfSubjectAccessReview"
			review.Status.Allowed = !(refuseServices && review.Spec.ResourceAttributes.Resource == "services")
			_ = json.NewEncoder(w).Encode(review)
		case strings.HasSuffix(r.URL.Path, "/pods"):
			_ = json.NewEncoder(w).Encode(corev1.PodList{TypeMeta: metav1.TypeMeta{Kind: "PodList", APIVersion: "v1"}, Items: pods})
		default:
			_, _ = w.Write([]byte(`{"items":[]}`))
		}
	}))
	t.Cleanup(srv.Close)
	k, err := kubernetes.NewForConfig(&rest.Config{Host: srv.URL})
	if err != nil {
		t.Fatal(err)
	}
	s := &Service{}
	b := &clientBundle{clientset: k}
	if refuseServices {
		b.authz = k.AuthorizationV1()
	}
	s.defaultBundle.Store(b)
	return s, func() []string {
		mu.Lock()
		defer mu.Unlock()
		out := append([]string{}, asked...)
		asked = nil
		return out
	}
}

// keepServices gives s a synced overview informer set holding the Services as the informers keep them.
func keepServices(s *Service, services []corev1.Service) {
	store := cache.NewStore(cache.MetaNamespaceKeyFunc)
	for i := range services {
		kept, _ := stripForOverview(&services[i])
		_ = store.Add(kept)
	}
	empty := func() cache.Store { return cache.NewStore(cache.MetaNamespaceKeyFunc) }
	ci := &clusterInformers{services: store, pods: cache.NewIndexer(cache.MetaNamespaceKeyFunc, cache.Indexers{cache.NamespaceIndex: cache.MetaNamespaceIndexFunc}),
		namespaces: empty(), deployments: empty(), pvcs: empty(), pvs: empty(), nodes: empty(), stop: make(chan struct{}), synced: make(chan struct{})}
	close(ci.synced)
	s.defaultBundle.Load().inf = ci
}

func serviceIssues(issues []Issue) []string {
	var out []string
	for _, i := range issues {
		if i.Kind == "Service" {
			out = append(out, i.Name+": "+i.Message)
		}
	}
	return out
}

func listedServices(paths []string) bool {
	for _, p := range paths {
		if strings.HasSuffix(p, "/services") {
			return true
		}
	}
	return false
}

func collectWith(t *testing.T, s *Service, endpoints bool) []Issue {
	t.Helper()
	issues, err := s.CollectIssues(context.Background(), IssuesOptions{Now: time.Now(), Window: time.Hour, ServiceEndpoints: endpoints})
	if err != nil {
		t.Fatal(err)
	}
	return issues
}

// Asked for, with the Services in the shared cache, a Service whose selector matches no pod, or no ready one, is a
// warning; a Service with a ready pod, one that publishes not-ready addresses, an ExternalName and one without a selector
// are not; a pod being deleted or ended is no endpoint. Not asked for, the answer is as before. No Service is listed.
func TestServiceEndpoints_AServiceWithNoReadyPodIsAnIssueWhenAsked(t *testing.T) {
	t.Setenv("AI_QUIET_CHANGES", "true")
	pods, services := endpointsFixture()
	s, asked := endpointsAPI(t, pods, false)
	keepServices(s, services)
	off := collectWith(t, s, false)
	on := collectWith(t, s, true)
	if listedServices(asked()) {
		t.Fatal("the check listed Services; it reads them from the shared cache only")
	}
	want := []string{
		"batch: its selector matches no pod, so requests to it find no endpoint",
		"leaving: 1 pods match its selector and none is ready, so requests to it find no ready endpoint",
		"payments: its selector matches no pod, so requests to it find no endpoint",
		"web: 1 pods match its selector and none is ready, so requests to it find no ready endpoint",
	}
	if got := serviceIssues(on); !reflect.DeepEqual(got, want) {
		t.Fatalf("Service issues\n%q\nwant\n%q", got, want)
	}
	payments := findIssue(t, on, "Service/shop/payments")
	if payments.Severity != severityWarning || payments.Reason != "NoReadyEndpoints" {
		t.Fatalf("payments %+v", payments)
	}
	if len(serviceIssues(off)) != 0 || len(on)-len(off) != len(want) {
		t.Fatalf("off has %d issues and on %d: only the Services' rows differ", len(off), len(on))
	}
}

// The overview informers keep each Service's selector with ai.quietChanges and the name alone without it, as before.
func TestServiceEndpoints_TheInformersKeepSelectorsOnlyWithTheSwitch(t *testing.T) {
	_, services := endpointsFixture()
	t.Setenv("AI_QUIET_CHANGES", "")
	if got := stripService(&services[0]); !reflect.DeepEqual(got.Spec, corev1.ServiceSpec{}) {
		t.Fatalf("off, a kept Service holds %+v", got.Spec)
	}
	t.Setenv("AI_QUIET_CHANGES", "true")
	if got := stripService(&services[3]); !reflect.DeepEqual(got.Spec.Selector, map[string]string{"app": "web"}) || !got.Spec.PublishNotReadyAddresses {
		t.Fatalf("on, a kept Service holds %+v", got.Spec)
	}
}

// Without the shared cache — it is not running, it keeps no selectors, or the cluster does not let the user list
// Services — the check is not run: no Service row, a Collector row service_endpoints saying why, and no Service list.
func TestServiceEndpoints_WithoutTheSharedCacheTheCheckIsNotRunAndNothingIsListed(t *testing.T) {
	pods, services := endpointsFixture()
	for name, c := range map[string]struct {
		switchOn, cache, refuse bool
		says                    string
	}{
		"no shared cache":                {true, false, false, "not running"},
		"no selectors kept":              {false, true, false, "keeps no Service selectors"},
		"the user may not list Services": {true, true, true, "does not let you list Services"},
	} {
		t.Run(name, func(t *testing.T) {
			t.Setenv("AI_QUIET_CHANGES", map[bool]string{true: "true", false: ""}[c.switchOn])
			s, asked := endpointsAPI(t, pods, c.refuse)
			if c.cache {
				keepServices(s, services)
			}
			issues := collectWith(t, s, true)
			if listedServices(asked()) {
				t.Fatal("the check listed Services")
			}
			if got := serviceIssues(issues); len(got) != 0 {
				t.Fatalf("Service issues %q, want none", got)
			}
			row := findIssue(t, issues, "Collector/service_endpoints")
			if row.Reason != "NotChecked" || row.Severity != severityInfo || !strings.Contains(row.Message, "shared cache") || !strings.Contains(row.Message, c.says) {
				t.Fatalf("Collector row %+v, want NotChecked saying %q", row, c.says)
			}
			if off := collectWith(t, s, false); len(off) != len(issues)-1 {
				t.Fatalf("not asked for: %d issues, asked: %d — only the Collector row differs", len(off), len(issues))
			}
		})
	}
}

// A Service whose namespace's pods could not be read is not judged.
func TestServiceEndpoints_ANamespaceWhosePodsWereNotReadIsNotJudged(t *testing.T) {
	_, services := endpointsFixture()
	var list []*corev1.Service
	for i := range services {
		list = append(list, &services[i])
	}
	e := newEndpointCheck(list)
	if got := e.issues([]string{"shop"}); len(got) != 0 {
		t.Fatalf("issues %v in a namespace whose pods were not read", got)
	}
	if got := (*endpointCheck)(nil).issues(nil); got != nil {
		t.Fatalf("no check: %v", got)
	}
}
