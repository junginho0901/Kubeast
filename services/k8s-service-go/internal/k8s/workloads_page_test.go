package k8s

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"slices"
	"strconv"
	"strings"
	"sync"
	"testing"
	"time"

	appsv1 "k8s.io/api/apps/v1"
	corev1 "k8s.io/api/core/v1"
	apierrors "k8s.io/apimachinery/pkg/api/errors"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/client-go/kubernetes"
	"k8s.io/client-go/kubernetes/fake"
	"k8s.io/client-go/rest"

	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/cache"
	"github.com/junginho0901/kubeast/services/pkg/auth"
	"github.com/junginho0901/kubeast/services/pkg/cluster"
)

// workloadAPI is a stand-in API server for the apps lists, cut by limit and continue as the server cuts them.
type workloadAPI struct {
	deployments []appsv1.Deployment // each in the API's order
	sets        []appsv1.StatefulSet
	daemons     []appsv1.DaemonSet
	refuse      func(namespace string) bool
	hang        bool

	mu    sync.Mutex
	lists []string // "<resource> <namespace> <user>" of each list
	other []string // every request that is not such a list: a watch, a review, a get
}

func (a *workloadAPI) seen() (lists, other []string) {
	a.mu.Lock()
	defer a.mu.Unlock()
	return slices.Clone(a.lists), slices.Clone(a.other)
}

// setHang turns the unanswered lists on and off while handlers of earlier requests may still run.
func (a *workloadAPI) setHang(v bool) {
	a.mu.Lock()
	defer a.mu.Unlock()
	a.hang = v
}

func (a *workloadAPI) serve(w http.ResponseWriter, r *http.Request) {
	parts := strings.Split(strings.Trim(r.URL.Path, "/"), "/")
	namespace, resource := "", ""
	switch {
	case len(parts) == 4 && parts[1] == "apps":
		resource = parts[3]
	case len(parts) == 6 && parts[1] == "apps" && parts[3] == "namespaces":
		namespace, resource = parts[4], parts[5]
	}
	a.mu.Lock()
	if r.Method != http.MethodGet || resource == "" || r.URL.Query().Get("watch") != "" {
		a.other = append(a.other, r.Method+" "+r.URL.RequestURI())
		a.mu.Unlock()
		http.NotFound(w, r)
		return
	}
	a.lists = append(a.lists, resource+" "+namespace+" "+r.Header.Get(auth.HeaderImpersonateUser))
	hang := a.hang
	a.mu.Unlock()
	if hang {
		<-r.Context().Done()
		return
	}
	if a.refuse != nil && a.refuse(namespace) {
		writeStatus(w, http.StatusForbidden, "Forbidden", resource+" is forbidden")
		return
	}
	switch resource {
	case WorkloadDeployments:
		items, meta := cut(r, a.deployments, namespace, func(d appsv1.Deployment) string { return d.Namespace })
		writeJSON(w, &appsv1.DeploymentList{TypeMeta: metav1.TypeMeta{Kind: "DeploymentList", APIVersion: "apps/v1"}, ListMeta: meta, Items: items})
	case WorkloadStatefulSets:
		items, meta := cut(r, a.sets, namespace, func(d appsv1.StatefulSet) string { return d.Namespace })
		writeJSON(w, &appsv1.StatefulSetList{TypeMeta: metav1.TypeMeta{Kind: "StatefulSetList", APIVersion: "apps/v1"}, ListMeta: meta, Items: items})
	case WorkloadDaemonSets:
		items, meta := cut(r, a.daemons, namespace, func(d appsv1.DaemonSet) string { return d.Namespace })
		writeJSON(w, &appsv1.DaemonSetList{TypeMeta: metav1.TypeMeta{Kind: "DaemonSetList", APIVersion: "apps/v1"}, ListMeta: meta, Items: items})
	}
}

