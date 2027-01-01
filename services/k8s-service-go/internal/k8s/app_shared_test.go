package k8s

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"maps"
	"net"
	"net/http"
	"net/http/httptest"
	"slices"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	authorizationv1 "k8s.io/api/authorization/v1"
	corev1 "k8s.io/api/core/v1"
	apierrors "k8s.io/apimachinery/pkg/api/errors"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	k8sruntime "k8s.io/apimachinery/pkg/runtime"
	"k8s.io/client-go/dynamic"
	"k8s.io/client-go/kubernetes"
	"k8s.io/client-go/kubernetes/fake"
	"k8s.io/client-go/kubernetes/scheme"
	"k8s.io/client-go/rest"
	k8stesting "k8s.io/client-go/testing"

	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/cache"
	"github.com/junginho0901/kubeast/services/pkg/auth"
	"github.com/junginho0901/kubeast/services/pkg/cluster"
	"github.com/junginho0901/kubeast/services/pkg/gitops"
	"github.com/junginho0901/kubeast/services/pkg/limits"
)

// appCached makes appService a cluster with a kubeast:cache client: TestApplicationsWithTheCacheClient runs the
// applications' tests again with it.
var appCached bool

// appCachedService reads what kubeast:cache reads whatever c refuses, and answers a review as c's refusals say.
func appCachedService(t *testing.T, c *appCluster) *Service {
	t.Helper()
	c.cacheOpen = true
	refused := func(ra authorizationv1.ResourceAttributes) bool {
		path := appListPath(ra)
		return c.refused[path] || c.deny != nil && c.deny(path)
	}
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		ra, ok := appReview(w, r)
		if !ok {
			c.serve(w, r)
			return
		}
		c.mu.Lock()
		allowed := !refused(ra)
		// whoever is refused a namespace of these tests may not list across the cluster
		if ra.Namespace == "" {
			for _, ns := range []string{"shop", "pay", "jobs", "cart", "platform"} {
				in := ra
				in.Namespace = ns
				allowed = allowed && !refused(in)
			}
		}
		c.mu.Unlock()
		appReviewed(w, allowed)
	}))
	t.Cleanup(srv.Close)
	cfg := &rest.Config{Host: srv.URL, QPS: -1}
	cacheCfg := &rest.Config{Host: srv.URL, QPS: -1, Impersonate: rest.ImpersonationConfig{UserName: overviewCacheUser}}
	cs := kubernetes.NewForConfigOrDie(cfg)
	s := appPlainService()
	s.defaultBundle.Store(&clientBundle{clientset: cs, dynamic: dynamic.NewForConfigOrDie(cfg), discovery: cs.Discovery(),
		authz: cs.AuthorizationV1(), cacheClient: kubernetes.NewForConfigOrDie(cacheCfg), listDynamic: dynamic.NewForConfigOrDie(cacheCfg),
		// informers would ask the fake cluster beside what the tests count
		noInformers: true})
	return s
}

func appPlainService() *Service {
	v1 := []metav1.APIResourceList{{GroupVersion: "v1"}}
	return &Service{cache: cache.New("", 0, 0, ""),
		apiResourcesCache: map[cluster.ID][]metav1.APIResourceList{"default": v1, "other": v1},
		apiResourcesAt:    map[cluster.ID]time.Time{"default": time.Now(), "other": time.Now()},
		apiResourcesRead:  map[cluster.ID]time.Time{"default": time.Now(), "other": time.Now()}}
}

func appReview(w http.ResponseWriter, r *http.Request) (authorizationv1.ResourceAttributes, bool) {
	if !strings.HasPrefix(r.URL.Path, "/apis/authorization.k8s.io/") {
		return authorizationv1.ResourceAttributes{}, false
	}
	body, _ := io.ReadAll(r.Body)
	review := &authorizationv1.SelfSubjectAccessReview{}
	if _, _, err := scheme.Codecs.UniversalDeserializer().Decode(body, nil, review); err != nil || review.Spec.ResourceAttributes == nil {
		http.Error(w, "unreadable review", http.StatusBadRequest)
		return authorizationv1.ResourceAttributes{}, true
	}
	return *review.Spec.ResourceAttributes, true
}

func appReviewed(w http.ResponseWriter, allowed bool) {
	writeJSON(w, &authorizationv1.SelfSubjectAccessReview{
		TypeMeta: metav1.TypeMeta{APIVersion: "authorization.k8s.io/v1", Kind: "SelfSubjectAccessReview"},
		Status:   authorizationv1.SubjectAccessReviewStatus{Allowed: allowed}})
}

// appListPath is the path of the list ra asks about.
func appListPath(ra authorizationv1.ResourceAttributes) string {
	path := "/api/v1/"
	if ra.Group != "" {
		version := map[string]string{"argoproj.io": "v1alpha1", "autoscaling": "v2"}[ra.Group]
		if version == "" {
			version = "v1"
		}
		path = "/apis/" + ra.Group + "/" + version + "/"
	}
	if ra.Namespace != "" {
		path += "namespaces/" + ra.Namespace + "/"
	}
	return path + ra.Resource
}

func TestApplicationsWithTheCacheClient(t *testing.T) {
	appCached = true
	defer func() { appCached = false }()
	// left out: the lists and namespaces asked differ (TestApplicationsListsAsked, TestApplicationObjectsTenChosenAndTheKeys),
	// and one read for two people is meant (TestApplicationsKeptForEachPerson)
	for name, test := range map[string]func(*testing.T){
		"KeysAreTheGraphs": TestApplicationsKeysAreTheGraphs, "KindRefusedInOneNamespace": TestApplicationsKindRefusedInOneNamespace,
		"ReplicaSetsRefused": TestApplicationsReplicaSetsRefused, "ReadOnlyWhatIsNeeded": TestApplicationsReadOnlyWhatIsNeeded,
		"Cap": TestApplicationsCap, "CapPastTheFirstPage": TestApplicationsCapPastTheFirstPage, "Pods": TestApplicationsPods,
		"PodsMadeUpFor": TestApplicationsPodsMadeUpFor, "TakeOneBigReadPlace": TestApplicationsTakeOneBigReadPlace,
		"RolloutsNotAsked": TestApplicationsRolloutsNotAsked, "Search": TestApplicationObjectsSearch,
		"VolumeOfAnUnsearchedClaim": TestApplicationObjectsVolumeOfAnUnsearchedClaim, "NotThere": TestApplicationObjectsNotThere,
		"SecretByNameOnly": TestApplicationObjectsSecretByNameOnly, "StatusIsTheLists": TestApplicationObjectsStatusIsTheLists,
		"KeyNamespaceRefused": TestApplicationObjectsKeyNamespaceRefused, "PodsByPlaceUpToTen": TestApplicationsPodsByPlaceUpToTen,
		"NothingListed": TestApplicationObjectsNothingListed, "ReplicaSetsNotAsked": TestApplicationsReplicaSetsNotAsked,
		"CronJobRuns":                TestApplicationObjectsCronJobRuns,
		"KindsNotReadStayInTheGrant": TestApplicationsKindsNotReadStayInTheGrant,
	} {
		t.Run(name, test)
	}
}

// appShare is a cluster of which each person lists what may says, and kubeast:cache what refuses does not name.
type appShare struct {
	mu      sync.Mutex
	c       appCluster
	may     func(user, resource, namespace string) bool
	refuses string                                            // a resource kubeast:cache may not list
	answer  func(w http.ResponseWriter, r *http.Request) bool // answers a request in c's place
	asked   []string                                          // "<user> <path>"
}

func (a *appShare) serve(w http.ResponseWriter, r *http.Request) {
	user := r.Header.Get(auth.HeaderImpersonateUser)
	if ra, ok := appReview(w, r); ok {
		appReviewed(w, a.may == nil || a.may(user, ra.Resource, ra.Namespace))
		return
	}
	parts := strings.Split(r.URL.Path, "/")
	resource, namespace := parts[len(parts)-1], ""
	if i := slices.Index(parts, "namespaces"); i > 0 && i+2 < len(parts) {
		namespace = parts[i+1]
	}
	a.mu.Lock()
	a.asked = append(a.asked, user+" "+r.URL.Path)
	a.mu.Unlock()
	refused := user == overviewCacheUser && resource == a.refuses
	discovery := r.URL.Path == "/api" || r.URL.Path == "/apis" // an API server tells anyone which kinds it has
	if refused || user != overviewCacheUser && !discovery && a.may != nil && !a.may(user, resource, namespace) {
		writeStatus(w, http.StatusForbidden, "Forbidden", "no")
		return
	}
	if a.answer != nil && a.answer(w, r) {
		return
	}
	a.c.serve(w, r)
}

// lists is the lists user asked for.
func (a *appShare) lists(user string) (out []string) {
	a.mu.Lock()
	defer a.mu.Unlock()
	for _, line := range a.asked {
		if who, path, _ := strings.Cut(line, " "); who == user {
			out = append(out, path)
		}
	}
	slices.Sort(out)
	return out
}

