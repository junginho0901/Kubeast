package k8s

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"maps"
	"net/http"
	"net/http/httptest"
	"reflect"
	"slices"
	"strconv"
	"strings"
	"sync"
	"testing"
	"time"

	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/client-go/dynamic"
	"k8s.io/client-go/kubernetes"
	"k8s.io/client-go/rest"

	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/cache"
	"github.com/junginho0901/kubeast/services/pkg/auth"
	"github.com/junginho0901/kubeast/services/pkg/cluster"
)

// appCluster answers lists by resource: items of a resource as JSON texts, refusals by path, and pages.
type appCluster struct {
	mu        sync.Mutex
	items     map[string][]string // resource → objects
	refused   map[string]bool     // path
	remaining map[string]int64    // resource → remainingItemCount, with a continue token
	paged     map[string]bool     // resources whose list has a second, empty page
	endless   map[string]bool     // resources whose every page has another, with no remainingItemCount
	deny      func(path string) bool
	wideOnly  bool // the second page is only of the lists of every namespace
	paths     []string
	broken    map[string]bool   // resources whose list fails
	hold      func(path string) // called before a request is answered
	cacheOpen bool              // kubeast:cache lists what refused and deny keep from the caller
}

func (c *appCluster) serve(w http.ResponseWriter, r *http.Request) {
	if c.hold != nil {
		c.hold(r.URL.Path)
	}
	c.mu.Lock()
	defer c.mu.Unlock()
	c.paths = append(c.paths, r.URL.Path+"?"+r.URL.RawQuery)
	w.Header().Set("Content-Type", "application/json")
	if !(c.cacheOpen && r.Header.Get(auth.HeaderImpersonateUser) == overviewCacheUser) &&
		(c.refused[r.URL.Path] || c.deny != nil && c.deny(r.URL.Path)) {
		w.WriteHeader(http.StatusForbidden)
		_, _ = w.Write([]byte(`{"kind":"Status","apiVersion":"v1","status":"Failure","reason":"Forbidden","code":403}`))
		return
	}
	parts := strings.Split(r.URL.Path, "/")
	resource, namespace := parts[len(parts)-1], ""
	if i := slices.Index(parts, "namespaces"); i > 0 && i+2 < len(parts) {
		namespace = parts[i+1]
	}
	if c.broken[resource] {
		w.WriteHeader(http.StatusInternalServerError)
		return
	}
	// one object by name
	if kind := parts[len(parts)-2]; c.items[kind] != nil && c.items[resource] == nil {
		for _, raw := range c.items[kind] {
			var o struct {
				Metadata metav1.ObjectMeta `json:"metadata"`
			}
			if err := json.Unmarshal([]byte(raw), &o); err != nil {
				panic(err)
			}
			if o.Metadata.Name == resource && (namespace == "" || o.Metadata.Namespace == namespace) {
				_, _ = w.Write([]byte(raw))
				return
			}
		}
		w.WriteHeader(http.StatusNotFound)
		_, _ = w.Write([]byte(`{"kind":"Status","apiVersion":"v1","status":"Failure","reason":"NotFound","code":404}`))
		return
	}
	items := []json.RawMessage{}
	for _, raw := range c.items[resource] {
		var o struct {
			Metadata metav1.ObjectMeta `json:"metadata"`
		}
		if err := json.Unmarshal([]byte(raw), &o); err != nil {
			panic(err)
		}
		if namespace == "" || o.Metadata.Namespace == namespace {
			items = append(items, json.RawMessage(raw))
		}
	}
	meta := map[string]interface{}{}
	if c.paged[resource] && !(c.wideOnly && strings.Contains(r.URL.Path, "/namespaces/")) {
		if r.URL.Query().Get("continue") == "" {
			meta["continue"] = "more"
		} else {
			items = []json.RawMessage{}
		}
	}
	if c.endless[resource] {
		meta["continue"] = "more"
	}
	if n, ok := c.remaining[resource]; ok {
		meta["remainingItemCount"], meta["continue"] = n, "more"
	}
	_ = json.NewEncoder(w).Encode(map[string]interface{}{"metadata": meta, "items": items})
}

func appService(t *testing.T, c *appCluster) *Service {
	t.Helper()
	if appCached {
		return appCachedService(t, c)
	}
	srv := httptest.NewServer(http.HandlerFunc(c.serve))
	t.Cleanup(srv.Close)
	cfg := &rest.Config{Host: srv.URL}
	cs, err := kubernetes.NewForConfig(cfg)
	if err != nil {
		t.Fatal(err)
	}
	dyn, err := dynamic.NewForConfig(cfg)
	if err != nil {
		t.Fatal(err)
	}
	s := &Service{cache: cache.New("", 0, 0, ""),
		apiResourcesCache: map[cluster.ID][]metav1.APIResourceList{"default": {{GroupVersion: "v1"}}},
		apiResourcesAt:    map[cluster.ID]time.Time{"default": time.Now()},
		apiResourcesRead:  map[cluster.ID]time.Time{"default": time.Now()}}
	s.defaultBundle.Store(&clientBundle{clientset: cs, dynamic: dyn, discovery: cs.Discovery()})
	return s
}

// appAsked is how many lists and reads of a path ending in resource c was asked for.
func appAsked(c *appCluster, resource string) (n int) {
	c.mu.Lock()
	defer c.mu.Unlock()
	for _, p := range c.paths {
		path, _, _ := strings.Cut(p, "?")
		if strings.HasSuffix(path, "/"+resource) {
			n++
		}
	}
	return n
}

func appJSON(ns, name, extra string) string {
	return `{"metadata":{"namespace":"` + ns + `","name":"` + name + `","labels":{"app.kubernetes.io/name":"web"}}` + extra + `}`
}

func appDeploymentJSON(ns, name string) string {
	return appJSON(ns, name, `,"spec":{"replicas":1},"status":{"availableReplicas":1,"conditions":[{"type":"Available","status":"True"}]}`)
}