func cut[T any](r *http.Request, all []T, namespace string, of func(T) string) ([]T, metav1.ListMeta) {
	var in []T
	for _, o := range all {
		if namespace == "" || of(o) == namespace {
			in = append(in, o)
		}
	}
	from, _ := strconv.Atoi(r.URL.Query().Get("continue"))
	limit, _ := strconv.Atoi(r.URL.Query().Get("limit"))
	to := len(in)
	if limit > 0 {
		to = min(to, from+limit)
	}
	var meta metav1.ListMeta
	if to < len(in) {
		meta.Continue = strconv.Itoa(to)
		meta.RemainingItemCount = ptrTo(int64(len(in) - to))
	}
	return in[from:to], meta
}

func workloadService(t *testing.T, api *workloadAPI, id cluster.ID) (*Service, *clientBundle) {
	t.Helper()
	srv := httptest.NewServer(http.HandlerFunc(api.serve))
	t.Cleanup(srv.Close)
	cfg := &rest.Config{Host: srv.URL, QPS: -1, ContentConfig: rest.ContentConfig{ContentType: "application/json"}}
	wrapPerson(cfg, string(id))
	cs, err := kubernetes.NewForConfig(cfg)
	if err != nil {
		t.Fatal(err)
	}
	b := &clientBundle{clientset: cs, authz: cs.AuthorizationV1(), id: id, noInformers: true}
	s := &Service{cache: cache.New("", 0, 0, "")}
	s.defaultBundle.Store(b)
	return s, b
}

func testDeployment(namespace, name string, desired, available int32) appsv1.Deployment {
	d := appsv1.Deployment{ObjectMeta: metav1.ObjectMeta{
		Namespace: namespace, Name: name, CreationTimestamp: metav1.NewTime(time.Date(2026, 12, 26, 0, 0, 0, 0, time.UTC)),
		Annotations: map[string]string{"kubectl.kubernetes.io/last-applied-configuration": "secret-in-annotation"},
	}}
	d.Spec.Replicas = &desired
	d.Spec.Template.Spec.Containers = []corev1.Container{
		{Name: "app", Image: "registry/" + name + ":1", Env: []corev1.EnvVar{{Name: "TOKEN", Value: "secret-in-env"}}},
		{Name: "side", Image: "registry/proxy:2"},
	}
	d.Status = appsv1.DeploymentStatus{Replicas: desired, ReadyReplicas: available, AvailableReplicas: available, UpdatedReplicas: desired,
		Conditions: []appsv1.DeploymentCondition{{Type: appsv1.DeploymentAvailable, Status: corev1.ConditionTrue}}}
	return d
}

func manyDeployments(namespace string, n int) []appsv1.Deployment {
	out := make([]appsv1.Deployment, 0, n)
	for i := range n {
		out = append(out, testDeployment(namespace, fmt.Sprintf("d-%05d", i), 1, 1))
	}
	return out
}

func kindsAPI() *workloadAPI {
	five := int32(5)
	sts := appsv1.StatefulSet{ObjectMeta: metav1.ObjectMeta{Namespace: "a", Name: "db"}}
	sts.Spec.Replicas = &five
	sts.Spec.Template.Spec.Containers = []corev1.Container{{Image: "postgres:16"}}
	sts.Status = appsv1.StatefulSetStatus{ReadyReplicas: 3, AvailableReplicas: 2, UpdatedReplicas: 4}
	ds := appsv1.DaemonSet{ObjectMeta: metav1.ObjectMeta{Namespace: "a", Name: "agent"}}
	ds.Spec.Template.Spec.Containers = []corev1.Container{{Image: "agent:3"}}
	ds.Status = appsv1.DaemonSetStatus{DesiredNumberScheduled: 6, NumberReady: 4, NumberAvailable: 3, UpdatedNumberScheduled: 5}
	web := testDeployment("a", "web", 5, 3)
	web.Status.AvailableReplicas, web.Status.UpdatedReplicas = 2, 4
	return &workloadAPI{deployments: []appsv1.Deployment{web}, sets: []appsv1.StatefulSet{sts}, daemons: []appsv1.DaemonSet{ds}}
}