func (a *appShare) bundle(t *testing.T, id cluster.ID, ci *clusterInformers) *clientBundle {
	t.Helper()
	srv := httptest.NewServer(http.HandlerFunc(a.serve))
	t.Cleanup(srv.Close)
	userCfg := &rest.Config{Host: srv.URL, QPS: -1}
	wrapPerson(userCfg, string(id))
	cacheCfg := &rest.Config{Host: srv.URL, QPS: -1, Impersonate: rest.ImpersonationConfig{UserName: overviewCacheUser}}
	cs := kubernetes.NewForConfigOrDie(userCfg)
	return &clientBundle{id: id, clientset: cs, dynamic: dynamic.NewForConfigOrDie(userCfg), discovery: cs.Discovery(),
		authz: cs.AuthorizationV1(), cacheClient: kubernetes.NewForConfigOrDie(cacheCfg),
		listDynamic: dynamic.NewForConfigOrDie(cacheCfg), inf: ci}
}

func (a *appShare) service(t *testing.T, pods ...k8sruntime.Object) (*Service, *clientBundle) {
	t.Helper()
	b := a.bundle(t, "default", readyInformers(t, pods...))
	s := appPlainService()
	s.defaultBundle.Store(b)
	return s, b
}

func appShareRead(t *testing.T, s *Service, ctx context.Context, namespaces ...string) string {
	t.Helper()
	out, err := s.GetApplications(ctx, namespaces, false)
	if err != nil {
		t.Fatal(err)
	}
	out.ReadAt = ""
	raw, err := json.Marshal(out)
	if err != nil {
		t.Fatal(err)
	}
	return string(raw)
}

// appShareItems is one application in each of the namespaces: a Deployment, a StatefulSet, a Job, a claim.
func appShareItems(namespaces ...string) map[string][]string {
	items := map[string][]string{}
	for _, ns := range namespaces {
		items["deployments"] = append(items["deployments"], appDeploymentJSON(ns, "web-"+ns))
		items["statefulsets"] = append(items["statefulsets"], appJSON(ns, "db-"+ns, `,"spec":{"replicas":1},"status":{"readyReplicas":1}`))
		items["jobs"] = append(items["jobs"], appJSON(ns, "job-"+ns, `,"status":{"conditions":[{"type":"Complete","status":"True"}]}`))
		items["persistentvolumeclaims"] = append(items["persistentvolumeclaims"], appJSON(ns, "data-"+ns, ""))
	}
	return items
}

// T1: whatever a person may list, the answer from the read for everyone is that of one read all as the person.
func TestAppSharedAnswersAreTheCallersOwn(t *testing.T) {
	only := func(deny ...string) func(string, string, string) bool {
		return func(_, resource, ns string) bool {
			return !slices.Contains(deny, resource+"/"+ns) && !slices.Contains(deny, resource)
		}
	}
	limitedTo := func(allowed ...string) func(string, string, string) bool {
		return func(_, _, ns string) bool { return slices.Contains(allowed, ns) }
	}
	shop := appRunningPod("shop", "web-shop")
	pay := appRunningPod("pay", "web-pay")
	for name, tc := range map[string]struct {
		may    func(string, string, string) bool
		ctx    context.Context
		chosen []string
	}{
		"everything":         {nil, wideCaller("a@x"), nil},
		"a grant":            {limitedTo("shop"), grantCaller("b@x", "shop"), nil},
		"one namespace job":  {func(_, resource, ns string) bool { return resource != "jobs" || ns == "shop" }, wideCaller("c@x"), []string{"pay", "shop"}},
		"nothing cluster":    {limitedTo("shop"), wideCaller("d@x"), nil},
		"chosen of nothing":  {limitedTo("shop"), wideCaller("e@x"), []string{"pay", "shop"}},
		"replicasets":        {only("replicasets"), wideCaller("f@x"), nil},
		"statefulsets":       {only("statefulsets"), wideCaller("g@x"), nil},
		"pods in one":        {func(_, resource, ns string) bool { return resource != "pods" || ns == "shop" }, wideCaller("h@x"), nil},
		"deployments":        {only("deployments"), wideCaller("i@x"), nil},
		"replicasets in one": {func(_, resource, ns string) bool { return resource != "replicasets" || ns == "shop" }, wideCaller("j@x"), nil},
	} {
		said := func(refuseAll bool) string {
			a := &appShare{may: tc.may, c: appCluster{items: appShareItems("shop", "pay")}}
			if refuseAll {
				a.answer = func(w http.ResponseWriter, r *http.Request) bool {
					if r.Header.Get(auth.HeaderImpersonateUser) != overviewCacheUser {
						return false
					}
					writeStatus(w, http.StatusForbidden, "Forbidden", "no")
					return true
				}
			}
			pods := []k8sruntime.Object{shop.DeepCopy(), pay.DeepCopy()}
			for _, ns := range []string{"shop", "pay"} {
				// a pod whose Deployment no name explains, so its ReplicaSet is read, and a claim a pod owns
				lone := appRunningPod(ns, "legacy")
				lone.Name, lone.GenerateName, lone.Labels = "lone-"+ns, "", nil
				pods = append(pods, lone)
				a.c.items["replicasets"] = append(a.c.items["replicasets"], `{"metadata":{"namespace":"`+ns+`","name":"legacy-abc","ownerReferences":[{"apiVersion":"apps/v1","kind":"Deployment","name":"web-`+ns+`","controller":true}]}}`)
				a.c.items["persistentvolumeclaims"] = append(a.c.items["persistentvolumeclaims"], `{"metadata":{"namespace":"`+ns+`","name":"scratch-`+ns+`","ownerReferences":[{"apiVersion":"v1","kind":"Pod","name":"web-`+ns+`-abc-1","controller":true}]}}`)
			}
			for _, pod := range pods {
				raw, err := json.Marshal(pod)
				if err != nil {
					t.Fatal(err)
				}
				a.c.items["pods"] = append(a.c.items["pods"], string(raw))
			}
			s, b := a.service(t, pods...)
			if refuseAll {
				// no informers either: the pods too are listed as the person
				b = a.bundle(t, "default", nil)
				b.noInformers = true
				s.defaultBundle.Store(b)
			}
			screen := ""
			objects, err := s.GetApplicationObjects(tc.ctx, "shop/web", tc.chosen, false)
			if err != nil {
				screen = err.Error()
			} else {
				objects.ReadAt = ""
				raw, err := json.Marshal(objects)
				if err != nil {
					t.Fatal(err)
				}
				screen = string(raw)
			}
			return appShareRead(t, s, tc.ctx, tc.chosen...) + "\n" + screen
		}
		if shared, own := said(false), said(true); shared != own {
			t.Errorf("%s:\n%s\nas the person:\n%s", name, shared, own)
		}
	}
}

// T2: a pod made after the bundle was read is not put beside the bundle's workloads.
func TestAppSharedBundleKeepsItsPods(t *testing.T) {
	fc := fake.NewSimpleClientset()
	ci := newClusterInformers(fc, time.Hour, nil)
	t.Cleanup(ci.stopNow)
	if !ci.waitSynced(context.Background(), 5*time.Second) {
		t.Fatal("informers did not sync")
	}
	a := &appShare{c: appCluster{items: appShareItems("shop")}}
	s := appPlainService()
	s.defaultBundle.Store(a.bundle(t, "default", ci))
	before := appShareRead(t, s, wideCaller("a@x"))
	if _, err := fc.CoreV1().Pods("shop").Create(context.Background(), overviewPod("shop", "late", corev1.PodPending), metav1.CreateOptions{}); err != nil {
		t.Fatal(err)
	}
	for i := 0; len(ci.podRows(true, nil)) == 0; i++ {
		if i > 500 {
			t.Fatal("the pod was not seen")
		}
		time.Sleep(10 * time.Millisecond)
	}
	if after := appShareRead(t, s, wideCaller("b@x")); after != before {
		t.Errorf("after:\n%s\nbefore:\n%s", after, before)
	}
}

// T3: a hundred people at once are answered by one list of each kind as kubeast:cache and none of their own.
func TestAppSharedOneReadForACrowd(t *testing.T) {
	var reviews atomic.Int64
	a := &appShare{c: appCluster{items: appShareItems("shop")}, may: func(string, string, string) bool { reviews.Add(1); return true }}
	held, release := appHold(a, func(r *http.Request) bool { return strings.HasSuffix(r.URL.Path, "/deployments") })
	defer release()
	s, _ := a.service(t)
	var wg sync.WaitGroup
	for i := range 100 {
		wg.Add(1)
		go func() {
			defer wg.Done()
			if _, err := s.GetApplications(wideCaller(fmt.Sprintf("u%d@x", i)), nil, false); err != nil {
				t.Error(err)
			}
		}()
	}
	<-held
	appWaiting(t, 100, []string{".(*Service).appBundleOf"})
	release()
	wg.Wait()
	if got := a.lists(overviewCacheUser); len(got) != 8 {
		t.Errorf("kubeast:cache asked %v", got)
	}
	// Pods and the eight kinds, once for each person
	if n := reviews.Load(); n != 900 {
		t.Errorf("%d reviews", n)
	}
	for i := range 100 {
		if got := a.lists(fmt.Sprintf("u%d@x", i)); len(got) != 0 {
			t.Fatalf("u%d asked %v", i, got)
		}
	}
}

