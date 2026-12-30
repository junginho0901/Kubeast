package k8s

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"

	authorizationv1 "k8s.io/api/authorization/v1"
	corev1 "k8s.io/api/core/v1"
	apierrors "k8s.io/apimachinery/pkg/api/errors"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/client-go/kubernetes"
	"k8s.io/client-go/rest"

	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/cache"
	"github.com/junginho0901/kubeast/services/pkg/auth"
	"github.com/junginho0901/kubeast/services/pkg/cluster"
)

func appAs(user string) context.Context {
	return auth.WithPayload(context.Background(), auth.TokenPayload{UserID: user, Email: user + "@example.com"})
}

const appLatePod = `{"metadata":{"namespace":"shop","name":"late-abc-1","generateName":"late-abc-","labels":{"pod-template-hash":"abc"},"ownerReferences":[{"apiVersion":"apps/v1","kind":"ReplicaSet","name":"late-abc","controller":true}]},"status":{"phase":"Running"}}`

func appPodsOf(t *testing.T, s *Service, ctx context.Context, app string) *PodPage {
	t.Helper()
	raw, err := s.GetPodPageJSON(ctx, PodPageQuery{Limit: 50, App: app})
	if err != nil {
		t.Fatal(err)
	}
	var page PodPage
	if err := json.Unmarshal(raw, &page); err != nil {
		t.Fatal(err)
	}
	return &page
}

// Two people who see the same pods but not the same workloads each make their first table and read one application's
// pods at one moment: each gets their own answer. It fails when the table's number is not in the share key, and when
// numbers start at one for each person.
func TestAppFilterSharedPodsAreOneTables(t *testing.T) {
	const a, b = "a@example.com", "b@example.com"
	all := rbac(map[string][]string{a: {""}, b: {""}})
	api := &clusterAPI{review: func(user string, ra authorizationv1.ResourceAttributes) bool {
		return all(user, ra) && !(user == b && ra.Resource == "deployments")
	}}
	apps := &appCluster{items: map[string][]string{
		"deployments": {appDeploymentJSON("shop", "web")},
		"replicasets": {`{"metadata":{"namespace":"shop","name":"web-abc","ownerReferences":[{"apiVersion":"apps/v1","kind":"Deployment","name":"web","controller":true}]}}`},
	}}
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch {
		case r.URL.Path == "/apis/apps/v1/deployments" && r.Header.Get(auth.HeaderImpersonateUser) == b:
			writeStatus(w, http.StatusForbidden, "Forbidden", "deployments are forbidden")
		case strings.HasPrefix(r.URL.Path, "/apis/apps/") || strings.HasPrefix(r.URL.Path, "/apis/batch/"):
			apps.serve(w, r)
		default:
			api.serve(w, r)
		}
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
	pod := overviewPod("shop", "web-abc-1", corev1.PodRunning)
	pod.GenerateName, pod.Labels = "web-abc-", map[string]string{"pod-template-hash": "abc"}
	controller := true
	pod.OwnerReferences = []metav1.OwnerReference{{APIVersion: "apps/v1", Kind: "ReplicaSet", Name: "web-abc", Controller: &controller}}
	bundle := &clientBundle{clientset: cs, authz: cs.AuthorizationV1(), cacheClient: cacheClient, id: "default", inf: readyInformers(t, pod)}
	s := &Service{cache: cache.New("", 0, 0, ""),
		apiResourcesCache: map[cluster.ID][]metav1.APIResourceList{"default": {{GroupVersion: "v1"}}},
		apiResourcesAt:    map[cluster.ID]time.Time{"default": time.Now()},
		apiResourcesRead:  map[cluster.ID]time.Time{"default": time.Now()}}
	s.defaultBundle.Store(bundle)

	ask := func(user string) *asking {
		return askNow(func() string {
			return said(s.GetPodPageJSON(wideCaller(user), PodPageQuery{Limit: 50, App: "shop/web"}))
		})
	}
	g := watchBuilds(t, s, &buildGate{step: "place", hold: func(nth, _ int) bool { return nth == 1 }})
	first := ask(a)
	waitFor(t, "the first build is held", func() bool { return g.held() == 1 })
	var key string
	g.mu.Lock()
	for k := range g.counts["place"] {
		key = k
	}
	g.mu.Unlock()
	second := ask(b)
	waitFor(t, "the second is answered or waits", func() bool { return second.finished() || bundle.inf.answers.page.Waiting(key) == 1 })
	// a asks again while b waits: were their reads one, the answer b's read makes would be a's too
	before := bundle.inf.answers.page.Waiting(key)
	third := ask(a)
	waitFor(t, "the third is answered or waits", func() bool { return third.finished() || bundle.inf.answers.page.Waiting(key) == before+1 })
	g.open()
	var mine, theirs, again PodPage
	// a slice, not a map by the answer: a's two answers are the same bytes
	for i, raw := range []string{first.wait(t), second.wait(t), third.wait(t)} {
		if err := json.Unmarshal([]byte(raw), []*PodPage{&mine, &theirs, &again}[i]); err != nil {
			t.Fatalf("%v: %s", err, raw)
		}
	}
	if mine.Total != 1 || theirs.Total != 0 || again.Total != 1 {
		t.Errorf("a sees %d pods of shop/web and then %d, want 1; b, who may not list Deployments, %d, want 0",
			mine.Total, again.Total, theirs.Total)
	}
	if mine.Revision == theirs.Revision {
		t.Errorf("both answers have the revision %q", mine.Revision)
	}
}