func appRows(t *testing.T, s *Service, namespaces ...string) *ApplicationList {
	t.Helper()
	out, err := s.GetApplications(context.Background(), namespaces, true)
	if err != nil {
		t.Fatal(err)
	}
	return out
}

// The screen names an application as the Resource Graph does: by a label, a template's label, Helm's marks and the
// owner of an owner.
func TestApplicationsKeysAreTheGraphs(t *testing.T) {
	c := &appCluster{items: map[string][]string{
		"deployments": {
			`{"metadata":{"namespace":"shop","name":"t"},"spec":{"replicas":1,"template":{"metadata":{"labels":{"app.kubernetes.io/name":"tmpl"}}}},"status":{"availableReplicas":1}}`,
			`{"metadata":{"namespace":"shop","name":"o","labels":{"app.kubernetes.io/name":"owner"}},"spec":{"replicas":1},"status":{"availableReplicas":1}}`,
		},
		"replicasets": {`{"metadata":{"namespace":"shop","name":"o-1","ownerReferences":[{"apiVersion":"apps/v1","kind":"Deployment","name":"o","controller":true}]}}`},
		"services": {
			appJSON("shop", "web", ""),
			`{"metadata":{"namespace":"shop","name":"h","annotations":{"meta.helm.sh/release-name":"rel","meta.helm.sh/release-namespace":"shop"}}}`,
		},
		"pods": {`{"metadata":{"namespace":"shop","name":"p","ownerReferences":[{"apiVersion":"apps/v1","kind":"ReplicaSet","name":"o-1","controller":true}]},"status":{"phase":"Running"}}`},
	}}
	s := appService(t, c)
	graph, err := s.GetResourceGraph(context.Background(), []string{"shop"}, ResourceGraphOptions{GroupBy: "app"})
	if err != nil {
		t.Fatal(err)
	}
	var got []string
	pods := map[string]int{}
	for _, row := range appRows(t, s, "shop").Applications {
		got = append(got, row.Key)
		pods[row.Key] = row.Pods.Total
	}
	want := slices.Sorted(maps.Keys(graph["group_names"].(map[string]interface{})))
	if !slices.Equal(got, want) || !slices.Equal(got, []string{"shop/owner", "shop/rel", "shop/tmpl", "shop/web"}) {
		t.Fatalf("keys %v, the graph's %v", got, want)
	}
	if pods["shop/owner"] != 1 {
		t.Errorf("pods %v: the pod is its ReplicaSet's Deployment's", pods)
	}
}

// A kind refused in one namespace of those read is named there, and nothing is said Healthy.
func TestApplicationsKindRefusedInOneNamespace(t *testing.T) {
	c := &appCluster{items: map[string][]string{"deployments": {appDeploymentJSON("shop", "web")}},
		refused: map[string]bool{"/apis/apps/v1/namespaces/jobs/statefulsets": true}}
	ctx := auth.WithPayload(context.Background(), auth.TokenPayload{UserID: "a", Email: "a@example.com",
		Namespaces: map[string][]string{"default": {"jobs", "shop"}}})
	out, err := appService(t, c).GetApplications(ctx, nil, true)
	if err != nil {
		t.Fatal(err)
	}
	if len(out.KindsNotRead) != 1 || out.KindsNotRead[0].Kind != "StatefulSet" || !slices.Equal(out.KindsNotRead[0].Namespaces, []string{"jobs"}) ||
		len(out.Applications) != 1 || out.Applications[0].Status != "unknown" {
		t.Fatalf("kinds %+v, rows %+v", out.KindsNotRead, out.Applications)
	}
}

// Pods whose ReplicaSet may not be read are of an application that is not known, so none is said Healthy or Stopped;
// where every such pod says its application, the others stay.
func TestApplicationsReplicaSetsRefused(t *testing.T) {
	const legacy = `{"metadata":{"namespace":"shop","name":"p","ownerReferences":[{"apiVersion":"apps/v1","kind":"ReplicaSet","name":"legacy","controller":true}]},"status":{"phase":"Running","containerStatuses":[{"name":"c","state":{"waiting":{"reason":"CrashLoopBackOff"}}}]}}`
	off := `{"metadata":{"namespace":"shop","name":"off","labels":{"app.kubernetes.io/name":"off"}},"spec":{"replicas":0}}`
	for _, tc := range []struct {
		pods      []string
		web, idle string
	}{{[]string{legacy}, "unknown", "unknown"},
		{[]string{strings.Replace(legacy, `"name":"p",`, `"name":"p","labels":{"app.kubernetes.io/name":"lbl"},`, 1)}, "healthy", "none"},
		// the pod of a Deployment that was found, though its application is not known
		{[]string{strings.Replace(legacy, `"name":"p",`, `"name":"p","labels":{"app.kubernetes.io/name":"lbl"},`, 1),
			`{"metadata":{"namespace":"shop","name":"op-abc-1","generateName":"op-abc-","labels":{"pod-template-hash":"abc"},"ownerReferences":[{"apiVersion":"apps/v1","kind":"ReplicaSet","name":"op-abc","controller":true}]},"status":{"phase":"Running"}}`}, "healthy", "none"}} {
		c := &appCluster{refused: map[string]bool{"/apis/apps/v1/namespaces/shop/replicasets": true}, items: map[string][]string{
			"deployments": {appDeploymentJSON("shop", "web"), off,
				`{"metadata":{"namespace":"shop","name":"op","ownerReferences":[{"apiVersion":"example.com/v1","kind":"Operator","name":"o","controller":true}]},"spec":{"replicas":1},"status":{"availableReplicas":1}}`},
			"replicasets": {`{"metadata":{"namespace":"shop","name":"legacy","annotations":{"argocd.argoproj.io/tracking-id":"platform:apps/ReplicaSet:shop/legacy"}}}`},
			"pods":        tc.pods,
		}}
		out := appRows(t, appService(t, c))
		got := map[string]string{}
		for _, row := range out.Applications {
			got[row.Key] = row.Status
		}
		if got["shop/web"] != tc.web || got["shop/off"] != tc.idle {
			t.Errorf("%s: %v", tc.pods[0], got)
		}
		if len(out.KindsNotRead) != 1 || out.KindsNotRead[0].Kind != "ReplicaSet" {
			t.Errorf("kinds %+v", out.KindsNotRead)
		}
	}
}