// T3: a read goes on to its end though everyone who waited for it left, and whoever comes meanwhile takes it.
func TestAppSharedReadOutlivesItsCallers(t *testing.T) {
	a := &appShare{c: appCluster{items: appShareItems("shop")}}
	held, release := appHold(a, func(r *http.Request) bool { return strings.HasSuffix(r.URL.Path, "/deployments") })
	defer release()
	s, _ := a.service(t)
	ctx, leave := context.WithCancel(wideCaller("a@x"))
	defer leave()
	left := make(chan error, 3)
	for range 3 {
		go func() {
			_, err := s.GetApplications(ctx, nil, false)
			left <- err
		}()
	}
	<-held
	appWaiting(t, 3, []string{".(*Service).appBundleOf"})
	leave()
	for range 3 {
		if err := <-left; !errors.Is(err, context.Canceled) {
			t.Error("left with", err)
		}
	}
	done := make(chan error, 1)
	go func() {
		_, err := s.GetApplications(wideCaller("b@x"), nil, false)
		done <- err
	}()
	appWaiting(t, 1, []string{".(*Service).appBundleOf"})
	release()
	if err := <-done; err != nil {
		t.Fatal(err)
	}
	if got := a.lists(overviewCacheUser); len(got) != 8 {
		t.Errorf("kubeast:cache asked %v", got)
	}
}

// T4: a read is of the request's cluster alone, and the new places know how many clusters there are.
func TestAppSharedReadsTheRequestsCluster(t *testing.T) {
	first := &appShare{c: appCluster{items: appShareItems("shop")}}
	second := &appShare{c: appCluster{items: appShareItems("pay")}}
	s, _ := first.service(t)
	s.pool().Add("other", second.bundle(t, "other", readyInformers(t)))
	out := appShareRead(t, s, cluster.WithID(wideCaller("a@x"), "other"))
	if !strings.Contains(out, `"pay/web"`) || len(first.asked) != 0 {
		t.Errorf("%s, the first cluster asked %v", out, first.asked)
	}
	s.Registered(2)
	defer s.Registered(1)
	for _, share := range []*clusterShare{appReadShare, appOwnShare, appViewShare} {
		if !share.several.Load() {
			t.Error("a place does not know of two clusters")
		}
	}
}

// T5: what was taken away after a read is not in the next answer, out of the same bundle.
func TestAppSharedRightsTakenAwayAfterARead(t *testing.T) {
	var mu sync.Mutex
	open := true
	a := &appShare{c: appCluster{items: appShareItems("shop")}, may: func(_, resource, _ string) bool {
		mu.Lock()
		defer mu.Unlock()
		return open || resource != "statefulsets"
	}}
	s, _ := a.service(t)
	if out := appShareRead(t, s, wideCaller("a@x")); !strings.Contains(out, `"StatefulSet":1`) {
		t.Fatalf("%s", out)
	}
	mu.Lock()
	open = false
	mu.Unlock()
	s.accessAnswers.clear()
	if out := appShareRead(t, s, wideCaller("a@x")); strings.Contains(out, `"StatefulSet":1`) {
		t.Errorf("%s", out)
	}
}

// T6: taken away while the kinds are read, it is not in that answer; a cluster registered anew at every read ends in 503.
func TestAppSharedRightsTakenAwayDuringARead(t *testing.T) {
	var mu sync.Mutex
	open := true
	a := &appShare{c: appCluster{items: appShareItems("shop")}, may: func(_, resource, _ string) bool {
		mu.Lock()
		defer mu.Unlock()
		return open || resource != "statefulsets"
	}}
	s, _ := a.service(t)
	a.answer = func(_ http.ResponseWriter, r *http.Request) bool {
		if strings.HasSuffix(r.URL.Path, "/deployments") {
			mu.Lock()
			open = false
			mu.Unlock()
			s.accessAnswers.clear()
		}
		return false
	}
	if out := appShareRead(t, s, wideCaller("a@x")); strings.Contains(out, `"StatefulSet":1`) {
		t.Errorf("%s", out)
	}
	var next []*clientBundle
	for range 3 {
		next = append(next, a.bundle(t, "default", readyInformers(t)))
	}
	a.answer = func(_ http.ResponseWriter, r *http.Request) bool {
		mu.Lock()
		defer mu.Unlock()
		if strings.HasSuffix(r.URL.Path, "/deployments") && len(next) > 0 {
			s.defaultBundle.Store(next[0])
			next = next[1:]
		}
		return false
	}
	s.defaultBundle.Store(a.bundle(t, "default", readyInformers(t)))
	if _, err := s.GetApplications(wideCaller("a@x"), nil, true); !apierrors.IsServiceUnavailable(err) {
		t.Errorf("err = %v", err)
	}
}

// T7: a kind kubeast:cache may not list is read as the person first and goes to nobody else.
func TestAppSharedRefusedKindIsReadAsThePerson(t *testing.T) {
	a := &appShare{refuses: "jobs", c: appCluster{items: appShareItems("shop")}, may: func(user, resource, _ string) bool {
		return user != "b@x" || resource != "jobs"
	}}
	s, _ := a.service(t)
	if out := appShareRead(t, s, wideCaller("a@x")); !strings.Contains(out, `"Job":1`) {
		t.Errorf("%s", out)
	}
	if out := appShareRead(t, s, wideCaller("b@x")); strings.Contains(out, `"Job":1`) {
		t.Errorf("%s", out)
	}
	if got := a.lists("a@x"); !slices.Equal(got, []string{"/apis/batch/v1/jobs"}) {
		t.Errorf("a asked %v", got)
	}
	// who may list it reads it as themselves first, and then takes a bundle begun after that
	lists := len(a.lists(overviewCacheUser))
	a.mu.Lock()
	from := len(a.asked)
	a.mu.Unlock()
	if out := appShareRead(t, s, wideCaller("c@x")); !strings.Contains(out, `"Job":1`) {
		t.Errorf("%s", out)
	}
	if got := len(a.lists(overviewCacheUser)); got <= lists {
		t.Fatalf("the kept bundle was used: %d lists", got)
	}
	a.mu.Lock()
	since := slices.Clone(a.asked[from:])
	a.mu.Unlock()
	own := slices.Index(since, "c@x /apis/batch/v1/jobs")
	if after := slices.Index(since, overviewCacheUser+" /apis/apps/v1/deployments"); own < 0 || after < own {
		t.Errorf("asked %v", since)
	}
	// neither screen gives the one refused what another read as themselves
	screen, err := s.GetApplicationObjects(wideCaller("b@x"), "shop/web", nil, false)
	if err != nil {
		t.Fatal(err)
	}
	if got := answerJSON(t, screen); strings.Contains(got, "job-shop") {
		t.Errorf("%s", got)
	}
}

// T8: a Refresh asked while a read is under way takes one begun after it.
func TestAppSharedRefreshTakesALaterRead(t *testing.T) {
	a := &appShare{c: appCluster{items: appShareItems("shop")}}
	held, release := appHold(a, func(r *http.Request) bool { return strings.HasSuffix(r.URL.Path, "/deployments") })
	defer release()
	s, b := a.service(t)
	var wg sync.WaitGroup
	read := func(refresh bool) {
		wg.Add(1)
		go func() {
			defer wg.Done()
			if _, err := s.GetApplications(wideCaller("a@x"), nil, refresh); err != nil {
				t.Error(err)
			}
		}()
	}
	read(false)
	<-held
	read(true)
	read(true)
	appWaiting(t, 3, []string{".(*Service).appBundleOf"})
	release()
	wg.Wait()
	p := b.apps.place("")
	p.mu.Lock()
	defer p.mu.Unlock()
	// both Refreshes take the one read begun after they were asked
	if p.seq != 2 {
		t.Errorf("%d reads, want 2", p.seq)
	}
}

// T9, T14: a failed kind is told only to who may list it. A 500 of the cluster's list sends a person of some namespaces
// to read their own; another failure says only the kind and status to who may not list the kind across the cluster.
func TestAppSharedFailedKind(t *testing.T) {
	for _, code := range []int{http.StatusInternalServerError, http.StatusServiceUnavailable} {
		a := &appShare{c: appCluster{items: appShareItems("shop", "other")}, may: func(user, resource, ns string) bool {
			switch user {
			case "b@x":
				return resource != "jobs"
			case "c@x":
				return ns == "shop"
			}
			return true
		}}
		a.answer = func(w http.ResponseWriter, r *http.Request) bool {
			if r.URL.Path != "/apis/batch/v1/jobs" {
				return false
			}
			writeStatus(w, code, "InternalError", "unable to transform key /registry/jobs/other/secret-name")
			return true
		}
		s, _ := a.service(t)
		if _, err := s.GetApplications(wideCaller("a@x"), nil, false); err == nil || !strings.Contains(err.Error(), "secret-name") {
			t.Errorf("%d, a: %v", code, err)
		}
		if out := appShareRead(t, s, wideCaller("b@x")); !strings.Contains(out, `"shop/web"`) {
			t.Errorf("%d, b: %s", code, out)
		}
		out, err := s.GetApplications(grantCaller("c@x", "shop"), nil, false)
		switch {
		case code == http.StatusInternalServerError:
			if err != nil || len(out.Applications) != 1 {
				t.Errorf("%d, c: %+v %v", code, out, err)
			}
		case err == nil || strings.Contains(err.Error(), "secret-name") || !strings.Contains(err.Error(), "Job") || !strings.Contains(err.Error(), "503"):
			t.Errorf("%d, c: %v", code, err)
		}
	}
}