// A pod of a Deployment made after the table is Not read, never of no application, and its owner is read by name once.
func TestAppFilterOwnerMadeAfterTheTable(t *testing.T) {
	c := &appCluster{items: map[string][]string{"deployments": {appDeploymentJSON("shop", "web")}}}
	s := appService(t, c)
	ctx := appAs("a")
	appPodsOf(t, s, ctx, "shop/web")
	c.mu.Lock()
	c.items["deployments"] = append(c.items["deployments"], appDeploymentJSON("shop", "late"))
	c.items["pods"] = []string{appLatePod}
	c.mu.Unlock()
	if got := appPodsOf(t, s, ctx, appKeyNone); got.Total != 0 {
		t.Fatalf("no application: %+v", got.Items)
	}
	for range 200 {
		if appPodsOf(t, s, ctx, "shop/web").Total == 1 {
			break
		}
		time.Sleep(10 * time.Millisecond)
	}
	got := appPodsOf(t, s, ctx, "shop/web")
	if got.Total != 1 || got.Stats.Total != 1 || got.Filters.App != "shop/web" {
		t.Fatalf("%+v", got)
	}
	// the list once for the table, then the one by name
	if n := appAsked(c, "deployments"); n != 1 {
		t.Errorf("deployments listed %d times", n)
	}
	if n := appAsked(c, "late"); n != 1 {
		t.Errorf("late read %d times", n)
	}
}

// A table in use is not dropped for another; past ten minutes it answers while it is read again, past twenty it does not.
func TestAppFilterTableLifetime(t *testing.T) {
	c := &appCluster{items: map[string][]string{"deployments": {appDeploymentJSON("shop", "web")}}}
	s := appService(t, c)
	now := time.Now()
	var mu sync.Mutex
	s.appTables.max = 1
	s.appTables.clock = func() time.Time { mu.Lock(); defer mu.Unlock(); return now }
	advance := func(d time.Duration) { mu.Lock(); defer mu.Unlock(); now = now.Add(d) }

	first, _, err := s.appTableFor(appAs("a"), "", false)
	if err != nil {
		t.Fatal(err)
	}
	if _, _, err := s.appTableFor(limitedTo([]string{"shop"}), "", false); !errors.Is(err, ErrAppsBusy) {
		t.Fatalf("err %v", err)
	}
	if n := appAsked(c, "deployments"); n != 1 {
		t.Fatalf("read %d times", n)
	}
	advance(11 * time.Minute)
	if got, _, err := s.appTableFor(appAs("a"), "", false); err != nil || got.id != first.id {
		t.Fatalf("%v %v", got, err)
	}
	for range 200 {
		if appAsked(c, "deployments") == 2 {
			break
		}
		time.Sleep(10 * time.Millisecond)
	}
	advance(21 * time.Minute)
	if got, _, err := s.appTableFor(appAs("a"), "", false); err != nil || got.id == first.id {
		t.Fatalf("%v %v", got, err)
	}
	advance(2 * time.Minute)
	if _, _, err := s.appTableFor(limitedTo([]string{"shop"}), "", false); err != nil {
		t.Fatalf("the old table is dropped for another: %v", err)
	}
}

