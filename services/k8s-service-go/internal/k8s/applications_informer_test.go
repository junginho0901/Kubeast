package k8s

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"slices"
	"strings"
	"testing"
	"time"

	authorizationv1 "k8s.io/api/authorization/v1"
	corev1 "k8s.io/api/core/v1"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	k8sruntime "k8s.io/apimachinery/pkg/runtime"
	"k8s.io/client-go/kubernetes"
	"k8s.io/client-go/rest"

	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/cache"
	"github.com/junginho0901/kubeast/services/pkg/cluster"
)

// appRunningPod is a ready pod of the ReplicaSet of a Deployment named deployment.
func appRunningPod(ns, deployment string) *corev1.Pod {
	controller := true
	pod := overviewPod(ns, deployment+"-abc-1", corev1.PodRunning)
	pod.GenerateName, pod.Labels = deployment+"-abc-", map[string]string{"pod-template-hash": "abc"}
	pod.OwnerReferences = []metav1.OwnerReference{{APIVersion: "apps/v1", Kind: "ReplicaSet", Name: deployment + "-abc", Controller: &controller}}
	pod.Status.Conditions = []corev1.PodCondition{{Type: corev1.PodReady, Status: corev1.ConditionTrue}}
	pod.Status.ContainerStatuses = []corev1.ContainerStatus{{Name: "c", Ready: true,
		State: corev1.ContainerState{Running: &corev1.ContainerStateRunning{}}}}
	return pod
}

// appTwoNamespaces are a Deployment with its ReplicaSet and pod in shop and in pay.
func appTwoNamespaces(t *testing.T) (*appCluster, []*corev1.Pod) {
	t.Helper()
	c := &appCluster{items: map[string][]string{}}
	var pods []*corev1.Pod
	for ns, name := range map[string]string{"shop": "web", "pay": "api"} {
		c.items["deployments"] = append(c.items["deployments"], appDeploymentJSON(ns, name))
		c.items["replicasets"] = append(c.items["replicasets"], `{"metadata":{"namespace":"`+ns+`","name":"`+name+
			`-abc","ownerReferences":[{"apiVersion":"apps/v1","kind":"Deployment","name":"`+name+`","controller":true}]}}`)
		pod := appRunningPod(ns, name)
		raw, err := json.Marshal(pod)
		if err != nil {
			t.Fatal(err)
		}
		c.items["pods"] = append(c.items["pods"], string(raw))
		pods = append(pods, pod)
	}
	return c, pods
}

// appInformerService is appService with informers that serve pods, for a caller who may list them as review says.
func appInformerService(t *testing.T, c *appCluster, api *clusterAPI, pods []*corev1.Pod) *Service {
	t.Helper()
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if strings.HasPrefix(r.URL.Path, "/apis/authorization.k8s.io/") {
			api.serve(w, r)
			return
		}
		c.serve(w, r)
	}))
	t.Cleanup(srv.Close)
	userCfg := &rest.Config{Host: srv.URL, QPS: -1}
	wrapPerson(userCfg, "default")
	cs, err := kubernetes.NewForConfig(userCfg)
	if err != nil {
		t.Fatal(err)
	}
	cacheClient, err := kubernetes.NewForConfig(&rest.Config{Host: srv.URL, QPS: -1,
		Impersonate: rest.ImpersonationConfig{UserName: overviewCacheUser}})
	if err != nil {
		t.Fatal(err)
	}
	var objects []k8sruntime.Object
	for _, p := range pods {
		objects = append(objects, p)
	}
	s := &Service{cache: cache.New("", 0, 0, ""),
		apiResourcesCache: map[cluster.ID][]metav1.APIResourceList{"default": {{GroupVersion: "v1"}}},
		apiResourcesAt:    map[cluster.ID]time.Time{"default": time.Now()},
		apiResourcesRead:  map[cluster.ID]time.Time{"default": time.Now()}}
	s.defaultBundle.Store(&clientBundle{clientset: cs, authz: cs.AuthorizationV1(), cacheClient: cacheClient, id: "default",
		inf: readyInformers(t, objects...)})
	return s
}