func workloadQuery(kind string) WorkloadPageQuery { return WorkloadPageQuery{Kind: kind, Limit: 500} }

var workloadKinds = []string{WorkloadDeployments, WorkloadStatefulSets, WorkloadDaemonSets}

// A page is one list as the caller: no watch, no review, nothing as kubeast:cache, and no informers are started.
func TestWorkloadPageOnlyListsAsTheCaller(t *testing.T) {
	passiveLimits(t, time.Second, 5*time.Second, 100)
	api := kindsAPI()
	s, b := workloadService(t, api, "default")
	cacheClient := fake.NewSimpleClientset()
	b.cacheClient, b.noInformers = cacheClient, false
	t.Cleanup(func() { _ = b.Close() })
	ctx := passiveCaller("default", "a@example.com")
	want := map[string]WorkloadListItem{
		WorkloadDeployments:  {Namespace: "a", Name: "web", Status: "Available", Desired: 5, Ready: 3, Updated: 4, Available: 2, Image: "registry/web:1", ImagesMore: 1, Health: "ok"},
		WorkloadStatefulSets: {Namespace: "a", Name: "db", Status: "Degraded", Desired: 5, Ready: 3, Updated: 4, Available: 2, Image: "postgres:16", Health: "warn"},
		WorkloadDaemonSets:   {Namespace: "a", Name: "agent", Status: "Degraded", Desired: 6, Ready: 4, Updated: 5, Available: 3, Image: "agent:3", Health: "warn"},
	}
	for _, kind := range workloadKinds {
		page, err := s.GetWorkloadPage(ctx, workloadQuery(kind))
		if err != nil || page.Total != 1 || !page.Passive {
			t.Fatalf("%s: %+v %v", kind, page, err)
		}
		got := *page.Items[0]
		got.CreatedAt, got.images = "", nil
		if w := want[kind]; fmt.Sprintf("%+v", got) != fmt.Sprintf("%+v", w) {
			t.Errorf("%s:\n got %+v\nwant %+v", kind, got, w)
		}
		body, _ := json.Marshal(page)
		if strings.Contains(string(body), "secret-in") || strings.Contains(string(body), "proxy:2") {
			t.Errorf("%s says more than the row: %s", kind, body)
		}
	}
	lists, other := api.seen()
	if want := []string{"deployments  a@example.com", "statefulsets  a@example.com", "daemonsets  a@example.com"}; !slices.Equal(lists, want) || len(other) != 0 {
		t.Errorf("lists %q, other requests %q", lists, other)
	}
	b.infMu.Lock()
	started := b.inf != nil
	b.infMu.Unlock()
	if started || len(cacheClient.Actions()) != 0 {
		t.Errorf("informers started: %v, %d requests as kubeast:cache", started, len(cacheClient.Actions()))
	}
}

// The row of one object says what the list screen's row of it says.
func TestWorkloadPageRowSaysWhatTheListSays(t *testing.T) {
	passiveLimits(t, time.Second, 5*time.Second, 100)
	api := kindsAPI()
	s, _ := workloadService(t, api, "default")
	ctx := passiveCaller("default", "u")
	for kind, c := range map[string]struct {
		all  func(context.Context) ([]map[string]interface{}, error)
		keys []string // desired, ready, updated, available
	}{
		WorkloadDeployments:  {s.GetAllDeployments, []string{"replicas", "ready_replicas", "updated_replicas", "available_replicas"}},
		WorkloadStatefulSets: {s.GetAllStatefulSets, []string{"replicas", "ready_replicas", "updated_replicas", "available_replicas"}},
		WorkloadDaemonSets:   {s.GetAllDaemonSets, []string{"desired", "ready", "updated", "available"}},
	} {
		rows, err := c.all(ctx)
		page, perr := s.GetWorkloadPage(ctx, workloadQuery(kind))
		if err != nil || perr != nil || len(rows) != 1 || len(page.Items) != 1 {
			t.Fatalf("%s: %v %v", kind, err, perr)
		}
		it, row := page.Items[0], rows[0]
		got := fmt.Sprint(it.Name, it.Namespace, it.Status, it.Image, it.CreatedAt, it.Desired, it.Ready, it.Updated, it.Available)
		want := fmt.Sprint(row["name"], row["namespace"], row["status"], row["image"], row["created_at"], row[c.keys[0]], row[c.keys[1]], row[c.keys[2]], row[c.keys[3]])
		if got != want {
			t.Errorf("%s: %s, the list says %s", kind, got, want)
		}
	}
}