// The cluster's bundle answers a person of some namespaces unless every one of them has a fresh bundle begun after it.
func TestAppSharedLaterNamespaceBundle(t *testing.T) {
	v := &appView{cb: &clientBundle{}, targets: []string{"shop"}}
	at := time.Now()
	set := func(ns string, started time.Time) {
		v.place(ns).kept = &appBundle{started: started, until: time.Now().Add(time.Hour)}
	}
	set("", at)
	if !v.wholeFirst(v.targets) {
		t.Error("no namespace bundle: the cluster's")
	}
	set("shop", at.Add(-time.Second))
	if !v.wholeFirst(v.targets) {
		t.Error("an older namespace bundle: the cluster's")
	}
	set("shop", at.Add(time.Second))
	if v.wholeFirst(v.targets) {
		t.Error("a later namespace bundle: the namespace's")
	}
}

// T10: which place is read. A cluster of one page is read whole for a person of a few namespaces; of more than a page,
// each namespace; a kind past the cap, each namespace even for eleven.
func TestAppSharedWhichPlaceIsRead(t *testing.T) {
	var eleven []string
	for i := range appNamespaceLists + 1 {
		eleven = append(eleven, fmt.Sprintf("ns-%02d", i))
	}
	limitedTo := func(in []string) func(string, string, string) bool {
		return func(_, _, ns string) bool { return slices.Contains(in, ns) }
	}
	read := func(namespace string, paged bool, grant []string) []string {
		a := &appShare{may: limitedTo(grant), c: appCluster{items: appShareItems(namespace), paged: map[string]bool{"jobs": paged}}}
		s, _ := a.service(t)
		if _, err := s.GetApplications(grantCaller("a@x", grant...), nil, false); err != nil {
			t.Fatal(err)
		}
		return a.lists(overviewCacheUser)
	}
	if got := read("shop", false, []string{"shop"}); !slices.Contains(got, "/apis/apps/v1/deployments") {
		t.Errorf("one page: %v", got)
	}
	if got := read("shop", true, []string{"shop"}); !slices.Contains(got, "/apis/apps/v1/namespaces/shop/deployments") {
		t.Errorf("more than a page: %v", got)
	}
	if got := read("ns-00", true, eleven); !slices.Contains(got, "/apis/batch/v1/jobs") || slices.Contains(got, "/apis/batch/v1/namespaces/ns-00/jobs") {
		t.Errorf("eleven, more than a page: %v", got)
	}
	// known to be of more than a page and no longer fresh: still the cluster's, for more than a few namespaces
	var later atomic.Int64
	appNow = func() time.Time { return time.Now().Add(time.Duration(later.Load())) }
	defer func() { appNow = time.Now }()
	defer appReadsEnd(t)
	again := &appShare{may: limitedTo(eleven), c: appCluster{items: appShareItems("ns-00"), paged: map[string]bool{"jobs": true}}}
	old, _ := again.service(t)
	appShareRead(t, old, grantCaller("a@x", eleven...))
	later.Store(int64(time.Hour))
	appShareRead(t, old, grantCaller("a@x", eleven...))
	if got := again.lists(overviewCacheUser); slices.Contains(got, "/apis/batch/v1/namespaces/ns-00/jobs") {
		t.Errorf("eleven, known to be large: %v", got)
	}
	// past the cap in the cluster, not in the namespaces
	a := &appShare{may: limitedTo(eleven), c: appCluster{items: appShareItems("ns-00")}}
	a.answer = func(w http.ResponseWriter, r *http.Request) bool {
		if r.URL.Path != "/apis/batch/v1/jobs" {
			return false
		}
		writeJSON(w, map[string]interface{}{"metadata": map[string]interface{}{"continue": "more", "remainingItemCount": appObjectCap + 1}, "items": []any{}})
		return true
	}
	s, _ := a.service(t)
	out := appShareRead(t, s, grantCaller("a@x", eleven...))
	if !strings.Contains(out, `"ns-00/web"`) || !slices.Contains(a.lists(overviewCacheUser), "/apis/batch/v1/namespaces/ns-10/jobs") {
		t.Errorf("past the cap: %s", out)
	}
}

// T10: a whole-cluster viewer is told of a kind past the cap; those limited to ten or twelve namespaces are answered.
func TestAppSharedPastTheCapByWhoAsks(t *testing.T) {
	over := map[string]interface{}{"metadata": map[string]interface{}{"continue": "more", "remainingItemCount": appObjectCap + 1}, "items": []any{}}
	for _, n := range []int{0, appNamespaceLists, appNamespaceLists + 2} {
		var grant []string
		for i := range n {
			grant = append(grant, fmt.Sprintf("ns-%02d", i))
		}
		a := &appShare{c: appCluster{items: appShareItems("ns-00")}}
		if n > 0 {
			a.may = func(_, _, ns string) bool { return slices.Contains(grant, ns) }
		}
		a.answer = func(w http.ResponseWriter, r *http.Request) bool {
			if r.URL.Path != "/apis/batch/v1/jobs" {
				return false
			}
			writeJSON(w, over)
			return true
		}
		s, _ := a.service(t)
		ctx := wideCaller("a@x")
		if n > 0 {
			ctx = grantCaller("a@x", grant...)
		}
		_, err := s.GetApplications(ctx, nil, false)
		if n == 0 && !errors.Is(err, ErrTooManyObjects) || n > 0 && err != nil {
			t.Errorf("%d namespaces: %v", n, err)
		}
	}
}

// T10: with the size unknown only the first pages of the cluster are read for a person of a few namespaces; a fresh
// bundle of the cluster answers them; a read of more than a page under way is not waited for.
func TestAppSharedFewNamespacesBesideTheCluster(t *testing.T) {
	grant := func(_, _, ns string) bool { return ns == "shop" }
	paged := func() *appShare {
		return &appShare{may: func(user, resource, ns string) bool { return user != "b@x" || grant(user, resource, ns) },
			c: appCluster{items: appShareItems("shop"), paged: map[string]bool{"jobs": true}}}
	}
	count := func(a *appShare, path string) int {
		return len(slices.DeleteFunc(a.lists(overviewCacheUser), func(p string) bool { return p != path }))
	}
	few := grantCaller("b@x", "shop")

	a := paged()
	s, _ := a.service(t)
	appShareRead(t, s, few)
	if count(a, "/apis/batch/v1/jobs") != 1 || count(a, "/apis/batch/v1/namespaces/shop/jobs") == 0 {
		t.Errorf("size unknown: %v", a.lists(overviewCacheUser))
	}

	a = paged()
	s, _ = a.service(t)
	appShareRead(t, s, wideCaller("a@x"))
	n := len(a.lists(overviewCacheUser))
	appShareRead(t, s, few)
	if got := a.lists(overviewCacheUser); len(got) != n {
		t.Errorf("a fresh cluster bundle: %v", got)
	}

	a = paged()
	held, release := appHold(a, func(r *http.Request) bool {
		return r.URL.Path == "/apis/batch/v1/jobs" && r.URL.Query().Get("continue") != ""
	})
	defer release()
	s, _ = a.service(t)
	done := make(chan error, 1)
	go func() {
		_, err := s.GetApplications(wideCaller("a@x"), nil, false)
		done <- err
	}()
	<-held
	ctx, cancel := context.WithTimeout(few, 10*time.Second)
	defer cancel()
	if _, err := s.GetApplications(ctx, nil, false); err != nil {
		t.Error("waited for the cluster's read:", err)
	}
	release()
	if err := <-done; err != nil {
		t.Fatal(err)
	}
}

// T8: the age is counted from the end of a read, so one that took longer than the age is not read again by the next.
func TestAppSharedAgeFromTheEnd(t *testing.T) {
	var at atomic.Int64
	at.Store(time.Now().UnixNano())
	now := func() time.Time { return time.Unix(0, at.Load()) }
	appNow = now
	defer func() { appNow = time.Now }()
	defer appReadsEnd(t)
	a := &appShare{c: appCluster{items: appShareItems("shop")}}
	a.answer = func(_ http.ResponseWriter, r *http.Request) bool {
		if strings.HasSuffix(r.URL.Path, "/deployments") {
			at.Add(int64(40 * time.Second))
		}
		return false
	}
	s, _ := a.service(t)
	s.appTables.clock = now
	appShareRead(t, s, wideCaller("a@x"))
	n := len(a.lists(overviewCacheUser))
	appShareRead(t, s, wideCaller("b@x"))
	if got := a.lists(overviewCacheUser); len(got) != n {
		t.Errorf("read again: %v", got)
	}
}