// Chosen namespaces are listed one by one; none, or more than appNamespaceLists, list the cluster once. Pods are one
// list of the cluster beyond one namespace. Nothing else is asked.
func TestApplicationsListsAsked(t *testing.T) {
	many := []string{}
	for i := range appNamespaceLists + 1 {
		many = append(many, "ns-"+string(rune('a'+i)))
	}
	for _, tc := range []struct {
		chosen, in []string
		pods       string
	}{
		{[]string{"shop"}, []string{"namespaces/shop/"}, "namespaces/shop/"},
		{[]string{"shop", "jobs"}, []string{"namespaces/shop/", "namespaces/jobs/"}, ""},
		{many, []string{""}, ""},
		{nil, []string{""}, ""},
	} {
		c := &appCluster{}
		appRows(t, appService(t, c), tc.chosen...)
		var got []string
		for _, p := range c.paths {
			// lists only, not discovery
			if path, _, _ := strings.Cut(p, "?"); strings.Contains(path, "/v1/") {
				got = append(got, path)
			}
		}
		want := []string{"/api/v1/" + tc.pods + "pods"}
		for api, resources := range map[string][]string{
			"/api/v1/":                    {"services", "persistentvolumeclaims"},
			"/apis/apps/v1/":              {"deployments", "statefulsets", "daemonsets"},
			"/apis/batch/v1/":             {"cronjobs", "jobs"},
			"/apis/networking.k8s.io/v1/": {"ingresses"},
		} {
			for _, r := range resources {
				for _, in := range tc.in {
					want = append(want, api+in+r)
				}
			}
		}
		slices.Sort(got)
		slices.Sort(want)
		if !slices.Equal(got, want) {
			t.Errorf("%v: asked %v, want %v", tc.chosen, got, want)
		}
	}
}

func TestApplicationsReadOnlyWhatIsNeeded(t *testing.T) {
	c := &appCluster{items: map[string][]string{"deployments": {appDeploymentJSON("shop", "web")}}}
	appRows(t, appService(t, c))
	for _, p := range c.paths {
		if strings.Contains(p, "replicasets") || strings.Contains(p, "rollouts") || strings.Contains(p, "watch=true") {
			t.Errorf("asked %s", p)
		}
	}
}

func TestApplicationsCap(t *testing.T) {
	c := &appCluster{remaining: map[string]int64{"deployments": appObjectCap + 1}}
	_, err := appService(t, c).GetApplications(context.Background(), nil, true)
	if !errors.Is(err, ErrTooManyObjects) {
		t.Fatalf("err = %v", err)
	}
	for _, p := range c.paths {
		if strings.Contains(p, "continue=") {
			t.Errorf("asked a second page: %s", p)
		}
	}

	// more ReplicaSets than the cap are not an error: the pods they own are not read
	c = &appCluster{remaining: map[string]int64{"replicasets": appObjectCap + 1}, items: map[string][]string{
		"pods": {`{"metadata":{"namespace":"shop","name":"p","ownerReferences":[{"apiVersion":"apps/v1","kind":"ReplicaSet","name":"web-abc","controller":true}]},"status":{"phase":"Running"}}`}}}
	out := appRows(t, appService(t, c))
	if out.NotRead["Pod"] != 1 {
		t.Fatalf("not read %v, none %v", out.NotRead, out.None)
	}
}

// The cap holds past the first pages, where the list does not say how many are left.
func TestApplicationsCapPastTheFirstPage(t *testing.T) {
	items := make([]string, appPageSize)
	for i := range items {
		items[i] = appDeploymentJSON("shop", "web-"+strconv.Itoa(i))
	}
	c := &appCluster{items: map[string][]string{"deployments": items}, endless: map[string]bool{"deployments": true}}
	// without the cap this list never ends
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()
	if _, err := appService(t, c).GetApplications(ctx, nil, true); !errors.Is(err, ErrTooManyObjects) {
		t.Fatalf("err = %v", err)
	}
	if n, want := len(slices.DeleteFunc(c.paths, func(p string) bool { return !strings.Contains(p, "/deployments?") })), appCapPages(); n != want {
		t.Errorf("%d pages asked, want %d", n, want)
	}
}

// appCapPages is the pages asked of a list past the cap. The read for everyone asks the first once more, to learn that
// the cluster takes more than a page before it waits for the turn of such reads.
func appCapPages() int {
	if appCached {
		return appObjectCap/appPageSize + 2
	}
	return appObjectCap/appPageSize + 1
}

// Finished pods are not in the total; a Job made by hand owns its pod; a pod made after its Deployment was read is not
// said to have no application.
func TestApplicationsPods(t *testing.T) {
	pod := func(name, phase, owner string) string {
		ready := `[]`
		if phase == "Running" {
			ready = `[{"name":"c","ready":true,"state":{"running":{}}}]`
		}
		return appJSON("shop", name, owner+`,"spec":{"containers":[{"name":"c"}]},"status":{"phase":"`+phase+`","containerStatuses":`+ready+`}`)
	}
	items := []string{pod("run", "Running", "")}
	for i := range 10 {
		items = append(items, pod("done-"+string(rune('a'+i)), "Succeeded", ""))
	}
	late := `{"metadata":{"namespace":"shop","name":"late-abc-1","generateName":"late-abc-","labels":{"pod-template-hash":"abc"},"ownerReferences":[{"apiVersion":"apps/v1","kind":"ReplicaSet","name":"late-abc","controller":true}]},"status":{"phase":"Running"}}`
	manual := `{"metadata":{"namespace":"shop","name":"migrate-20261229-x","generateName":"migrate-20261229-","ownerReferences":[{"apiVersion":"batch/v1","kind":"Job","name":"migrate-20261229","controller":true}]},"status":{"phase":"Succeeded"}}`
	c := &appCluster{items: map[string][]string{
		"pods":        append(items, late, manual),
		"jobs":        {appJSON("shop", "migrate-20261229", `,"status":{"conditions":[{"type":"Complete","status":"True"}]}`)},
		"replicasets": {`{"metadata":{"namespace":"shop","name":"late-abc","ownerReferences":[{"apiVersion":"apps/v1","kind":"Deployment","name":"late","controller":true}]}}`},
	}}
	out := appRows(t, appService(t, c))
	if len(out.Applications) != 1 {
		t.Fatalf("rows %+v", out.Applications)
	}
	if got := out.Applications[0].Pods; got.Ready != 1 || got.Total != 1 {
		t.Errorf("pods %+v, want 1/1", got)
	}
	if out.NotRead["Pod"] != 1 || out.None["Pod"] != 0 {
		t.Errorf("not read %v, none %v", out.NotRead, out.None)
	}
	// the Job; pods are not counted
	if out.ObjectsRead != 1 {
		t.Errorf("objects read %d, want 1", out.ObjectsRead)
	}
}