// With the informers serving, the applications, their statuses and counts are those of a read that lists the pods.
func TestApplicationsFromInformers(t *testing.T) {
	const user = "a@example.com"
	listed, pods := appTwoNamespaces(t)
	watched, _ := appTwoNamespaces(t)
	lists := appService(t, listed)
	informers := appInformerService(t, watched, &clusterAPI{review: rbac(map[string][]string{user: {""}})}, pods)
	said := func(s *Service, ctx context.Context, chosen []string) string {
		out, err := s.GetApplications(ctx, chosen, true)
		if err != nil {
			t.Fatal(err)
		}
		if len(out.KindsNotRead) != 0 {
			t.Errorf("%v: not read %+v", chosen, out.KindsNotRead)
		}
		for _, row := range out.Applications {
			if row.Status != "healthy" || row.Pods.Ready != 1 || row.Pods.Total != 1 {
				t.Errorf("%v: %s is %s with %+v", chosen, row.Key, row.Status, row.Pods)
			}
		}
		raw, err := json.Marshal([]any{out.Applications, out.NotRead, out.None})
		if err != nil {
			t.Fatal(err)
		}
		return string(raw)
	}
	for _, chosen := range [][]string{{"shop"}, {"shop", "pay"}, nil} {
		want, got := said(lists, context.Background(), chosen), said(informers, wideCaller(user), chosen)
		if got != want {
			t.Errorf("%v:\n%s\nlisted:\n%s", chosen, got, want)
		}
	}
	if n := appAsked(watched, "pods"); n != 0 {
		t.Errorf("pods listed %d times beside the informers", n)
	}
}

// An application's own screen from the informers is that of a read that lists the pods, and a namespace whose pods the
// caller may not list is the only one said.
func TestApplicationObjectsFromInformers(t *testing.T) {
	const wide, narrow = "a@example.com", "b@example.com"
	listed, pods := appTwoNamespaces(t)
	watched, _ := appTwoNamespaces(t)
	lists := appService(t, listed)
	// narrow is refused pay's pods alone
	mayPods := rbac(map[string][]string{wide: {""}, narrow: {"shop"}})
	informers := appInformerService(t, watched, &clusterAPI{review: func(u string, ra authorizationv1.ResourceAttributes) bool {
		return ra.Resource != "pods" || mayPods(u, ra)
	}}, pods)
	screen := func(s *Service, ctx context.Context, chosen []string) *ApplicationObjects {
		out, err := s.GetApplicationObjects(ctx, "shop/web", chosen, true)
		if err != nil {
			t.Fatal(err)
		}
		out.ReadAt = ""
		return out
	}
	for _, chosen := range [][]string{{"shop"}, {"shop", "pay"}, nil} {
		want, err := json.Marshal(screen(lists, context.Background(), chosen))
		if err != nil {
			t.Fatal(err)
		}
		got, err := json.Marshal(screen(informers, wideCaller(wide), chosen))
		if err != nil {
			t.Fatal(err)
		}
		if string(got) != string(want) {
			t.Errorf("%v:\n%s\nlisted:\n%s", chosen, got, want)
		}
	}
	out := screen(informers, wideCaller(narrow), []string{"shop", "pay"})
	if len(out.KindsNotRead) != 1 || out.KindsNotRead[0].Kind != "Pod" || !slices.Equal(out.KindsNotRead[0].Namespaces, []string{"pay"}) {
		t.Errorf("kinds %+v", out.KindsNotRead)
	}
}