// T8's age: in a cluster known to take more than a page a namespace's bundle answers for 30 s, though the namespace is
// one page, also after a read of the cluster with a failed kind; of one page, 5 s. A Refresh reads at once.
func TestAppSharedAge(t *testing.T) {
	at := time.Now()
	var mu sync.Mutex
	appNow = func() time.Time { mu.Lock(); defer mu.Unlock(); return at }
	defer func() { appNow = time.Now }()
	defer appReadsEnd(t)
	after := func(d time.Duration) { mu.Lock(); defer mu.Unlock(); at = at.Add(d) }
	ctx := grantCaller("a@x", "shop")
	for _, mode := range []string{"large", "one page", "jobs fail"} {
		large := mode != "one page"
		a := &appShare{c: appCluster{items: appShareItems("shop")}, may: func(_, _, ns string) bool { return ns == "shop" }}
		if mode == "jobs fail" {
			a.answer = func(w http.ResponseWriter, r *http.Request) bool {
				if r.URL.Path != "/apis/batch/v1/jobs" {
					return false
				}
				writeStatus(w, http.StatusInternalServerError, "InternalError", "no")
				return true
			}
		}
		if mode == "large" {
			a.c.paged = map[string]bool{"jobs": true}
		}
		s, _ := a.service(t)
		asked := func() int { return len(a.lists(overviewCacheUser)) }
		read := func(refresh bool) {
			if _, err := s.GetApplications(ctx, nil, refresh); err != nil {
				t.Fatal(err)
			}
		}
		read(false)
		n := asked()
		if !large {
			after(4 * time.Second)
			read(false)
			if asked() != n {
				t.Errorf("one page: read again within 5 s")
			}
			after(2 * time.Second)
			read(false)
			if asked() == n {
				t.Errorf("one page: not read again after 6 s")
			}
			continue
		}
		for _, d := range []time.Duration{10 * time.Second, 19 * time.Second} {
			after(d)
			read(false)
			if asked() != n {
				t.Errorf("large: read again within 30 s")
			}
		}
		after(2 * time.Second)
		read(false)
		if asked() == n {
			t.Errorf("large: not read again after 31 s")
		}
		n = asked()
		after(10 * time.Second)
		read(true)
		if asked() == n {
			t.Errorf("large: a Refresh did not read")
		}
	}
}

// A read of the cluster with a failed kind keeps the mark that it takes more than a page.
func TestAppSharedFailedReadKeepsTheMark(t *testing.T) {
	p := &appPlace{paged: true}
	p.mu.Lock()
	defer p.mu.Unlock()
	b := &appBundle{failed: map[string]error{"Job": context.DeadlineExceeded}}
	p.keep(b)
	defer p.drop()
	if !p.paged || b.until.Sub(appNow()) <= appFreshFor {
		t.Errorf("paged %v, kept until %v", p.paged, b.until)
	}
}

// T11: one place of each kind is enough, and with no room nothing is kept.
func TestAppSharedPlacesAndRoom(t *testing.T) {
	read, own, view, room := appReadShare, appOwnShare, appViewShare, appRoom
	appReadShare = newClusterShare("t read", limits.NewSlots("t read", 1))
	appOwnShare = newClusterShare("t own", limits.NewSlots("t own", 1))
	appViewShare = newClusterShare("t view", limits.NewSlots("t view", 1))
	appRoom = newKeptBudget(512, 1)
	defer func() { appReadShare, appOwnShare, appViewShare, appRoom = read, own, view, room }()
	defer appReadsEnd(t)
	a := &appShare{refuses: "cronjobs", c: appCluster{items: appShareItems("shop")}}
	a.c.items["pods"] = nil
	s, b := a.service(t, appRunningPod("shop", "nowhere"))
	ctx, cancel := context.WithTimeout(wideCaller("a@x"), 20*time.Second)
	defer cancel()
	var wg sync.WaitGroup
	for range 5 {
		wg.Add(2)
		go func() {
			defer wg.Done()
			if _, err := s.GetApplications(ctx, nil, false); err != nil {
				t.Error(err)
			}
		}()
		go func() {
			defer wg.Done()
			if _, err := s.GetApplicationObjects(ctx, "shop/web", nil, false); err != nil {
				t.Error(err)
			}
		}()
	}
	wg.Wait()
	for range 3 {
		wg.Add(2)
		go func() {
			defer wg.Done()
			if _, err := s.GetAppMembers(ctx, AppMembersQuery{Resource: "deployments"}); err != nil {
				t.Error("list filter:", err)
			}
		}()
		go func() {
			defer wg.Done()
			if _, err := s.podAppMembers(ctx, nil, true); err != nil {
				t.Error("pod picker:", err)
			}
		}()
	}
	wg.Wait()
	p := b.apps.place("")
	p.mu.Lock()
	defer p.mu.Unlock()
	if p.kept != nil || appViewShare.all.InUse() != 0 || appReadShare.all.InUse() != 0 || appOwnShare.all.InUse() != 0 {
		t.Errorf("kept %v, places %d %d %d", p.kept != nil, appReadShare.all.InUse(), appOwnShare.all.InUse(), appViewShare.all.InUse())
	}
}

// T14: a person whose grant is one, ten or eleven namespaces, and whom the cluster lets list everything, is answered
// the same with things outside and without: a few, more than a page, past the cap, a failed list, one Argo CD
// application healthy inside and failing outside.
func TestAppSharedNothingOutsideShows(t *testing.T) {
	over := map[string]interface{}{"metadata": map[string]interface{}{"continue": "more", "remainingItemCount": appObjectCap + 1}, "items": []any{}}
	spanning := func(ns string, available int) string {
		return fmt.Sprintf(`{"metadata":{"namespace":%q,"name":"api","annotations":{"argocd.argoproj.io/tracking-id":"wide:apps/Deployment:%s/api"}},"spec":{"replicas":1},"status":{"availableReplicas":%d,"conditions":[{"type":"Available","status":"%s"}]}}`,
			ns, ns, available, map[int]string{0: "False", 1: "True"}[available])
	}
	for _, n := range []int{1, appNamespaceLists, appNamespaceLists + 1} {
		var grant []string
		for i := range n {
			grant = append(grant, fmt.Sprintf("ns-%02d", i))
		}
		said := func(outside string) (string, string) {
			namespaces := []string{"ns-00"}
			if outside != "" {
				namespaces = append(namespaces, "other")
			}
			items := appShareItems(namespaces...)
			items["deployments"] = append(items["deployments"], spanning("ns-00", 1))
			if outside != "" {
				items["deployments"] = append(items["deployments"], spanning("other", 0))
			}
			a := &appShare{c: appCluster{items: items}}
			if outside == "paged" {
				a.c.paged = map[string]bool{"jobs": true}
			}
			path, code := "", http.StatusOK
			switch outside {
			case "jobs past the cap":
				path = "/apis/batch/v1/jobs"
			case "jobs fail":
				path, code = "/apis/batch/v1/jobs", http.StatusInternalServerError
			case "replicasets past the cap":
				path = "/apis/apps/v1/replicasets"
			}
			a.answer = func(w http.ResponseWriter, r *http.Request) bool {
				if r.URL.Path != path {
					return false
				}
				if code != http.StatusOK {
					writeStatus(w, code, "InternalError", "no")
				} else {
					writeJSON(w, over)
				}
				return true
			}
			pod := appRunningPod("ns-00", "web-ns-00")
			// a pod whose Deployment no name explains, so ReplicaSets are read
			owned := appRunningPod("ns-00", "legacy")
			owned.Name, owned.GenerateName, owned.Labels = "lone", "", nil
			owned.OwnerReferences[0].Name = "legacy"
			s, _ := a.service(t, pod, owned)
			ctx := grantCaller("a@x", grant...)
			list, err := s.GetApplications(ctx, nil, false)
			if err != nil {
				t.Fatalf("%d, %s: %v", n, outside, err)
			}
			i := slices.IndexFunc(list.Applications, func(row *ApplicationRow) bool { return row.Name == "wide" })
			if i < 0 {
				t.Fatalf("%d, %s: rows %+v", n, outside, list.Applications)
			}
			objects, err := s.GetApplicationObjects(ctx, list.Applications[i].Key, nil, false)
			if err != nil {
				t.Fatal(err)
			}
			again, err := s.GetApplications(ctx, nil, true)
			if err != nil {
				t.Fatal(err)
			}
			// the cluster's read was used, so the cutting was
			if !slices.Contains(a.lists(overviewCacheUser), "/apis/apps/v1/deployments") {
				t.Errorf("%d, %s: the cluster was not read", n, outside)
			}
			list.ReadAt, objects.ReadAt, again.ReadAt = "", "", ""
			return answerJSON(t, list) + answerJSON(t, again), answerJSON(t, objects)
		}
		list, screen := said("")
		for _, outside := range []string{"a few", "paged", "jobs past the cap", "jobs fail", "replicasets past the cap"} {
			if got, gotScreen := said(outside); got != list || gotScreen != screen {
				t.Errorf("%d namespaces, outside %s:\n%s\n%s\nwithout:\n%s\n%s", n, outside, got, gotScreen, list, screen)
			}
		}
	}
}