func TestWorkloadPageSaysWhyARolloutStopped(t *testing.T) {
	passiveLimits(t, time.Second, 5*time.Second, 100)
	stopped := testDeployment("a", "web", 2, 1)
	stopped.Status.Conditions = []appsv1.DeploymentCondition{{Type: appsv1.DeploymentProgressing, Status: corev1.ConditionFalse, Reason: "ProgressDeadlineExceeded"}}
	s, _ := workloadService(t, &workloadAPI{deployments: []appsv1.Deployment{stopped}}, "default")
	page, err := s.GetWorkloadPage(passiveCaller("default", "u"), workloadQuery(WorkloadDeployments))
	if err != nil || len(page.Items) != 1 {
		t.Fatalf("%+v %v", page, err)
	}
	if it := page.Items[0]; it.Status != "Failed" || it.Reason != "ProgressDeadlineExceeded" {
		t.Errorf("status %q, reason %q", it.Status, it.Reason)
	}
}

// Past the cap the first page's remaining count ends the read: one list, and about as many as there are.
func TestWorkloadPageCap(t *testing.T) {
	if passiveWorkloadCap != 5_000 {
		t.Fatalf("the cap is %d", passiveWorkloadCap)
	}
	api := &workloadAPI{deployments: manyDeployments("a", 5_001)}
	s, _ := workloadService(t, api, "default")
	ctx := passiveCaller("default", "u")
	_, err := s.GetWorkloadPage(ctx, workloadQuery(WorkloadDeployments))
	var tooMany *TooManyWorkloadsError
	if !errors.As(err, &tooMany) || tooMany.Max != 5_000 || tooMany.About != 5_001 {
		t.Fatalf("%+v", err)
	}
	if lists, _ := api.seen(); len(lists) != 1 {
		t.Errorf("%d lists past the cap", len(lists))
	}
	api.deployments = api.deployments[:5_000]
	q := workloadQuery(WorkloadDeployments)
	page, err := s.GetWorkloadPage(ctx, q)
	if err != nil || page.Total != 5_000 || len(page.Items) != 500 {
		t.Fatalf("at the cap: %v", err)
	}
	if lists, _ := api.seen(); len(lists) != 1+10 {
		t.Errorf("%d lists in all", len(lists))
	}

	// two namespaces of a limited grant added up: no count of the whole
	api.deployments = append(manyDeployments("a", 3_000), manyDeployments("b", 2_001)...)
	_, err = s.GetWorkloadPage(passiveCaller("default", "g", "a", "b"), q)
	if !errors.As(err, &tooMany) || tooMany.About != 0 {
		t.Errorf("two namespaces: %+v", err)
	}
}