// A read outlives the request that began it, and the wait ends with "reading".
func TestAppFilterSlowRead(t *testing.T) {
	c := &appCluster{items: map[string][]string{"deployments": {appDeploymentJSON("shop", "web")}}}
	open := make(chan struct{})
	c.hold = func(path string) {
		if strings.HasSuffix(path, "/deployments") {
			<-open
		}
	}
	s := appService(t, c)
	s.appTables.wait = 20 * time.Millisecond
	ctx, cancel := context.WithCancel(appAs("a"))
	if _, _, err := s.appTableFor(ctx, "", false); !errors.Is(err, ErrAppsReading) {
		t.Fatalf("err %v", err)
	}
	cancel()
	s.appTables.wait = 5 * time.Second
	close(open)
	if _, _, err := s.appTableFor(appAs("a"), "", false); err != nil {
		t.Fatal(err)
	}
	if n := appAsked(c, "deployments"); n != 1 {
		t.Errorf("read %d times", n)
	}
}

// A grant taken away drops the person's table.
func TestAppFilterTableOfARevokedGrant(t *testing.T) {
	s := appService(t, &appCluster{})
	ctx := appAs("a")
	first, _, err := s.appTableFor(ctx, "", false)
	if err != nil {
		t.Fatal(err)
	}
	s.accessAnswers.drops = map[string]*dropLog{clusterKey(ctx, s.defaultBundle.Load()): {lost: first.gen + 1}}
	if got, _ := s.peekAppTable(ctx, ""); got != nil {
		t.Error("the table is still held")
	}
}

// A failed read is answered again for a minute without asking the cluster; Refresh asks once.
func TestAppFilterFailedRead(t *testing.T) {
	c := &appCluster{broken: map[string]bool{"deployments": true}}
	s := appService(t, c)
	for range 3 {
		if _, _, err := s.appTableFor(appAs("a"), "", false); err == nil {
			t.Fatal("no error")
		}
	}
	before := appAsked(c, "deployments")
	if _, _, err := s.appTableFor(appAs("a"), "", true); err == nil {
		t.Fatal("no error")
	}
	if after := appAsked(c, "deployments"); before != 1 || after != 2 {
		t.Errorf("read %d then %d times", before, after)
	}
}

// Without app= nothing more is read and the answer says nothing of applications.
func TestAppFilterOffReadsNothing(t *testing.T) {
	c := &appCluster{items: map[string][]string{"deployments": {appDeploymentJSON("shop", "web")}, "pods": {appLatePod}}}
	s := appService(t, c)
	raw, err := s.GetPodPageJSON(appAs("a"), PodPageQuery{Limit: 50})
	if err != nil {
		t.Fatal(err)
	}
	if strings.Contains(string(raw), `"app"`) || appAsked(c, "deployments") != 0 || appAsked(c, "replicasets") != 0 {
		t.Errorf("%s %v", raw, c.paths)
	}
}

// Objects whose own marks answer need no workloads.
func TestAppMembersOfOwnMarks(t *testing.T) {
	c := &appCluster{items: map[string][]string{
		"deployments": {appDeploymentJSON("shop", "web")},
		"configmaps":  {appJSON("shop", "conf", ""), `{"metadata":{"namespace":"shop","name":"kube-root-ca.crt"}}`},
	}}
	out, err := appService(t, c).GetAppMembers(appAs("a"), AppMembersQuery{Resource: "configmaps"})
	if err != nil {
		t.Fatal(err)
	}
	rows := *out.Rows
	if len(out.Apps) != 1 || out.Apps[0].Key != "shop/web" || out.None != 1 || rows["shop"]["conf"][0] != 0 || rows["shop"]["kube-root-ca.crt"][0] != -1 {
		t.Fatalf("%+v %v", out, rows)
	}
	if n := appAsked(c, "deployments"); n != 0 {
		t.Errorf("deployments read %d times", n)
	}
}