// Evicted pods a later pod of their owner made up for are in past_failed and in no other count.
func TestApplicationsPodsMadeUpFor(t *testing.T) {
	const owner = `,"ownerReferences":[{"apiVersion":"keda.sh/v1alpha1","kind":"ScaledJob","name":"q","controller":true}]`
	pod := func(name, more, spec string) string {
		return `{"metadata":{"namespace":"shop","name":"` + name + `","labels":{"app.kubernetes.io/name":"web"}` + more + owner +
			`},"spec":{"containers":[{"name":"c"}]},"status":{` + spec + `}}`
	}
	items := []string{}
	for i := range 10 {
		items = append(items, appJSON("shop", "done-"+string(rune('a'+i)), `,"status":{"phase":"Succeeded"}`))
	}
	for i := range 5 {
		items = append(items, pod("evicted-"+string(rune('a'+i)), "", `"phase":"Failed","reason":"Evicted","conditions":[{"type":"Ready","status":"False","lastTransitionTime":"2026-12-29T00:00:00Z"}]`))
	}
	items = append(items, pod("run", `,"creationTimestamp":"2026-12-29T01:00:00Z"`, `"phase":"Running","containerStatuses":[{"name":"c","ready":true,"state":{"running":{}}}]`))
	out := appRows(t, appService(t, &appCluster{items: map[string][]string{"pods": items}}))
	if len(out.Applications) != 1 {
		t.Fatalf("rows %+v", out.Applications)
	}
	if got := out.Applications[0].Pods; got != (AppPodCounts{Ready: 1, Total: 1, PastFailed: 5}) {
		t.Errorf("pods %+v, want 1/1, 5 past", got)
	}
}

// Two people do not get each other's kept answer.
func TestApplicationsKeptForEachPerson(t *testing.T) {
	c := &appCluster{}
	s := appService(t, c)
	for _, user := range []string{"a", "b"} {
		ctx := auth.WithPayload(context.Background(), auth.TokenPayload{UserID: user, Email: user + "@example.com"})
		before := len(c.paths)
		if _, err := s.GetApplications(ctx, nil, false); err != nil {
			t.Fatal(err)
		}
		if len(c.paths) == before {
			t.Errorf("%s got another's answer", user)
		}
	}
}

// Three readers with one place among the big reads all finish: a request holds one place at most and waits for none
// while it does.
func TestApplicationsTakeOneBigReadPlace(t *testing.T) {
	c := &appCluster{paged: map[string]bool{"deployments": true, "services": true, "replicasets": true},
		items: map[string][]string{"deployments": {appDeploymentJSON("shop", "web")},
			"pods": {`{"metadata":{"namespace":"shop","name":"p","ownerReferences":[{"apiVersion":"apps/v1","kind":"ReplicaSet","name":"x","controller":true}]}}`}}}
	s := appService(t, c)
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	for range bigReadSlots.Cap() - 1 {
		release, err := bigReadSlots.Take(ctx)
		if err != nil {
			t.Fatal(err)
		}
		defer release()
	}
	var wg sync.WaitGroup
	for range 3 {
		wg.Add(1)
		go func() {
			defer wg.Done()
			if _, err := s.GetApplications(ctx, nil, true); err != nil {
				t.Error(err)
			}
		}()
	}
	wg.Wait()
	if got := bigReadSlots.InUse(); got != bigReadSlots.Cap()-1 {
		t.Errorf("%d places in use, want %d", got, bigReadSlots.Cap()-1)
	}
}

// A discovery that could not be asked does not say the cluster has no Rollouts.
func TestApplicationsRolloutsNotAsked(t *testing.T) {
	s := appService(t, &appCluster{})
	s.apiResourcesCache, s.apiResourcesAt, s.apiResourcesRead = nil, nil, nil
	s.defaultBundle.Load().discovery = nil
	out := appRows(t, s)
	if len(out.KindsNotRead) != 1 || out.KindsNotRead[0].Kind != "Rollout" {
		t.Fatalf("kinds %+v", out.KindsNotRead)
	}
}

func appObjects(t *testing.T, s *Service, key string, namespaces ...string) *ApplicationObjects {
	t.Helper()
	out, err := s.GetApplicationObjects(context.Background(), key, namespaces, true)
	if err != nil {
		t.Fatal(err)
	}
	return out
}

func appHas(out *ApplicationObjects, kind, name string) bool {
	return slices.ContainsFunc(out.Objects, func(o ApplicationObject) bool { return o.Kind == kind && o.Name == name })
}