// The pods' places are the workloads' too, and a cluster that does not answer gives its place back.
func TestWorkloadPageSharesThePlaces(t *testing.T) {
	passiveLimits(t, 100*time.Millisecond, 200*time.Millisecond, 100)
	api := kindsAPI()
	s, _ := workloadService(t, api, "default")
	ctx := passiveCaller("default", "u")
	var held []func()
	for range passiveListsPerCluster {
		give, err := passiveLists.take(context.Background(), "default")
		if err != nil {
			t.Fatal(err)
		}
		held = append(held, give)
	}
	for _, kind := range workloadKinds {
		if _, err := s.GetWorkloadPage(ctx, workloadQuery(kind)); !errors.Is(err, ErrPassiveBusy) {
			t.Errorf("%s with the cluster's places taken: %v", kind, err)
		}
	}
	if lists, _ := api.seen(); len(lists) != 0 {
		t.Errorf("listed without a place: %q", lists)
	}
	for _, give := range held {
		give()
	}
	api.setHang(true)
	for _, kind := range workloadKinds {
		if _, err := s.GetWorkloadPage(ctx, workloadQuery(kind)); !errors.Is(err, ErrWorkloadsSlow) {
			t.Errorf("%s of a cluster that does not answer: %v", kind, err)
		}
	}
	// more reads than places went by, so each gave its own back
	api.setHang(false)
	if _, err := s.GetWorkloadPage(ctx, workloadQuery(WorkloadDeployments)); err != nil {
		t.Error(err)
	}
}

func TestWorkloadPageOfALimitedGrant(t *testing.T) {
	passiveLimits(t, time.Second, 5*time.Second, 100)
	api := &workloadAPI{deployments: []appsv1.Deployment{testDeployment("a", "web", 1, 1), testDeployment("b", "web", 1, 1), testDeployment("c", "web", 1, 1)}}
	s, _ := workloadService(t, api, "default")
	limited := passiveCaller("default", "g@example.com", "a", "b")
	q := workloadQuery(WorkloadDeployments)

	q.Namespace = "c"
	_, err := s.GetWorkloadPage(limited, q)
	if !apierrors.IsForbidden(err) || !strings.Contains(err.Error(), "deployments") {
		t.Errorf("outside the grant: %v", err)
	}
	if lists, other := api.seen(); len(lists)+len(other) != 0 {
		t.Errorf("asked the cluster: %q %q", lists, other)
	}

	q.Namespace = "a"
	page, err := s.GetWorkloadPage(limited, q)
	if err != nil || page.Total != 1 || page.NamespacesRead != 0 {
		t.Fatalf("a chosen namespace: %+v %v", page, err)
	}
	api.mu.Lock()
	api.lists = nil
	api.mu.Unlock()

	q.Namespace = ""
	page, err = s.GetWorkloadPage(limited, q)
	if err != nil || page.Total != 2 || page.NamespacesRead != 2 || len(page.NamespacesRefused) != 0 {
		t.Fatalf("%+v %v", page, err)
	}
	lists, _ := api.seen()
	slices.Sort(lists)
	if want := []string{"deployments a g@example.com", "deployments b g@example.com"}; !slices.Equal(lists, want) {
		t.Errorf("lists %q", lists)
	}

	api.refuse = func(ns string) bool { return ns == "b" }
	page, err = s.GetWorkloadPage(limited, q)
	if err != nil || page.Total != 1 || page.NamespacesRead != 1 || !slices.Equal(page.NamespacesRefused, []string{"b"}) {
		t.Errorf("one refused: %+v %v", page, err)
	}

	api.refuse = func(string) bool { return true }
	if _, err := s.GetWorkloadPage(passiveCaller("default", "w@example.com"), q); !apierrors.IsForbidden(err) {
		t.Errorf("refused: %v", err)
	}
}

