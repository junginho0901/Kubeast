package k8s

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"reflect"
	"strings"
	"sync"
	"testing"
	"time"

	corev1 "k8s.io/api/core/v1"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/client-go/kubernetes"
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

// endpointsAPI answers the issue check's lists: the pods and the Services given, and every other list empty.
func endpointsAPI(t *testing.T, pods []corev1.Pod, services []corev1.Service) (*Service, func() []string) {
	t.Helper()
	var mu sync.Mutex
	var asked []string
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		mu.Lock()
		asked = append(asked, r.URL.Path)
		mu.Unlock()
		w.Header().Set("Content-Type", "application/json")
		switch {
		case strings.HasSuffix(r.URL.Path, "/pods"):
			_ = json.NewEncoder(w).Encode(corev1.PodList{TypeMeta: metav1.TypeMeta{Kind: "PodList", APIVersion: "v1"}, Items: pods})
		case strings.HasSuffix(r.URL.Path, "/services"):
			_ = json.NewEncoder(w).Encode(corev1.ServiceList{TypeMeta: metav1.TypeMeta{Kind: "ServiceList", APIVersion: "v1"}, Items: services})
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
	s.defaultBundle.Store(&clientBundle{clientset: k})
	return s, func() []string {
		mu.Lock()
		defer mu.Unlock()
		out := append([]string{}, asked...)
		asked = nil
		return out
	}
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

// Asked for, a Service whose selector matches no pod, or no ready one, is a warning; a Service with a ready pod, one that
// publishes not-ready addresses, an ExternalName and one without a selector are not; a pod being deleted or ended is no
// endpoint. Not asked for, no Service is read and the answer is as before.
func TestServiceEndpoints_AServiceWithNoReadyPodIsAnIssueWhenAsked(t *testing.T) {
	t.Setenv("AI_QUIET_CHANGES", "")
	pods, services := endpointsFixture()
	s, asked := endpointsAPI(t, pods, services)
	read := func(with bool) []Issue {
		t.Helper()
		issues, err := s.CollectIssues(context.Background(), IssuesOptions{Now: time.Now(), Window: time.Hour, ServiceEndpoints: with})
		if err != nil {
			t.Fatal(err)
		}
		return issues
	}
	off := read(false)
	for _, path := range asked() {
		if strings.HasSuffix(path, "/services") {
			t.Fatalf("not asked for, it listed Services: %s", path)
		}
	}
	on := read(true)
	if listed := asked(); !containsString(listed, "/api/v1/services") {
		t.Fatalf("asked %v, want one list of the Services as the caller (no informers run)", listed)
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

// With ai.quietChanges the overview informers keep each Service's selector, and the check reads them from there, asking
// the cluster for no list of Services; without it they keep the name alone, as before.
func TestServiceEndpoints_TheInformersKeepSelectorsWithTheSwitchAndTheCheckReadsThem(t *testing.T) {
	pods, services := endpointsFixture()
	t.Setenv("AI_QUIET_CHANGES", "")
	if got := stripService(&services[0]); !reflect.DeepEqual(got.Spec, corev1.ServiceSpec{}) {
		t.Fatalf("off, a kept Service holds %+v", got.Spec)
	}
	t.Setenv("AI_QUIET_CHANGES", "true")
	s, asked := endpointsAPI(t, pods, nil) // the API server would answer no Service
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
	issues, err := s.CollectIssues(context.Background(), IssuesOptions{Now: time.Now(), Window: time.Hour, ServiceEndpoints: true})
	if err != nil {
		t.Fatal(err)
	}
	for _, path := range asked() {
		if strings.HasSuffix(path, "/services") {
			t.Fatalf("it listed Services though the informers keep them: %s", path)
		}
	}
	if got := serviceIssues(issues); len(got) != 4 || !strings.HasPrefix(got[2], "payments:") {
		t.Fatalf("Service issues %q, want the four of the list read", got)
	}
}

// A Service whose namespace's pods could not be read is not judged, and a list of Services that fails is a Collector row.
func TestServiceEndpoints_WhatCouldNotBeReadIsNotJudged(t *testing.T) {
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
	t.Setenv("AI_QUIET_CHANGES", "")
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		if strings.HasSuffix(r.URL.Path, "/services") {
			chgStatus(w, http.StatusForbidden, "Forbidden", "services is forbidden")
			return
		}
		_, _ = w.Write([]byte(`{"items":[]}`))
	}))
	t.Cleanup(srv.Close)
	k, err := kubernetes.NewForConfig(&rest.Config{Host: srv.URL})
	if err != nil {
		t.Fatal(err)
	}
	s := &Service{}
	s.defaultBundle.Store(&clientBundle{clientset: k})
	issues, err := s.CollectIssues(context.Background(), IssuesOptions{Now: time.Now(), Window: time.Hour, ServiceEndpoints: true})
	if err != nil {
		t.Fatal(err)
	}
	row := findIssue(t, issues, "Collector/services")
	if row.Reason != "ListFailed" || !strings.Contains(row.Message, "forbidden") {
		t.Fatalf("Collector row %+v", row)
	}
}