// An object of another namespace is not there until the whole cluster is searched; the namespaces searched are said.
func TestApplicationObjectsSearch(t *testing.T) {
	c := &appCluster{items: map[string][]string{"deployments": {appDeploymentJSON("shop", "web")},
		"configmaps": {appJSON("shop", "here", ""), appJSON("shop", "away", "")}}}
	c.items["configmaps"][1] = strings.Replace(c.items["configmaps"][1], `"namespace":"shop"`, `"namespace":"cart","annotations":{"meta.helm.sh/release-name":"web","meta.helm.sh/release-namespace":"shop"}`, 1)
	s := appService(t, c)
	out := appObjects(t, s, "shop/web", "shop")
	if !appHas(out, "ConfigMap", "here") || appHas(out, "ConfigMap", "away") || !slices.Equal(out.SearchedNamespaces, []string{"shop"}) {
		t.Fatalf("%+v", out)
	}
	if out = appObjects(t, s, "shop/web"); !appHas(out, "ConfigMap", "away") || len(out.SearchedNamespaces) != 0 {
		t.Fatalf("%+v", out)
	}
}

// A volume bound in a namespace not searched is in an application only by its own marks.
func TestApplicationObjectsVolumeOfAnUnsearchedClaim(t *testing.T) {
	pv := func(name, annotations string) string {
		return `{"metadata":{"name":"` + name + `"` + annotations + `},"spec":{"claimRef":{"namespace":"web","name":"data"}}}`
	}
	c := &appCluster{items: map[string][]string{"persistentvolumes": {
		pv("pv-a", `,"annotations":{"argocd.argoproj.io/tracking-id":"storage:/PersistentVolume:nfs/pv-a"}`),
		pv("pv-b", ""),
	}}}
	out := appObjects(t, appService(t, c), "argocd/storage/", "nfs")
	if !appHas(out, "PersistentVolume", "pv-a") || appHas(out, "PersistentVolume", "pv-b") || out.NotTold != 0 {
		t.Fatalf("%+v", out)
	}
}

// An application the caller may not see and one that is not there are answered alike, after the same reads.
func TestApplicationObjectsNotThere(t *testing.T) {
	c := &appCluster{items: map[string][]string{"deployments": {appDeploymentJSON("payments", "web")}}}
	s := appService(t, c)
	ctx := auth.WithPayload(context.Background(), auth.TokenPayload{UserID: "a", Email: "a@example.com",
		Namespaces: map[string][]string{"default": {"shop"}}})
	answer := func(key string) (string, []string) {
		c.paths = nil
		out, err := s.GetApplicationObjects(ctx, key, []string{"shop"}, true)
		if err != nil {
			t.Fatal(err)
		}
		out.Key, out.ReadAt = "", ""
		raw, err := json.Marshal(out)
		if err != nil {
			t.Fatal(err)
		}
		slices.Sort(c.paths)
		return string(raw), c.paths
	}
	unseen, reads := answer("payments/web")
	none, noneReads := answer("payments/nothing")
	if unseen != none || !slices.Equal(reads, noneReads) {
		t.Fatalf("%s\n%s\n%v\n%v", unseen, none, reads, noneReads)
	}
	for _, p := range reads {
		if strings.Contains(p, "namespaces/payments/") {
			t.Errorf("asked %s", p)
		}
	}
}

// A Secret is answered by its name: nothing else it carries is in the answer.
func TestApplicationObjectsSecretByNameOnly(t *testing.T) {
	c := &appCluster{items: map[string][]string{"secrets": {appJSON("shop", "tls", `,"data":{"k":"c2VjcmV0"}`)}}}
	c.items["secrets"][0] = strings.Replace(c.items["secrets"][0], `"name":"tls"`, `"name":"tls","annotations":{"note":"do-not-show"}`, 1)
	out := appObjects(t, appService(t, c), "shop/web", "shop")
	raw, err := json.Marshal(out)
	if err != nil {
		t.Fatal(err)
	}
	if !appHas(out, "Secret", "tls") || strings.Contains(string(raw), "do-not-show") || strings.Contains(string(raw), "c2VjcmV0") {
		t.Fatalf("%s", raw)
	}
}