func TestWorkloadPageSearchStateAndLimit(t *testing.T) {
	items := func() []*WorkloadListItem {
		return []*WorkloadListItem{
			{Namespace: "a", Name: "web", Status: "Available", Desired: 1, Available: 1, Health: "ok", images: []string{"nginx:1", "envoy:9"}},
			{Namespace: "b", Name: "web", Status: "Failed", Desired: 1, Health: "error", images: []string{"nginx:2"}},
			{Namespace: "shop", Name: "api", Status: "Progressing", Desired: 2, Available: 1, Health: "warn", images: []string{"api:1"}},
		}
	}
	for _, c := range []struct {
		name string
		q    WorkloadPageQuery
		want string
	}{
		{"name", WorkloadPageQuery{Search: " WEB ", Limit: 500}, "b/web a/web 2"},
		{"namespace", WorkloadPageQuery{Search: "shop", Limit: 500}, "shop/api 1"},
		{"a later image", WorkloadPageQuery{Search: "envoy", Limit: 500}, "a/web=envoy:9 1"},
		{"the first image", WorkloadPageQuery{Search: "nginx:1", Limit: 500}, "a/web 1"},
		{"an image of a row found by name", WorkloadPageQuery{Search: "api", Limit: 500}, "shop/api 1"},
		{"state", WorkloadPageQuery{State: "unavailable", Limit: 500}, "b/web 1"},
		{"limit", WorkloadPageQuery{Limit: 1}, "b/web 3"},
	} {
		c.q.Kind = WorkloadDeployments
		page := workloadPageOf(items(), c.q)
		var names []string
		for _, it := range page.Items {
			name := it.Namespace + "/" + it.Name
			if it.ImageMatch != "" {
				name += "=" + it.ImageMatch
			}
			names = append(names, name)
		}
		if got := fmt.Sprintf("%s %d", strings.Join(names, " "), page.Total); got != c.want {
			t.Errorf("%s: %s, want %s", c.name, got, c.want)
		}
	}
}

// The cases the screen's tests run too (frontend pages/fleet): one rule for the state cards and one order.
func workloadCases(t *testing.T) (c struct {
	States []struct {
		Note, Kind, Status, State, Health string
		Desired, Available                int32
	}
	Rows  []WorkloadListItem
	Sorts []struct {
		Sort, Dir string
		Want      []string
	}
}) {
	t.Helper()
	raw, err := os.ReadFile("../../../../frontend/src/pages/fleet/workload.cases.json")
	if err != nil {
		t.Fatal(err)
	}
	var doc struct {
		Rows []struct {
			CreatedAt string `json:"created_at"`
		}
	}
	if err := errors.Join(json.Unmarshal(raw, &c), json.Unmarshal(raw, &doc)); err != nil {
		t.Fatal(err)
	}
	for i := range doc.Rows {
		c.Rows[i].CreatedAt = doc.Rows[i].CreatedAt
	}
	return c
}

func TestWorkloadStateCases(t *testing.T) {
	cases := workloadCases(t)
	if len(cases.States) < 15 {
		t.Fatalf("%d cases", len(cases.States))
	}
	for _, c := range cases.States {
		state := workloadState(c.Kind, c.Status, c.Desired, c.Available)
		if state != c.State || workloadStateHealth(state) != c.Health {
			t.Errorf("%s (%s): %s %s, want %s %s", c.Note, c.Kind, state, workloadStateHealth(state), c.State, c.Health)
		}
		if !slices.Contains(WorkloadStateNames(c.Kind), state) {
			t.Errorf("%s: %s cannot be asked for", c.Note, state)
		}
	}
}

func TestWorkloadSortCases(t *testing.T) {
	cases := workloadCases(t)
	if len(cases.Sorts) != 2*len(WorkloadSortKeys) {
		t.Fatalf("%d orders for %d keys", len(cases.Sorts), len(WorkloadSortKeys))
	}
	for _, c := range cases.Sorts {
		rows := make([]*WorkloadListItem, len(cases.Rows))
		for i := range cases.Rows {
			rows[i] = &cases.Rows[i]
		}
		sortWorkloadItems(rows, c.Sort, c.Dir == "desc")
		var got []string
		for _, r := range rows {
			got = append(got, r.Namespace+"/"+r.Name)
		}
		if !slices.Equal(got, c.Want) {
			t.Errorf("%s %s: %q, want %q", c.Sort, c.Dir, got, c.Want)
		}
	}
}