// Claims, volumes and autoscalers take the application of what they point to.
func TestAppMembersFollowWhatIsPointedTo(t *testing.T) {
	c := &appCluster{items: map[string][]string{
		"statefulsets":             {appJSON("shop", "db", `,"spec":{"volumeClaimTemplates":[{"metadata":{"name":"data"}}]}`)},
		"persistentvolumeclaims":   {`{"metadata":{"namespace":"shop","name":"data-db-0","creationTimestamp":"2026-01-01T00:00:00Z"}}`},
		"persistentvolumes":        {`{"metadata":{"name":"pv-1"},"spec":{"claimRef":{"namespace":"shop","name":"data-db-0"}}}`},
		"horizontalpodautoscalers": {`{"metadata":{"namespace":"shop","name":"h"},"spec":{"scaleTargetRef":{"apiVersion":"apps/v1","kind":"StatefulSet","name":"db"}}}`},
	}}
	s := appService(t, c)
	for _, resource := range []string{"persistentvolumeclaims", "persistentvolumes", "horizontalpodautoscalers"} {
		out, err := s.GetAppMembers(appAs("a"), AppMembersQuery{Resource: resource})
		if err != nil {
			t.Fatal(err)
		}
		if len(out.Apps) != 1 || out.Apps[0].Key != "shop/web" || out.Apps[0].Count != 1 {
			t.Errorf("%s: %+v", resource, out)
		}
	}
}

// EndpointSlices and Endpoints are of their Service's application; where Services may not be listed, of one not read.
func TestAppMembersOfAService(t *testing.T) {
	items := map[string][]string{
		"services":       {appJSON("shop", "web", "")},
		"endpointslices": {`{"metadata":{"namespace":"shop","name":"web-x","labels":{"kubernetes.io/service-name":"web"}}}`},
		"endpoints":      {`{"metadata":{"namespace":"shop","name":"web"}}`},
	}
	for resource, name := range map[string]string{"endpointslices": "web-x", "endpoints": "web"} {
		out, err := appService(t, &appCluster{items: items}).GetAppMembers(appAs("a"), AppMembersQuery{Resource: resource})
		if err != nil {
			t.Fatal(err)
		}
		if len(out.Apps) != 1 || out.Apps[0].Key != "shop/web" || out.Apps[0].Count != 1 || (*out.Rows)["shop"][name][0] != 0 {
			t.Errorf("%s: %+v", resource, out)
		}
		refused := &appCluster{items: items, refused: map[string]bool{"/api/v1/services": true}}
		out, err = appService(t, refused).GetAppMembers(appAs("a"), AppMembersQuery{Resource: resource})
		if err != nil {
			t.Fatal(err)
		}
		if len(out.Apps) != 0 || out.NotRead != 1 || out.None != 0 || (*out.Rows)["shop"][name][0] != -2 {
			t.Errorf("%s, services refused: %+v", resource, out)
		}
	}
}

// A ResourceClaim is of the application of the Pod it belongs to.
func TestAppMembersOfAResourceClaim(t *testing.T) {
	s := appService(t, &appCluster{items: map[string][]string{
		"resourceclaims": {`{"metadata":{"namespace":"shop","name":"c","ownerReferences":[{"apiVersion":"v1","kind":"Pod","name":"p","controller":true}]}}`},
		"pods":           {appJSON("shop", "p", `,"status":{"phase":"Running"}`)},
	}})
	s.apiResourcesCache["default"] = append(s.apiResourcesCache["default"], metav1.APIResourceList{
		GroupVersion: "resource.k8s.io/v1",
		APIResources: []metav1.APIResource{{Name: "resourceclaims", Kind: "ResourceClaim", Namespaced: true}}})
	out, err := s.GetAppMembers(appAs("a"), AppMembersQuery{Resource: "resourceclaims"})
	if err != nil {
		t.Fatal(err)
	}
	if len(out.Apps) != 1 || out.Apps[0].Key != "shop/web" || (*out.Rows)["shop"]["c"][0] != 0 {
		t.Errorf("%+v", out)
	}
}