// Every application of the list, opened, has the list's name, status and counts.
func TestApplicationObjectsStatusIsTheLists(t *testing.T) {
	tracked := `"annotations":{"argocd.argoproj.io/tracking-id":"platform:apps/Deployment:shop/web"}`
	gateway := `{"metadata":{"namespace":"shop","name":"edge","annotations":{"argocd.argoproj.io/tracking-id":"platform:gateway.networking.k8s.io/Gateway:shop/edge"}}}`
	// a Deployment a Gateway owns, which the list does not read
	istio := func(labels, available string) string {
		return `{"metadata":{"namespace":"shop","name":"edge-istio"` + labels + `,"ownerReferences":[{"apiVersion":"gateway.networking.k8s.io/v1","kind":"Gateway","name":"edge","controller":true}]},"spec":{"replicas":1},"status":{"availableReplicas":` + available + `}}`
	}
	labelled, unlabelled := istio(`,"labels":{"app.kubernetes.io/name":"edge-istio"}`, "1"), istio("", "0")
	// with StatefulSets refused nothing is Healthy or Stopped, so both are asked
	for _, tc := range []struct {
		name, edge string
		refused    bool
	}{{"labelled", labelled, false}, {"unlabelled", unlabelled, false}, {"labelled, refused", labelled, true}, {"unlabelled, refused", unlabelled, true}} {
		name, edge := tc.name, tc.edge
		c := &appCluster{items: map[string][]string{
			"gateways": {gateway},
			"deployments": {
				`{"metadata":{"namespace":"shop","name":"web",` + tracked + `},"spec":{"replicas":1},"status":{"availableReplicas":1,"conditions":[{"type":"Available","status":"True"}]}}`,
				edge,
				`{"metadata":{"namespace":"shop","name":"off","labels":{"app.kubernetes.io/name":"off"}},"spec":{"replicas":0}}`,
			},
			"pods": {`{"metadata":{"namespace":"shop","name":"ran","labels":{"app.kubernetes.io/name":"crash"}},"status":{"phase":"Succeeded"}}`,
				`{"metadata":{"namespace":"shop","name":"p","labels":{"app.kubernetes.io/name":"crash"}},"spec":{"containers":[{"name":"c"}]},"status":{"phase":"Running","containerStatuses":[{"name":"c","restartCount":9,"state":{"waiting":{"reason":"CrashLoopBackOff"}}}]}}`},
			"cronjobs": {appJSON("shop", "backup", `,"status":{"lastScheduleTime":"2026-12-29T01:00:00Z","lastSuccessfulTime":"2026-12-28T01:00:00Z"}`)},
			"jobs":     {`{"metadata":{"namespace":"shop","name":"backup-1","ownerReferences":[{"apiVersion":"batch/v1","kind":"CronJob","name":"backup","controller":true}]},"status":{"conditions":[{"type":"Failed","status":"True"}]}}`},
		}, refused: map[string]bool{"/apis/apps/v1/namespaces/shop/statefulsets": tc.refused}}
		s := appService(t, c)
		s.apiResourcesCache["default"] = append(s.apiResourcesCache["default"], metav1.APIResourceList{
			GroupVersion: "gateway.networking.k8s.io/v1",
			APIResources: []metav1.APIResource{{Name: "gateways", Kind: "Gateway", Namespaced: true}}})
		rows := appRows(t, s, "shop").Applications
		if len(rows) < 4 {
			t.Fatalf("%s: rows %+v", name, rows)
		}
		for _, row := range rows {
			out := appObjects(t, s, row.Key, "shop")
			if out.Name != row.Name || out.Source != row.Source || out.Installation != row.Installation || out.Status != row.Status ||
				!reflect.DeepEqual(out.Reason, row.Reason) || !reflect.DeepEqual(out.Stopped, row.Stopped) || out.StoppedTotal != row.StoppedTotal {
				t.Errorf("%s %s: list %+v, screen %+v", name, row.Key, row, out)
			}
			for kind, n := range row.Workloads {
				if out.Counts[kind] != n {
					t.Errorf("%s %s: %d %s, the list %d", name, row.Key, out.Counts[kind], kind, n)
				}
			}
			if out.Counts["Service"] != row.Services || out.Counts["Ingress"] != row.Ingresses ||
				out.Counts["PersistentVolumeClaim"] != row.PVCs {
				t.Errorf("%s %s: counts %v, the list %+v", name, row.Key, out.Counts, row)
			}
			// the list leaves a finished pod out of its total, the screen names it
			finished := 0
			if row.Name == "crash" {
				finished = 1
			}
			if out.PodsTotal != row.Pods.Total+finished {
				t.Errorf("%s %s: %d pods, the list %d", name, row.Key, out.PodsTotal, row.Pods.Total)
			}
			// without it the two inputs would test nothing
			if row.Name == "platform" && !appHas(out, "Gateway", "edge") {
				t.Errorf("%s: the Gateway was not read: %+v", name, out.Objects)
			}
			for _, o := range out.Objects {
				if o.Kind == "CronJob" && (o.LastScheduled != "2026-12-29T01:00:00Z" || o.LastSuccess != "2026-12-28T01:00:00Z" || o.FailedJob != "backup-1") {
					t.Errorf("%s: CronJob %+v", name, o)
				}
			}
		}
	}
}

// A person who may list only in shop opens a release of platform whose objects are in shop: platform, added for the
// key, leaves the search. One chosen by the person is counted as not read.
func TestApplicationObjectsKeyNamespaceRefused(t *testing.T) {
	testAppKeyNamespaceRefused(t, appService)
}

func testAppKeyNamespaceRefused(t *testing.T, service func(*testing.T, *appCluster) *Service) {
	t.Helper()
	helm := `"annotations":{"meta.helm.sh/release-name":"web","meta.helm.sh/release-namespace":"platform"}`
	pod := func(name string) string {
		return `{"metadata":{"namespace":"shop","name":"web-abc-` + name + `","generateName":"web-abc-","labels":{"pod-template-hash":"abc"},"ownerReferences":[{"apiVersion":"apps/v1","kind":"ReplicaSet","name":"web-abc","controller":true}]},"spec":{"containers":[{"name":"c"}]},"status":{"phase":"Running","containerStatuses":[{"name":"c","ready":true,"state":{"running":{}}}]}}`
	}
	c := &appCluster{items: map[string][]string{
		"deployments": {`{"metadata":{"namespace":"shop","name":"web",` + helm + `},"spec":{"replicas":3},"status":{"availableReplicas":3,"conditions":[{"type":"Available","status":"True"}]}}`},
		"pods":        {pod("a"), pod("b"), pod("c")},
		// the volume list is the cluster's; its claim is in the namespace that leaves the search
		"persistentvolumes": {`{"metadata":{"name":"pv-1"},"spec":{"claimRef":{"namespace":"platform","name":"data"}}}`},
	}, deny: func(path string) bool {
		return (strings.Contains(path, "/v1/") || strings.Contains(path, "/v2/")) && !strings.Contains(path, "/namespaces/shop/") &&
			path != "/api/v1/persistentvolumes"
	}}
	s := service(t, c)
	row := appRows(t, s, "shop").Applications[0]
	out := appObjects(t, s, row.Key, "shop")
	if row.Key != "platform/web" || row.Status != "healthy" || out.Status != row.Status || out.PodsTotal != 3 ||
		!slices.Equal(out.SearchedNamespaces, []string{"shop"}) || out.NotTold != 0 {
		t.Fatalf("list %+v, screen %+v", row, out)
	}
	platform := func(k AppKindNotRead) bool { return slices.Contains(k.Namespaces, "platform") }
	if slices.ContainsFunc(out.KindsNotRead, platform) {
		t.Errorf("kinds %+v", out.KindsNotRead)
	}
	out = appObjects(t, s, row.Key, "shop", "platform")
	if !slices.ContainsFunc(out.KindsNotRead, platform) || !slices.Equal(out.SearchedNamespaces, []string{"platform", "shop"}) || out.PodsTotal != 3 {
		t.Errorf("chosen by the person: %+v", out)
	}

	// refused in part, the added namespace stays and what was not read there is said
	c.deny = func(path string) bool { return path == "/apis/apps/v1/namespaces/platform/statefulsets" }
	s.accessAnswers.clear()
	out = appObjects(t, s, row.Key, "shop")
	if !slices.Equal(out.SearchedNamespaces, []string{"platform", "shop"}) || out.Status != "unknown" ||
		!slices.ContainsFunc(out.KindsNotRead, func(k AppKindNotRead) bool { return k.Kind == "StatefulSet" && platform(k) }) {
		t.Errorf("refused in part: %+v", out)
	}

	// only what decides no status can be listed there: the namespace leaves, with what was read of it
	c.items["configmaps"] = []string{`{"metadata":{"namespace":"platform","name":"values",` + helm + `}}`}
	c.deny = func(path string) bool {
		return (strings.Contains(path, "/v1/") || strings.Contains(path, "/v2/")) && !strings.Contains(path, "/namespaces/shop/") &&
			path != "/api/v1/namespaces/platform/configmaps"
	}
	s.accessAnswers.clear()
	out = appObjects(t, s, row.Key, "shop")
	if !slices.Equal(out.SearchedNamespaces, []string{"shop"}) || out.Status != "healthy" || appHas(out, "ConfigMap", "values") ||
		slices.ContainsFunc(out.KindsNotRead, platform) {
		t.Errorf("only ConfigMaps listed there: %+v", out)
	}
}