// The applications of pods and of what pods claim, from the informers: each application's number is that of its page of
// pods in the same namespaces.
func TestAppMembersFromInformers(t *testing.T) {
	const user = "a@example.com"
	c, pods := appTwoNamespaces(t)
	c.items["resourceclaims"] = []string{`{"metadata":{"namespace":"shop","name":"c","ownerReferences":[{"apiVersion":"v1","kind":"Pod","name":"web-abc-1","controller":true}]}}`}
	s := appInformerService(t, c, &clusterAPI{review: rbac(map[string][]string{user: {""}})}, pods)
	s.apiResourcesCache["default"] = append(s.apiResourcesCache["default"], metav1.APIResourceList{
		GroupVersion: "resource.k8s.io/v1",
		APIResources: []metav1.APIResource{{Name: "resourceclaims", Kind: "ResourceClaim", Namespaced: true}}})
	ctx := wideCaller(user)
	claims, err := s.GetAppMembers(ctx, AppMembersQuery{Resource: "resourceclaims"})
	if err != nil || claims.NotRead != 0 || len(claims.Apps) != 1 || claims.Apps[0].Key != "shop/web" {
		t.Fatalf("claims %+v %v", claims, err)
	}
	chosen := []string{"pay", "shop"}
	members, err := s.GetAppMembers(ctx, AppMembersQuery{Resource: "pods", Namespaces: chosen})
	if err != nil || len(members.Apps) != 2 {
		t.Fatalf("pods %+v %v", members, err)
	}
	for _, app := range members.Apps {
		raw, err := s.GetPodPageJSON(ctx, PodPageQuery{Limit: 50, App: app.Key, Namespaces: chosen})
		if err != nil {
			t.Fatal(err)
		}
		var page PodPage
		if err := json.Unmarshal(raw, &page); err != nil {
			t.Fatal(err)
		}
		if app.Count != 1 || page.Total != app.Count {
			t.Errorf("%s: %d in the members, %d on the page", app.Key, app.Count, page.Total)
		}
	}
}

// A caller limited to namespaces is told the applications and pods of those alone, out of informers holding more.
func TestApplicationsFromInformersStayInTheAskersNamespaces(t *testing.T) {
	watched, pods := appTwoNamespaces(t)
	s := appInformerService(t, watched, &clusterAPI{review: rbac(map[string][]string{"scoped@example.com": {"shop"}})}, pods)
	out, err := s.GetApplications(scopedCaller([]string{"shop"}), nil, true)
	if err != nil {
		t.Fatal(err)
	}
	if !out.LimitedToNamespaces || len(out.KindsNotRead) != 0 || len(out.Applications) != 1 {
		t.Fatalf("limited %v, not read %+v, %d applications", out.LimitedToNamespaces, out.KindsNotRead, len(out.Applications))
	}
	if row := out.Applications[0]; !slices.Equal(row.Namespaces, []string{"shop"}) || row.Pods.Total != 1 {
		t.Errorf("%s in %v with %+v", row.Key, row.Namespaces, row.Pods)
	}
	if n := appAsked(watched, "pods"); n != 0 {
		t.Errorf("pods listed %d times beside the informers", n)
	}
}

// With informers that do not fill, a caller who may not list pods across the cluster waits for them once however many
// namespaces are chosen, and each namespace is then listed.
func TestApplicationsWaitForTheInformersOnce(t *testing.T) {
	c, _ := appTwoNamespaces(t)
	c.refused = map[string]bool{"/api/v1/pods": true}
	s := appService(t, c)
	ci := unsyncedInformers()
	s.defaultBundle.Load().inf = ci
	s.podSyncWait = 10 * time.Millisecond
	out, err := s.GetApplications(context.Background(), []string{"pay", "shop"}, true)
	if err != nil {
		t.Fatal(err)
	}
	if n := ci.waits.Load(); n != 1 {
		t.Errorf("waited for the informers %d times, want 1", n)
	}
	if len(out.KindsNotRead) != 0 || len(out.Applications) != 2 {
		t.Fatalf("not read %+v, %d applications", out.KindsNotRead, len(out.Applications))
	}
	for _, row := range out.Applications {
		if row.Pods.Total != 1 {
			t.Errorf("%s with %+v", row.Key, row.Pods)
		}
	}
}

// The same where the pods are watched: what leaves the search leaves with the pods the informers hold.
func TestApplicationObjectsKeyNamespaceRefusedWatched(t *testing.T) {
	testAppKeyNamespaceRefused(t, func(t *testing.T, c *appCluster) *Service {
		s := appCachedService(t, c)
		var pods []k8sruntime.Object
		for _, raw := range c.items["pods"] {
			pod := &corev1.Pod{}
			if err := json.Unmarshal([]byte(raw), pod); err != nil {
				t.Fatal(err)
			}
			pods = append(pods, pod)
		}
		s.defaultBundle.Load().inf = readyInformers(t, pods...)
		return s
	})
}