// An unknown kind, a refused list and names of the wrong shape.
func TestAppMembersRefusals(t *testing.T) {
	c := &appCluster{refused: map[string]bool{"/api/v1/secrets": true}}
	s := appService(t, c)
	var input inputError
	for _, q := range []AppMembersQuery{{Resource: "nodes"}, {Resource: "configmaps", Names: []string{"alone"}},
		{Resource: "storageclasses", Names: []string{"shop/x"}}, {Resource: "pods", Names: []string{"shop/p"}},
		{Resource: "configmaps", Names: slices.Repeat([]string{"shop/a"}, MaxAppMemberNames+1)}} {
		if _, err := s.GetAppMembers(appAs("a"), q); !errors.As(err, &input) {
			t.Errorf("%+v: %v", q, err)
		}
	}
	if _, err := s.GetAppMembers(appAs("a"), AppMembersQuery{Resource: "secrets"}); !apierrors.IsForbidden(err) {
		t.Errorf("secrets: %v", err)
	}
	if _, err := s.GetPodPageJSON(appAs("a"), PodPageQuery{Limit: 50, Passive: true, App: "shop/web"}); !errors.As(err, &input) {
		t.Errorf("passive: %v", err)
	}
}

// Reads of the table and pages filtered by it at once (run with -race).
func TestAppFilterAtOnce(t *testing.T) {
	c := &appCluster{items: map[string][]string{"deployments": {appDeploymentJSON("shop", "web")}, "pods": {appLatePod}}}
	s := appService(t, c)
	var wg sync.WaitGroup
	for i := range 8 {
		wg.Add(1)
		go func() {
			defer wg.Done()
			if _, err := s.GetPodPageJSON(appAs("a"), PodPageQuery{Limit: 50, App: appKeyNotRead, AppRefresh: i%2 == 0}); err != nil {
				t.Error(err)
			}
		}()
	}
	wg.Wait()
}

// The application's own page lists a Secret of Helm's history as its object, so the Secrets list filtered by the
// application has it too, listed or asked for by name. The answer holds nothing of the Secret but where it is.
func TestAppMembersOfAHelmHistorySecret(t *testing.T) {
	const name = "sh.helm.release.v1.web.v1"
	c := &appCluster{items: map[string][]string{"secrets": {
		`{"metadata":{"namespace":"shop","name":"` + name + `","labels":{"owner":"helm","name":"web"}},"type":"helm.sh/release.v1","data":{"release":"c2VjcmV0"}}`,
		`{"metadata":{"namespace":"shop","name":"tls","labels":{"owner":"helm","name":"web"}},"data":{"k":"c2VjcmV0"}}`,
	}}}
	s := appService(t, c)
	for _, q := range []AppMembersQuery{{Resource: "secrets", Namespace: "shop"}, {Resource: "secrets", Namespace: "shop", Names: []string{"shop/" + name, "shop/tls"}}} {
		out, err := s.GetAppMembers(appAs("a"), q)
		if err != nil {
			t.Fatal(err)
		}
		rows := (*out.Rows)["shop"]
		if len(out.Apps) != 1 || out.Apps[0].Key != "shop/web" || out.Apps[0].Source != "helm" || out.Apps[0].Count != 1 || out.None != 1 || rows[name][0] != 0 || rows["tls"][0] != -1 {
			t.Fatalf("%v: %+v %v", q.Names, out, rows)
		}
		if raw, err := json.Marshal(out); err != nil || strings.Contains(string(raw), "c2VjcmV0") {
			t.Fatalf("%s %v", raw, err)
		}
	}
}