// Pods refused for the cluster are asked for one namespace at a time up to ten places, and not for more.
func TestApplicationsPodsByPlaceUpToTen(t *testing.T) {
	// the grant's namespaces are each listed once first
	for places, lists := range map[int]int{appNamespaceLists: 2 * appNamespaceLists, appNamespaceLists + 1: appNamespaceLists + 1} {
		var grant []string
		for i := range places {
			grant = append(grant, "ns-"+string(rune('a'+i)))
		}
		c := &appCluster{deny: func(path string) bool { return strings.HasSuffix(path, "/pods") }}
		if _, err := appService(t, c).GetApplications(grantCaller("a", grant...), nil, true); err != nil {
			t.Fatal(err)
		}
		if n := appAsked(c, "pods"); n != lists {
			t.Errorf("%d places: pods listed %d times, want %d", places, n, lists)
		}
	}
}

// A search of every namespace by a person who may list nothing across the cluster says what was not read.
func TestApplicationObjectsNothingListed(t *testing.T) {
	lists := func(path string) bool { return strings.Contains(path, "/v1/") || strings.Contains(path, "/v2/") }
	for what, deny := range map[string]func(string) bool{
		"nothing":   lists,
		"pods only": func(path string) bool { return lists(path) && path != "/api/v1/pods" },
	} {
		c := &appCluster{deny: deny, items: map[string][]string{
			"pods": {`{"metadata":{"namespace":"shop","name":"p"},"status":{"phase":"Running"}}`}}}
		out := appObjects(t, appService(t, c), "platform/web")
		for _, kind := range []string{"Deployment", "Pod"} {
			said := slices.ContainsFunc(out.KindsNotRead, func(k AppKindNotRead) bool { return k.Kind == kind })
			if want := kind != "Pod" || what == "nothing"; said != want {
				t.Errorf("%s: %s said %v, kinds %+v", what, kind, said, out.KindsNotRead)
			}
		}
	}
}

// Ten namespaces chosen and the key's beside them are listed one by one; only the pods are read for the cluster.
func TestApplicationObjectsTenChosenAndTheKeys(t *testing.T) {
	var ten []string
	for i := range appNamespaceLists {
		ten = append(ten, "ns-"+string(rune('a'+i)))
	}
	c := &appCluster{}
	appObjects(t, appService(t, c), "zz/web", ten...)
	if n := appAsked(c, "deployments"); n != appNamespaceLists+1 {
		t.Errorf("deployments listed %d times", n)
	}
	if n := appAsked(c, "pods"); n != 1 {
		t.Errorf("pods listed %d times", n)
	}
}

// The pods of a Deployment that was found do not have ReplicaSets asked for.
func TestApplicationsReplicaSetsNotAsked(t *testing.T) {
	c := &appCluster{items: map[string][]string{
		"deployments": {appDeploymentJSON("shop", "web")},
		"pods":        {`{"metadata":{"namespace":"shop","name":"web-abc-1","generateName":"web-abc-","labels":{"pod-template-hash":"abc"},"ownerReferences":[{"apiVersion":"apps/v1","kind":"ReplicaSet","name":"web-abc","controller":true}]},"status":{"phase":"Running"}}`},
	}}
	appRows(t, appService(t, c))
	if n := appAsked(c, "replicasets"); n != 0 {
		t.Errorf("replicasets listed %d times", n)
	}
}