// The application filter's tests again with a kubeast:cache client. A bundle is stale at once, so a test that moves the
// tables' clock reads again as it does without one.
func TestAppFilterWithTheCacheClient(t *testing.T) {
	appCached = true
	fresh := appFreshFor
	appFreshFor = 0
	defer func() { appCached, appFreshFor = false, fresh }()
	defer appReadsEnd(t)
	for name, test := range map[string]func(*testing.T){
		"OwnerMadeAfterTheTable": TestAppFilterOwnerMadeAfterTheTable, "TableLifetime": TestAppFilterTableLifetime,
		"SlowRead": TestAppFilterSlowRead, "TableOfARevokedGrant": TestAppFilterTableOfARevokedGrant,
		"FailedRead": TestAppFilterFailedRead, "OffReadsNothing": TestAppFilterOffReadsNothing, "AtOnce": TestAppFilterAtOnce,
		"OfOwnMarks": TestAppMembersOfOwnMarks, "FollowWhatIsPointedTo": TestAppMembersFollowWhatIsPointedTo,
		"OfAService": TestAppMembersOfAService, "OfAResourceClaim": TestAppMembersOfAResourceClaim,
		"Refusals": TestAppMembersRefusals, "GoneOwnerMadeAgain": TestAppFilterGoneOwnerMadeAgain,
		"GoneDeploymentOfASet": TestAppFilterGoneDeploymentOfASet, "ClaimMadeDuringTheRead": TestAppMembersClaimMadeDuringTheRead,
		"ClaimOfASetMadeAgain": TestAppMembersClaimOfASetMadeAgain, "ClaimOfNoSet": TestAppMembersClaimOfNoSet,
		"ClaimSetsRefused": TestAppMembersClaimSetsRefused, "ClaimSetsFailed": TestAppMembersClaimSetsFailed,
		"SlowRefresh": TestAppFilterSlowRefresh, "FailedRefresh": TestAppFilterFailedRefresh, "SlowFailure": TestAppFilterSlowFailure,
		"UnsettledRoles": TestAppFilterUnsettledRoles, "OfAGroupNotDiscovered": TestAppMembersOfAGroupNotDiscovered,
		"OfAKindNotServed": TestAppMembersOfAKindNotServed, "NoRoomReadsOnce": TestAppFilterNoRoomReadsOnce,
		"OfChosenNamespaces": TestAppMembersOfChosenNamespaces, "ManyOwnersMadeAfterTheTable": TestAppFilterManyOwnersMadeAfterTheTable,
		"AreTheGraphs": TestAppMembersAreTheGraphs, "FromInformers": TestAppMembersFromInformers,
	} {
		t.Run(name, test)
	}
}

// appWithSets adds the ReplicaSets of appRunningPod's Deployments in the namespaces.
func appWithSets(items map[string][]string, namespaces ...string) map[string][]string {
	for _, ns := range namespaces {
		items["replicasets"] = append(items["replicasets"], `{"metadata":{"namespace":"`+ns+`","name":"web-`+ns+`-abc","ownerReferences":[{"apiVersion":"apps/v1","kind":"Deployment","name":"web-`+ns+`","controller":true}]}}`)
	}
	return items
}

// T1, the filter: what a table of the read for everyone says is what one read all as the person says.
func TestAppSharedFilterIsTheCallersOwn(t *testing.T) {
	only := func(deny ...string) func(string, string, string) bool {
		return func(_, resource, ns string) bool {
			return !slices.Contains(deny, resource+"/"+ns) && !slices.Contains(deny, resource)
		}
	}
	for name, may := range map[string]func(string, string, string) bool{
		"everything": nil, "deployments": only("deployments"), "replicasets": only("replicasets"),
		"statefulsets": only("statefulsets"),
		// refused across the cluster too, or the cluster's list answers for pay
		"jobs in one": func(_, resource, ns string) bool { return resource != "jobs" || ns == "shop" },
	} {
		said := func(refuseAll bool) (out []string) {
			a := &appShare{may: may, c: appCluster{items: appWithSets(appShareItems("shop", "pay"), "shop", "pay")}}
			if refuseAll {
				a.answer = func(w http.ResponseWriter, r *http.Request) bool {
					if r.Header.Get(auth.HeaderImpersonateUser) != overviewCacheUser {
						return false
					}
					writeStatus(w, http.StatusForbidden, "Forbidden", "no")
					return true
				}
			}
			s, _ := a.service(t, appRunningPod("shop", "web-shop"), appRunningPod("pay", "web-pay"))
			ctx := wideCaller("a@x")
			for _, app := range []string{"shop/web", "pay/web", appKeyNone, appKeyNotRead} {
				out = append(out, fmt.Sprintf("pods of %s: %d", app, appPodsOf(t, s, ctx, app).Total))
			}
			for _, resource := range []string{"deployments", "statefulsets", "jobs", "persistentvolumeclaims"} {
				got, err := s.GetAppMembers(ctx, AppMembersQuery{Resource: resource})
				if err != nil {
					out = append(out, resource+": "+err.Error())
					continue
				}
				got.ReadAt = ""
				raw, err := json.Marshal(got)
				if err != nil {
					t.Fatal(err)
				}
				out = append(out, resource+": "+string(raw))
			}
			for _, ns := range []string{"pay", "shop"} {
				for _, resource := range []string{"deployments", "jobs", "persistentvolumeclaims"} {
					got, err := s.GetAppMembers(ctx, AppMembersQuery{Resource: resource, Namespaces: []string{ns}})
					if err != nil {
						out = append(out, ns+" "+resource+": "+err.Error())
						continue
					}
					got.ReadAt = ""
					raw, err := json.Marshal(got)
					if err != nil {
						t.Fatal(err)
					}
					out = append(out, ns+" "+resource+": "+string(raw))
				}
				list := appShareRead(t, s, ctx, ns)
				out = append(out, ns+": "+list)
				if name == "jobs in one" && strings.Contains(list, `"Job":1`) != (ns == "shop") {
					t.Errorf("Jobs chosen in %s: %s", ns, list)
				}
			}
			return out
		}
		if shared, own := said(false), said(true); !slices.Equal(shared, own) {
			t.Errorf("%s:\n%s\nas the person:\n%s", name, strings.Join(shared, "\n"), strings.Join(own, "\n"))
		}
	}
}

// T12: people whose reviews, limits or cluster differ do not share a table.
func TestAppSharedTablesApart(t *testing.T) {
	a := &appShare{c: appCluster{items: appShareItems("pay")}, may: func(user, resource, ns string) bool {
		return (user != "a@x" || ns != "hr") && (user != "d@x" || resource != "deployments")
	}}
	s, _ := a.service(t)
	other := &appShare{c: appCluster{items: appShareItems("pay")}}
	s.pool().Add("other", other.bundle(t, "other", readyInformers(t)))
	key := func(ctx context.Context, namespace string) string {
		_, key, err := s.appTableFor(ctx, namespace, false)
		if err != nil {
			t.Fatal(err)
		}
		return key
	}
	keys := map[string]bool{
		key(grantCaller("a@x", "pay", "hr"), ""):               true,
		key(grantCaller("b@x", "pay"), ""):                     true,
		key(grantCaller("b@x", "pay"), "pay"):                  true,
		key(wideCaller("c@x"), "pay"):                          true,
		key(cluster.WithID(wideCaller("c@x"), "other"), "pay"): true,
		key(wideCaller("c@x"), ""):                             true,
		key(wideCaller("d@x"), ""):                             true,
	}
	if len(keys) != 7 {
		t.Errorf("%d tables: %v", len(keys), slices.Sorted(maps.Keys(keys)))
	}
}

// T13: a hundred people of the same rights have one table, and one person's refresh answers only that person.
func TestAppSharedOneTableForACrowd(t *testing.T) {
	var mu sync.Mutex
	var held chan struct{}
	a := &appShare{c: appCluster{items: appShareItems("shop")}}
	a.answer = func(_ http.ResponseWriter, r *http.Request) bool {
		mu.Lock()
		wait := held
		mu.Unlock()
		if wait != nil && strings.HasSuffix(r.URL.Path, "/deployments") {
			<-wait
		}
		return false
	}
	s, _ := a.service(t)
	ids := map[uint64]bool{}
	var wg sync.WaitGroup
	for i := range 100 {
		wg.Add(1)
		go func() {
			defer wg.Done()
			table, _, err := s.appTableFor(wideCaller(fmt.Sprintf("u%d@x", i)), "", false)
			if err != nil {
				t.Error(err)
				return
			}
			mu.Lock()
			defer mu.Unlock()
			ids[table.id] = true
		}()
	}
	wg.Wait()
	if len(ids) != 1 {
		t.Fatalf("%d tables", len(ids))
	}
	open := make(chan struct{})
	mu.Lock()
	held = open
	mu.Unlock()
	s.appTables.wait = 100 * time.Millisecond
	if _, _, err := s.appTableFor(wideCaller("u0@x"), "", true); !errors.Is(err, ErrAppsReading) {
		t.Errorf("who pressed refresh: %v", err)
	}
	if table, _, err := s.appTableFor(wideCaller("u1@x"), "", false); err != nil || !ids[table.id] {
		t.Errorf("another: %v", err)
	}
	close(open)
	appReadsEnd(t) // the read the press started ends before the next test sets its hooks
}

// T15: a ReplicaSet refused to a table's readers is not read by name for them.
func TestAppSharedNoNameReadPastTheReviews(t *testing.T) {
	a := &appShare{c: appCluster{items: appShareItems("shop")}, may: func(_, resource, _ string) bool { return resource != "replicasets" }}
	a.c.items["replicasets"] = []string{appJSON("shop", "tool", "")}
	s, _ := a.service(t)
	ctx := wideCaller("a@x")
	table, _, err := s.appTableFor(ctx, "", false)
	if err != nil {
		t.Fatal(err)
	}
	if table.read("ReplicaSet", "shop") {
		t.Error("the table says refused ReplicaSets were read")
	}
	owner := gitops.Owner{Group: "apps", Kind: "ReplicaSet", Namespace: "shop", Name: "tool"}
	next := s.fetchAppOwners(ctx, table, []gitops.Owner{owner})
	if _, answer, held := next.lookup(owner); !held || answer != appNotRead {
		t.Errorf("answer %v, held %v", answer, held)
	}
	for _, path := range a.lists(overviewCacheUser) {
		if strings.Contains(path, "replicasets") {
			t.Errorf("kubeast:cache asked %s", path)
		}
	}
}

// T15: the claims of the StatefulSets are not read where they are refused.
func TestAppSharedNoClaimReadPastTheReviews(t *testing.T) {
	a := &appShare{c: appCluster{items: appShareItems("shop", "pay")},
		may: func(_, resource, ns string) bool { return resource != "statefulsets" || ns == "pay" }}
	a.c.items["persistentvolumeclaims"] = []string{`{"metadata":{"namespace":"pay","name":"data-db-pay-0","creationTimestamp":"2026-01-01T00:00:00Z"}}`}
	s, _ := a.service(t)
	if _, err := s.GetAppMembers(grantCaller("a@x", "shop", "pay"), AppMembersQuery{Resource: "persistentvolumeclaims"}); err != nil {
		t.Fatal(err)
	}
	got := a.lists(overviewCacheUser)
	if !slices.Contains(got, "/apis/apps/v1/namespaces/pay/statefulsets") || slices.Contains(got, "/apis/apps/v1/namespaces/shop/statefulsets") {
		t.Errorf("kubeast:cache asked %v", got)
	}
}

// T16: rights that change while a table is read change no one else's table, and a second change asks to try later.
func TestAppSharedRightsChangedDuringATableRead(t *testing.T) {
	fresh := appFreshFor
	appFreshFor = 0
	defer func() { appFreshFor = fresh }()
	defer appReadsEnd(t)
	var mu sync.Mutex
	granted, flipping, once := false, false, false
	a := &appShare{c: appCluster{items: appWithSets(appShareItems("shop"), "shop")}, may: func(user, resource, _ string) bool {
		mu.Lock()
		defer mu.Unlock()
		return resource != "deployments" || user == "a@x" && granted
	}}
	s, _ := a.service(t, appRunningPod("shop", "web-shop"))
	a.answer = func(_ http.ResponseWriter, r *http.Request) bool {
		if !strings.HasSuffix(r.URL.Path, "/jobs") {
			return false
		}
		mu.Lock()
		if flipping || !once {
			granted, once = !granted, true
			s.accessAnswers.clear()
		}
		mu.Unlock()
		return false
	}
	ask := func(user string) (*AppMembers, error) { return s.podAppMembers(wideCaller(user), nil, false) }
	if got, err := ask("a@x"); err != nil || got.NotRead != 0 {
		t.Errorf("a, granted during the read: %+v %v", got, err)
	}
	if got, err := ask("b@x"); err != nil || got.NotRead != 1 {
		t.Errorf("b: %+v %v", got, err)
	}
	mu.Lock()
	flipping = true
	mu.Unlock()
	if _, err := s.podAppMembers(wideCaller("a@x"), nil, true); !errors.Is(err, ErrAppsReading) {
		t.Errorf("two changes: %v", err)
	}
	mu.Lock()
	flipping = false
	mu.Unlock()
	if _, err := ask("a@x"); err != nil {
		t.Errorf("after: %v", err)
	}
}

// appCacheThrough gives b a kubeast:cache client of a's server whose requests go through wrap.
func appCacheThrough(t *testing.T, a *appShare, b *clientBundle, wrap func(http.RoundTripper) http.RoundTripper) {
	t.Helper()
	srv := httptest.NewServer(http.HandlerFunc(a.serve))
	t.Cleanup(srv.Close)
	b.cacheClient = kubernetes.NewForConfigOrDie(&rest.Config{Host: srv.URL, QPS: -1,
		Impersonate: rest.ImpersonationConfig{UserName: overviewCacheUser}, WrapTransport: wrap})
}

type appTransport func(*http.Request) (*http.Response, error)

func (f appTransport) RoundTrip(r *http.Request) (*http.Response, error) { return f(r) }

// T12: an owner read by name for one cluster's table goes into no other cluster's.
func TestAppSharedNameReadStaysInItsCluster(t *testing.T) {
	first := &appShare{c: appCluster{items: appShareItems("shop")}}
	second := &appShare{c: appCluster{items: appShareItems("shop")}}
	s, _ := first.service(t)
	s.pool().Add("other", second.bundle(t, "other", readyInformers(t)))
	here, there := wideCaller("a@x"), cluster.WithID(wideCaller("a@x"), "other")
	table, key, err := s.appTableFor(here, "", false)
	if err != nil {
		t.Fatal(err)
	}
	if _, _, err := s.appTableFor(there, "", false); err != nil {
		t.Fatal(err)
	}
	late := func(app string) string {
		return `{"metadata":{"namespace":"shop","name":"late","labels":{"app.kubernetes.io/name":"` + app + `"}}}`
	}
	appSetItems(&first.c, "deployments", late("alpha"))
	appSetItems(&second.c, "deployments", late("beta"))
	owner := gitops.Owner{Group: "apps", Kind: "Deployment", Namespace: "shop", Name: "late"}
	s.appTables.replace(key, table, s.fetchAppOwners(here, table, []gitops.Owner{owner}))
	mine, _ := s.peekAppTable(here, "")
	if mine == nil {
		t.Fatal("the first cluster's table is gone")
	}
	if app, answer, held := mine.lookup(owner); !held || answer != appFound || app.Key != "shop/alpha" {
		t.Errorf("here: %+v %v %v", app, answer, held)
	}
	theirs, _ := s.peekAppTable(there, "")
	if theirs == nil {
		t.Fatal("the other cluster's table is gone")
	}
	if app, _, held := theirs.lookup(owner); held {
		t.Errorf("the other cluster's table holds %+v", app)
	}
}

// T5, the filter: what was taken away after a table was made is not in the next answer.
func TestAppSharedTableRightsTakenAwayAfterARead(t *testing.T) {
	var mu sync.Mutex
	open := true
	a := &appShare{c: appCluster{items: appWithSets(appShareItems("shop"), "shop")}, may: func(_, resource, _ string) bool {
		mu.Lock()
		defer mu.Unlock()
		return open || resource != "deployments"
	}}
	s, _ := a.service(t, appRunningPod("shop", "web-shop"))
	if got, err := s.podAppMembers(wideCaller("a@x"), nil, false); err != nil || got.NotRead != 0 || len(got.Apps) != 1 {
		t.Fatalf("%+v %v", got, err)
	}
	mu.Lock()
	open = false
	mu.Unlock()
	s.accessAnswers.clear()
	if got, err := s.podAppMembers(wideCaller("a@x"), nil, false); err != nil || got.NotRead != 1 || len(got.Apps) != 0 {
		t.Errorf("%+v %v", got, err)
	}
}

// T6: taken away while the ReplicaSets or the detail's other kinds are read, it is not in that answer.
func TestAppSharedRightsTakenAwayDuringLaterReads(t *testing.T) {
	for name, during := range map[string]string{"replicasets": "/replicasets", "detail kinds": "/configmaps"} {
		var mu sync.Mutex
		open, hit := true, false
		a := &appShare{c: appCluster{items: appShareItems("shop")}, may: func(_, resource, _ string) bool {
			mu.Lock()
			defer mu.Unlock()
			return open || resource != "statefulsets"
		}}
		s, _ := a.service(t, appRunningPod("shop", "lone"))
		a.answer = func(_ http.ResponseWriter, r *http.Request) bool {
			if strings.HasSuffix(r.URL.Path, during) {
				mu.Lock()
				open, hit = false, true
				mu.Unlock()
				s.accessAnswers.clear()
			}
			return false
		}
		var out any
		var err error
		if during == "/configmaps" {
			out, err = s.GetApplicationObjects(wideCaller("a@x"), "shop/web", nil, false)
		} else {
			out, err = s.GetApplications(wideCaller("a@x"), nil, false)
		}
		if err != nil {
			t.Fatalf("%s: %v", name, err)
		}
		raw, err := json.Marshal(out)
		if err != nil {
			t.Fatal(err)
		}
		if !hit || strings.Contains(string(raw), "db-shop") || strings.Contains(string(raw), `"StatefulSet":1`) {
			t.Errorf("%s (read %v): %s", name, hit, raw)
		}
	}
}

// T9: a kind that does not answer in time, or whose read panics, fails only who may list it.
func TestAppSharedKindThatHangsOrPanics(t *testing.T) {
	room := appRoom
	appRoom = newKeptBudget(512, 64<<20)
	defer func() { appRoom = room }()
	defer appReadsEnd(t)
	for name, jobs := range map[string]func(http.RoundTripper) http.RoundTripper{
		"no answer in time": func(rt http.RoundTripper) http.RoundTripper {
			return newReadWait(appTransport(func(r *http.Request) (*http.Response, error) {
				if r.URL.Path == "/apis/batch/v1/jobs" {
					<-r.Context().Done()
					return nil, r.Context().Err()
				}
				return rt.RoundTrip(r)
			}), "default", "", 200*time.Millisecond)
		},
		"a panic": func(rt http.RoundTripper) http.RoundTripper {
			return appTransport(func(r *http.Request) (*http.Response, error) {
				if r.URL.Path == "/apis/batch/v1/jobs" {
					panic("jobs")
				}
				return rt.RoundTrip(r)
			})
		},
	} {
		a := &appShare{c: appCluster{items: appShareItems("shop")},
			may: func(user, resource, _ string) bool { return user != "b@x" || resource != "jobs" }}
		if name == "no answer in time" {
			a.c.paged = map[string]bool{"deployments": true}
		}
		s, b := a.service(t)
		appCacheThrough(t, a, b, jobs)
		if _, err := s.GetApplications(wideCaller("a@x"), nil, false); err == nil {
			t.Errorf("%s: who may list Jobs got an answer", name)
		}
		out := appShareRead(t, s, wideCaller("b@x"))
		for _, kind := range []string{`"Deployment":1`, `"StatefulSet":1`, `"pvcs":1`} {
			if !strings.Contains(out, kind) {
				t.Errorf("%s: no %s in %s", name, kind, out)
			}
		}
		if n := appLargeRead.InUse(); n != 0 {
			t.Errorf("%s: %d large reads held", name, n)
		}
		b.apps.mu.Lock()
		places := slices.Collect(maps.Values(b.apps.places))
		b.apps.mu.Unlock()
		for _, p := range places {
			p.mu.Lock()
			p.drop()
			p.mu.Unlock()
		}
		if got := appRoom.bytes.Load(); got != 0 {
			t.Errorf("%s: %d bytes left", name, got)
		}
	}
}