// A CronJob's line says when its kept failure was, and which running Job its status is of.
func TestApplicationObjectsCronJobRuns(t *testing.T) {
	scheduled := time.Date(2026, 12, 29, 1, 0, 0, 0, time.UTC)
	name := "backup-" + strconv.FormatInt(scheduled.Unix()/60, 10)
	job := func(name, made, status string) string {
		return `{"metadata":{"namespace":"shop","name":"` + name + `","creationTimestamp":"` + made + `","ownerReferences":[{"apiVersion":"batch/v1","kind":"CronJob","name":"backup","controller":true}]},"status":` + status + `}`
	}
	failed := func(at string) string {
		return `{"conditions":[{"type":"Failed","status":"True","lastTransitionTime":"` + at + `"}]}`
	}
	done := `{"completionTime":"2026-12-28T01:05:00Z","conditions":[{"type":"Complete","status":"True"}]}`
	for _, tc := range []struct {
		what, failedAt, last, run, pod, status, stuck string
	}{
		{"the last run failed", "2026-12-22T01:05:00Z", "2026-12-28T01:05:00Z",
			`{"conditions":[{"type":"Failed","status":"True","lastTransitionTime":"2026-12-29T01:30:00Z"}]}`, "", "error", ""},
		{"the run before failed and this one waits for a place", "2026-12-28T05:05:00Z", "2026-12-28T01:05:00Z", `{}`,
			`{"metadata":{"namespace":"shop","name":"` + name + `-x","ownerReferences":[{"apiVersion":"batch/v1","kind":"Job","name":"` + name + `","controller":true}]},"spec":{"containers":[{"name":"c"}]},"status":{"phase":"Pending"}}`,
			"error", ""},
		{"an old failure and a run stuck today", "2026-12-22T01:05:00Z", "2026-12-28T01:05:00Z", `{}`,
			`{"metadata":{"namespace":"shop","name":"` + name + `-x","ownerReferences":[{"apiVersion":"batch/v1","kind":"Job","name":"` + name + `","controller":true}]},"spec":{"containers":[{"name":"c"}]},"status":{"phase":"Pending","containerStatuses":[{"name":"c","state":{"waiting":{"reason":"ErrImagePull"}}}]}}`,
			"error", name},
		{"a failure three months ago", "2026-09-29T01:05:00Z", "2026-12-29T01:05:00Z",
			`{"completionTime":"2026-12-29T01:05:00Z","conditions":[{"type":"Complete","status":"True"}]}`, "", "healthy", ""},
	} {
		c := &appCluster{items: map[string][]string{
			"cronjobs": {appJSON("shop", "backup", `,"status":{"lastScheduleTime":"2026-12-29T01:00:00Z","lastSuccessfulTime":"`+tc.last+`"}`)},
			"jobs": {job("old", strings.Replace(tc.failedAt, "01:05", "01:00", 1), failed(tc.failedAt)),
				job("yesterday", "2026-12-28T01:00:00Z", done), job(name, "2026-12-29T01:00:00Z", tc.run)},
		}}
		if tc.pod != "" {
			c.items["pods"] = []string{tc.pod}
		}
		out := appObjects(t, appService(t, c), "shop/web", "shop")
		i := slices.IndexFunc(out.Objects, func(o ApplicationObject) bool { return o.Kind == "CronJob" })
		if i < 0 {
			t.Fatalf("%s: %+v", tc.what, out)
		}
		job, at := "old", tc.failedAt
		if tc.what == "the last run failed" {
			job, at = name, "2026-12-29T01:30:00Z"
		}
		if o := out.Objects[i]; out.Status != tc.status || o.FailedJob != job || o.FailedAt != at || o.StuckJob != tc.stuck {
			t.Errorf("%s: %s, %+v", tc.what, out.Status, o)
		}
	}
}

// What was not read is told by kind and by the namespaces of the asker's grant only, however the lists were refused: in
// one namespace of the grant, in every one, or with objects of a namespace outside it in the cluster.
func TestApplicationsKindsNotReadStayInTheGrant(t *testing.T) {
	owned := func(ns string) string {
		return `{"metadata":{"namespace":"` + ns + `","name":"web-abc-1","ownerReferences":[{"apiVersion":"apps/v1","kind":"ReplicaSet","name":"web-abc","controller":true}]},"status":{"phase":"Running"}}`
	}
	c := &appCluster{
		items: map[string][]string{
			"deployments": {appDeploymentJSON("shop", "web"), appDeploymentJSON("platform", "web")},
			"pods":        {owned("shop"), owned("jobs"), owned("platform")},
		},
		deny: func(path string) bool {
			return strings.HasSuffix(path, "/ingresses") ||
				strings.HasSuffix(path, "/namespaces/jobs/statefulsets") || strings.HasSuffix(path, "/namespaces/jobs/pods") ||
				strings.HasSuffix(path, "/namespaces/shop/replicasets") || strings.HasSuffix(path, "/namespaces/shop/configmaps") ||
				path == "/api/v1/pods"
		},
	}
	s := appService(t, c)
	grant := []string{"jobs", "shop"}
	ctx := grantCaller("a", grant...)
	told := 0
	check := func(what string, kinds []AppKindNotRead, err error) {
		t.Helper()
		if err != nil {
			t.Fatalf("%s: %v", what, err)
		}
		for _, k := range kinds {
			told += len(k.Namespaces)
			if outside := namesNotIn(k.Namespaces, grant); len(outside) > 0 {
				t.Errorf("%s: %s names %v outside the grant", what, k.Kind, outside)
			}
		}
	}
	for _, chosen := range [][]string{nil, {"jobs"}, {"jobs", "shop"}} {
		list, err := s.GetApplications(ctx, chosen, true)
		check(fmt.Sprintf("list %v", chosen), list.KindsNotRead, err)
		if b, _ := json.Marshal(list); strings.Contains(string(b), "platform") {
			t.Errorf("list %v: %s", chosen, b)
		}
		// a key written with a namespace outside the grant
		for _, key := range []string{"platform/web", "shop/web"} {
			screen, err := s.GetApplicationObjects(ctx, key, chosen, true)
			check(fmt.Sprintf("%s %v", key, chosen), screen.KindsNotRead, err)
			named := append(slices.Clone(screen.SearchedNamespaces), screen.Namespaces...)
			for _, o := range screen.Objects {
				if o.Namespace != "" {
					named = append(named, o.Namespace)
				}
			}
			if outside := namesNotIn(named, grant); len(outside) > 0 {
				t.Errorf("%s %v: the screen names %v outside the grant", key, chosen, outside)
			}
		}
	}
	if told == 0 {
		t.Fatal("no namespace was told as not read")
	}
	// the list filter's answer of one kind names the namespaces of its rows and applications
	for _, chosen := range [][]string{nil, {"shop"}} {
		members, err := s.GetAppMembers(ctx, AppMembersQuery{Resource: "deployments", Namespaces: chosen})
		if err != nil {
			t.Fatalf("members %v: %v", chosen, err)
		}
		if members.Rows == nil || (*members.Rows)["shop"] == nil {
			t.Fatalf("members %v: no rows of shop: %+v", chosen, members)
		}
		named := slices.Collect(maps.Keys(*members.Rows))
		for _, a := range members.Apps {
			if a.Namespace != "" {
				named = append(named, a.Namespace)
			}
		}
		if outside := namesNotIn(named, grant); len(outside) > 0 {
			t.Errorf("members %v: names %v outside the grant", chosen, outside)
		}
		if b, _ := json.Marshal(members); strings.Contains(string(b), "platform") {
			t.Errorf("members %v: %s", chosen, b)
		}
	}
}