// T9, the breaker: the request's record says what the read made apart from it got.
func TestAppSharedReadIsToldToTheBreaker(t *testing.T) {
	for _, unreached := range []bool{false, true} {
		a := &appShare{c: appCluster{items: appShareItems("shop")}}
		s, b := a.service(t)
		appCacheThrough(t, a, b, func(rt http.RoundTripper) http.RoundTripper {
			if unreached {
				rt = appTransport(func(*http.Request) (*http.Response, error) {
					return nil, &net.OpError{Op: "dial", Net: "tcp", Err: errors.New("connection refused")}
				})
			}
			return answerNotice{base: rt, id: "default"}
		})
		answered := false
		ctx, calls := WithClusterCalls(wideCaller("a@x"), "default", func() { answered = true })
		_, err := s.GetApplications(ctx, nil, false)
		if (err != nil) != unreached || answered == unreached || calls.unreached.Load() != unreached {
			t.Errorf("unreached %v: err %v, answered %v, noted unreached %v", unreached, err, answered, calls.unreached.Load())
		}
		// answered by the read kept, the next request has asked the cluster nothing
		again := false
		ctx, calls = WithClusterCalls(wideCaller("a@x"), "default", func() { again = true })
		_, err = s.GetApplications(ctx, nil, false)
		if (err != nil) != unreached || again || calls.unreached.Load() {
			t.Errorf("kept, unreached %v: err %v, answered %v, noted unreached %v", unreached, err, again, calls.unreached.Load())
		}
	}
}

// Many people at once hold no more cuts than there are places of the views, also where ReplicaSets have to be read.
func TestAppSharedCutsHeldAtOnce(t *testing.T) {
	var mu sync.Mutex
	held, most := 0, 0
	waits, left := 0, 0
	appCutSeen = func(delta int, v *appView) {
		mu.Lock()
		held += delta
		most = max(most, held)
		// a cut made again after ReplicaSets were waited for finds nothing of the one before it
		if delta > 0 && v.setsRead {
			n := len(v.made.deployments)
			if v.watched() {
				n += len(v.made.groups) + len(v.made.owning)
			}
			waits, left = waits+1, max(left, n)
		}
		mu.Unlock()
		if delta > 0 {
			time.Sleep(5 * time.Millisecond)
		}
	}
	defer func() { appCutSeen = nil }()
	defer appReadsEnd(t)
	a := &appShare{c: appCluster{items: appShareItems("shop")}}
	s, _ := a.service(t, appRunningPod("shop", "lone"))
	var wg sync.WaitGroup
	for i := range 30 {
		wg.Add(1)
		go func() {
			defer wg.Done()
			if _, err := s.GetApplications(wideCaller(fmt.Sprintf("u%d@x", i)), nil, false); err != nil {
				t.Error(err)
			}
		}()
	}
	wg.Wait()
	mu.Lock()
	defer mu.Unlock()
	// three places of the views, since large cuts went from one at a time to two
	if most > 3 || held != 0 {
		t.Errorf("%d cuts at once, %d left", most, held)
	}
	if waits == 0 || left != 0 {
		t.Errorf("ReplicaSets waited for %d times, holding up to %d of a cut", waits, left)
	}
}

// T9: ten namespaces of a cluster that does not answer are waited for once.
func TestAppSharedNamespacesAreReadSideBySide(t *testing.T) {
	var grant []string
	for i := range 10 {
		grant = append(grant, fmt.Sprintf("ns-%02d", i))
	}
	a := &appShare{c: appCluster{items: appShareItems(grant...)}}
	s, b := a.service(t)
	p := b.apps.place("")
	p.mu.Lock()
	p.paged = true
	p.mu.Unlock()
	appCacheThrough(t, a, b, func(rt http.RoundTripper) http.RoundTripper {
		return newReadWait(appTransport(func(r *http.Request) (*http.Response, error) {
			if strings.HasSuffix(r.URL.Path, "/jobs") {
				<-r.Context().Done()
				return nil, r.Context().Err()
			}
			return rt.RoundTrip(r)
		}), "default", "", 500*time.Millisecond)
	})
	began := time.Now()
	if _, err := s.GetApplications(grantCaller("a@x", grant...), nil, false); err == nil {
		t.Error("no error")
	}
	if took := time.Since(began); took > 1500*time.Millisecond {
		t.Errorf("took %v", took)
	}
}

// A bundle read before the informers were ready has no pod rows: once they are, it is not put beside their pods.
func TestAppSharedBundleBeforeTheInformers(t *testing.T) {
	fc := fake.NewSimpleClientset()
	open := make(chan struct{})
	var once sync.Once
	release := func() { once.Do(func() { close(open) }) }
	fc.PrependReactor("list", "*", func(k8stesting.Action) (bool, k8sruntime.Object, error) {
		<-open
		return false, nil, nil
	})
	ci := newClusterInformers(fc, time.Hour, nil)
	t.Cleanup(ci.stopNow)
	t.Cleanup(release)
	// of more than a page, so that it is still kept when the request that waited for the informers has answered
	a := &appShare{c: appCluster{items: appShareItems("shop"), paged: map[string]bool{"jobs": true}}}
	s := appPlainService()
	b := a.bundle(t, "default", ci)
	s.defaultBundle.Store(b)
	appShareRead(t, s, wideCaller("a@x"))
	p := b.apps.place("")
	p.mu.Lock()
	kept := p.kept
	p.mu.Unlock()
	if kept == nil || kept.watched {
		t.Fatalf("kept %v", kept)
	}
	release()
	if !ci.waitSynced(context.Background(), 5*time.Second) {
		t.Fatal("informers did not sync")
	}
	read := func() int {
		n := 0
		for _, path := range a.lists(overviewCacheUser) {
			if path == "/apis/apps/v1/deployments" {
				n++
			}
		}
		return n
	}
	before := read()
	appShareRead(t, s, wideCaller("b@x"))
	if n := read() - before; n != 1 {
		t.Errorf("read %d times after the informers", n)
	}
}

// What the watch took away while a request stood in line for the views is not in its answer.
func TestAppSharedRightsDroppedBeforeTheCut(t *testing.T) {
	a := &appShare{c: appCluster{items: appShareItems("shop")}}
	s, b := a.service(t)
	ctx := wideCaller("a@x")
	var gives []func()
	for range appViewShare.all.Cap() {
		give, err := appViewShare.all.Take(context.Background())
		if err != nil {
			t.Fatal(err)
		}
		gives = append(gives, give)
	}
	release := sync.OnceFunc(func() {
		for _, give := range gives {
			give()
		}
	})
	defer release()
	done := make(chan error, 1)
	go func() {
		_, err := s.GetApplications(ctx, nil, false)
		done <- err
	}()
	appWaiting(t, 1, []string{".(*appView).takeView", ".(*clusterShare).take"})
	s.accessAnswers.drops = map[string]*dropLog{clusterKey(ctx, b): {lost: s.GrantsGeneration(ctx) + 1}}
	release()
	if err := <-done; !apierrors.IsServiceUnavailable(err) {
		t.Errorf("err = %v", err)
	}
}

// The namespace an application's key adds is not one of the ten a few namespaces are read by themselves up to.
func TestAppSharedAddedNamespaceIsNotCounted(t *testing.T) {
	var all []string
	for i := range 11 {
		all = append(all, fmt.Sprintf("ns-%02d", i))
	}
	a := &appShare{c: appCluster{items: appShareItems(all...)}}
	s, b := a.service(t)
	p := b.apps.place("")
	p.mu.Lock()
	p.paged = true
	p.mu.Unlock()
	if _, err := s.GetApplicationObjects(wideCaller("a@x"), "ns-10/web", all[:10], false); err != nil {
		t.Fatal(err)
	}
	if got := a.lists(overviewCacheUser); slices.Contains(got, "/apis/apps/v1/deployments") {
		t.Errorf("the cluster was read: %v", got)
	}
}

// Labels whose values hold the marks between a key and a value are not the labels of another object.
func TestAppSharedLabelValuesAreTheirOwn(t *testing.T) {
	const partOf, instance = "app.kubernetes.io/part-of", "app.kubernetes.io/instance"
	r := &appRead{labels: []string{partOf, instance}, labelMaps: map[string]map[string]string{}}
	one := r.appLabels(map[string]string{partOf: "shop\x1e" + instance + "\x1fweb"})
	two := r.appLabels(map[string]string{partOf: "shop", instance: "web"})
	if len(one) != 1 || len(two) != 2 || two[partOf] != "shop" || two[instance] != "web" {
		t.Errorf("%q and %q", one, two)
	}
}
