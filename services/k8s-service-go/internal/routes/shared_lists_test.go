package routes

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"slices"
	"sort"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/prometheus/client_golang/prometheus"

	authorizationv1 "k8s.io/api/authorization/v1"
	"k8s.io/client-go/kubernetes/scheme"

	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/cache"
	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/config"
	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/handler"
	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/k8s"
	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/sharedwatch"
	"github.com/junginho0901/kubeast/services/pkg/auth"
)

// cacheUser is the name kubeast:cache's requests carry.
const cacheUser = "kubeast:cache"

// listKinds are the kinds of sharedListRoutes as the stand-in API server lists them: the list's kind and what each
// object has besides its metadata.
var listKinds = map[string]struct{ kind, rest string }{
	"deployments":                     {"Deployment", `"spec":{"replicas":2,"selector":{"matchLabels":{"app":"web"}},"template":{"metadata":{"labels":{"app":"web"}},"spec":{"containers":[{"name":"c","image":"nginx:1.31"}]}}},"status":{"replicas":2,"readyReplicas":1,"availableReplicas":1,"updatedReplicas":2}`},
	"statefulsets":                    {"StatefulSet", `"spec":{"replicas":1,"serviceName":"db","selector":{"matchLabels":{"app":"db"}},"template":{"spec":{"containers":[{"name":"c","image":"postgres:18"}]}}},"status":{"replicas":1,"readyReplicas":1}`},
	"daemonsets":                      {"DaemonSet", `"spec":{"selector":{"matchLabels":{"app":"agent"}},"template":{"spec":{"containers":[{"name":"c","image":"agent:1"}]}}},"status":{"desiredNumberScheduled":3,"numberReady":3}`},
	"replicasets":                     {"ReplicaSet", `"spec":{"replicas":2,"selector":{"matchLabels":{"app":"web"}},"template":{"spec":{"containers":[{"name":"c","image":"nginx:1.31"}]}}},"status":{"replicas":2,"readyReplicas":2}`},
	"jobs":                            {"Job", `"spec":{"completions":1,"parallelism":1,"template":{"spec":{"containers":[{"name":"c","image":"busybox"}]}}},"status":{"succeeded":1,"startTime":"2026-11-01T00:00:00Z","completionTime":"2026-11-01T00:01:00Z"}`},
	"cronjobs":                        {"CronJob", `"spec":{"schedule":"*/5 * * * *","jobTemplate":{"spec":{"template":{"spec":{"containers":[{"name":"c","image":"busybox"}]}}}}},"status":{"lastScheduleTime":"2026-11-01T00:00:00Z"}`},
	"configmaps":                      {"ConfigMap", `"data":{"a":"1","b":"2"}`},
	"services":                        {"Service", `"spec":{"type":"ClusterIP","clusterIP":"10.96.0.10","ports":[{"name":"http","port":80,"protocol":"TCP"}],"selector":{"app":"web"}}`},
	"endpoints":                       {"Endpoints", `"subsets":[{"addresses":[{"ip":"10.0.0.1"}],"ports":[{"port":80}]}]`},
	"endpointslices":                  {"EndpointSlice", `"addressType":"IPv4","endpoints":[{"addresses":["10.0.0.1"],"conditions":{"ready":true}}],"ports":[{"port":80}]`},
	"ingresses":                       {"Ingress", `"spec":{"rules":[{"host":"web.example.com","http":{"paths":[{"path":"/","pathType":"Prefix","backend":{"service":{"name":"web","port":{"number":80}}}}]}}]}`},
	"networkpolicies":                 {"NetworkPolicy", `"spec":{"podSelector":{},"policyTypes":["Ingress"]}`},
	"serviceaccounts":                 {"ServiceAccount", `"secrets":[{"name":"token"}]`},
	"roles":                           {"Role", `"rules":[{"apiGroups":[""],"resources":["pods"],"verbs":["get"]}]`},
	"rolebindings":                    {"RoleBinding", `"roleRef":{"apiGroup":"rbac.authorization.k8s.io","kind":"Role","name":"r"},"subjects":[{"kind":"User","name":"u"}]`},
	"horizontalpodautoscalers":        {"HorizontalPodAutoscaler", `"spec":{"minReplicas":1,"maxReplicas":3,"scaleTargetRef":{"apiVersion":"apps/v1","kind":"Deployment","name":"web"}},"status":{"currentReplicas":1,"desiredReplicas":1}`},
	"poddisruptionbudgets":            {"PodDisruptionBudget", `"spec":{"minAvailable":1,"selector":{"matchLabels":{"app":"web"}}},"status":{"currentHealthy":2,"desiredHealthy":1,"disruptionsAllowed":1,"expectedPods":2}`},
	"resourcequotas":                  {"ResourceQuota", `"spec":{"hard":{"pods":"10"}},"status":{"hard":{"pods":"10"},"used":{"pods":"2"}}`},
	"limitranges":                     {"LimitRange", `"spec":{"limits":[{"type":"Container","default":{"cpu":"500m"}}]}`},
	"leases":                          {"Lease", `"spec":{"holderIdentity":"node-1","leaseDurationSeconds":40,"renewTime":"2026-11-01T00:00:00.000000Z"}`},
	"persistentvolumeclaims":          {"PersistentVolumeClaim", `"spec":{"accessModes":["ReadWriteOnce"],"storageClassName":"standard","resources":{"requests":{"storage":"1Gi"}},"volumeName":"pv-1"},"status":{"phase":"Bound","capacity":{"storage":"1Gi"}}`},
	"persistentvolumes":               {"PersistentVolume", `"spec":{"capacity":{"storage":"1Gi"},"accessModes":["ReadWriteOnce"],"persistentVolumeReclaimPolicy":"Delete","storageClassName":"standard","claimRef":{"namespace":"shop","name":"data"}},"status":{"phase":"Bound"}`},
	"storageclasses":                  {"StorageClass", `"provisioner":"rancher.io/local-path","reclaimPolicy":"Delete","volumeBindingMode":"WaitForFirstConsumer"`},
	"volumeattachments":               {"VolumeAttachment", `"spec":{"attacher":"csi.example.com","nodeName":"node-1","source":{"persistentVolumeName":"pv-1"}},"status":{"attached":true}`},
	"ingressclasses":                  {"IngressClass", `"spec":{"controller":"k8s.io/ingress-nginx"}`},
	"priorityclasses":                 {"PriorityClass", `"value":1000,"globalDefault":false,"description":"d"`},
	"runtimeclasses":                  {"RuntimeClass", `"handler":"runc"`},
	"customresourcedefinitions":       {"CustomResourceDefinition", `"spec":{"group":"example.com","names":{"plural":"widgets","singular":"widget","kind":"Widget"},"scope":"Namespaced","versions":[{"name":"v1","served":true,"storage":true}]}`},
	"validatingwebhookconfigurations": {"ValidatingWebhookConfiguration", `"webhooks":[{"name":"v.example.com","sideEffects":"None","admissionReviewVersions":["v1"],"clientConfig":{"url":"https://v.example.com"}}]`},
	"mutatingwebhookconfigurations":   {"MutatingWebhookConfiguration", `"webhooks":[{"name":"m.example.com","sideEffects":"None","admissionReviewVersions":["v1"],"clientConfig":{"url":"https://m.example.com"}}]`},
	"clusterroles":                    {"ClusterRole", `"rules":[{"apiGroups":[""],"resources":["pods"],"verbs":["list"]}]`},
	"clusterrolebindings":             {"ClusterRoleBinding", `"roleRef":{"apiGroup":"rbac.authorization.k8s.io","kind":"ClusterRole","name":"view"},"subjects":[{"kind":"Group","name":"g"}]`},
}

// listAPI is an API server that lists every kind of listKinds the same for whoever may list it (deny says who may
// not), with objects named for the version it had when a list came; it answers each SelfSubjectAccessReview by allow,
// keeps whom each list went as, and holds a list as hold's user until hold is closed.
type listAPI struct {
	allow func(user string, ra authorizationv1.ResourceAttributes) bool
	deny  func(user, path string) bool
	delay time.Duration

	version atomic.Int64
	mu      sync.Mutex
	lists   []string // "<user> <path>"
	reviews []string // "<user> <namespace>"
	hold    chan struct{}
	holdFor string
}

func newListAPI() *listAPI {
	a := &listAPI{allow: func(string, authorizationv1.ResourceAttributes) bool { return true }}
	a.version.Store(1)
	return a
}

func (a *listAPI) holdLists(user string) chan struct{} {
	a.mu.Lock()
	defer a.mu.Unlock()
	a.hold, a.holdFor = make(chan struct{}), user
	return a.hold
}

func (a *listAPI) listsOf(user string) []string {
	a.mu.Lock()
	defer a.mu.Unlock()
	var out []string
	for _, l := range a.lists {
		if u, path, _ := strings.Cut(l, " "); u == user {
			out = append(out, path)
		}
	}
	return out
}

func (a *listAPI) allLists() []string {
	a.mu.Lock()
	defer a.mu.Unlock()
	return slices.Clone(a.lists)
}

func (a *listAPI) reviewed(user string) bool {
	a.mu.Lock()
	defer a.mu.Unlock()
	for _, r := range a.reviews {
		if strings.HasPrefix(r, user+" ") {
			return true
		}
	}
	return false
}

func (a *listAPI) forget() {
	a.mu.Lock()
	defer a.mu.Unlock()
	a.lists, a.reviews = nil, nil
}

func (a *listAPI) serve(w http.ResponseWriter, r *http.Request) {
	user := r.Header.Get(auth.HeaderImpersonateUser)
	w.Header().Set("Content-Type", "application/json")
	if strings.HasSuffix(r.URL.Path, "/selfsubjectaccessreviews") {
		body, _ := io.ReadAll(r.Body)
		review := &authorizationv1.SelfSubjectAccessReview{}
		if _, _, err := scheme.Codecs.UniversalDeserializer().Decode(body, nil, review); err != nil || review.Spec.ResourceAttributes == nil {
			http.Error(w, "unreadable review", http.StatusBadRequest)
			return
		}
		a.mu.Lock()
		a.reviews = append(a.reviews, user+" "+review.Spec.ResourceAttributes.Namespace)
		a.mu.Unlock()
		review.APIVersion, review.Kind = "authorization.k8s.io/v1", "SelfSubjectAccessReview"
		review.Status.Allowed = a.allow(user, *review.Spec.ResourceAttributes)
		_ = json.NewEncoder(w).Encode(review)
		return
	}
	parts := strings.Split(strings.Trim(r.URL.Path, "/"), "/")
	resource := parts[len(parts)-1]
	kind, ok := listKinds[resource]
	if !ok || r.Method != http.MethodGet {
		w.WriteHeader(http.StatusNotFound)
		return
	}
	version := a.version.Load()
	a.mu.Lock()
	a.lists = append(a.lists, user+" "+r.URL.Path)
	hold := a.hold
	if a.holdFor != user {
		hold = nil
	}
	a.mu.Unlock()
	if hold != nil {
		select {
		case <-hold:
		case <-r.Context().Done():
			return
		}
	}
	time.Sleep(a.delay)
	if a.deny != nil && a.deny(user, r.URL.Path) {
		w.WriteHeader(http.StatusForbidden)
		_, _ = fmt.Fprintf(w, `{"kind":"Status","apiVersion":"v1","status":"Failure","reason":"Forbidden","code":403,"message":"%s cannot list resource %q"}`, user, resource)
		return
	}
	apiVersion := "v1"
	if parts[0] == "apis" {
		apiVersion = parts[1] + "/" + parts[2]
	}
	namespaces := []string{""}
	if i := slices.Index(parts, "namespaces"); i >= 0 && i+1 < len(parts)-1 {
		namespaces = []string{parts[i+1]}
	} else if sharedwatch.Kinds[resource] == sharedwatch.GroupNamespaced {
		namespaces = []string{"shop", "tools"}
	}
	var items []string
	for _, ns := range namespaces {
		for i := range 2 {
			meta := fmt.Sprintf(`"name":"obj-v%d-%d","uid":"u-%d-%s-%d","resourceVersion":"%d","creationTimestamp":"2026-10-01T00:00:00Z","labels":{"app":"web"},"annotations":{"note":"n"}`, version, i, version, ns, i, version)
			if ns != "" {
				meta += fmt.Sprintf(`,"namespace":%q`, ns)
			}
			items = append(items, fmt.Sprintf(`{"apiVersion":%q,"kind":%q,"metadata":{%s},%s}`, apiVersion, kind.kind, meta, kind.rest))
		}
	}
	_, _ = fmt.Fprintf(w, `{"apiVersion":%q,"kind":"%sList","metadata":{"resourceVersion":"%d"},"items":[%s]}`, apiVersion, kind.kind, version, strings.Join(items, ","))
}

// listSwitch is a switch reading one snapshot.
type listSwitch struct{ snap *sharedwatch.Snapshot }

func (s listSwitch) Now() *sharedwatch.Snapshot { return s.snap }

// listReadsOn are the chart's limits with every group and the list reads on.
var listReadsOn = sharedwatch.Limits{Enabled: true, Nodes: true, ClusterScoped: true, Namespaced: true, ListReads: true}

// listRouter is the list routes behind the sign-in and cluster middleware, the list reads read once under sw (nil:
// listReads off). A request names its person in X-Test-User and a grant limited to namespaces in X-Test-Scope.
func listRouter(t *testing.T, api *listAPI, sw handler.SharedListSwitch) *httptest.Server {
	t.Helper()
	apiSrv := httptest.NewServer(http.HandlerFunc(api.serve))
	t.Cleanup(apiSrv.Close)
	svc, err := k8s.NewService(context.Background(), apiCluster{url: apiSrv.URL}, false, cache.New("", 0, 0, ""), k8s.ServiceOptions{Impersonation: true, NoInformers: true})
	if err != nil {
		t.Fatal(err)
	}
	h := handler.New(svc, config.Config{}, nil)
	if sw != nil {
		h.SetSharedListReads(sw)
	}
	r := chi.NewRouter()
	r.Use(func(next http.Handler) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, req *http.Request) {
			user := req.Header.Get("X-Test-User")
			p := auth.TokenPayload{UserID: "id-" + user, Email: user, Perms: auth.PermissionMatrix{"alpha": {"resource.*.read"}}, Roles: map[string]string{"alpha": "Read"}}
			if scope := req.Header.Get("X-Test-Scope"); scope != "" {
				p.Namespaces = map[string][]string{"alpha": strings.Split(scope, ",")}
			}
			next.ServeHTTP(w, req.WithContext(auth.WithPayload(req.Context(), p)))
		})
	})
	r.Use(h.ClusterMiddleware)
	shared := sharingReads(r, h)
	RegisterWorkloads(shared, h)
	RegisterNetwork(shared, h)
	RegisterStorage(shared, h)
	RegisterSecurity(shared, h)
	RegisterConfiguration(shared, h)
	RegisterCustomResources(shared, h)
	srv := httptest.NewServer(r)
	t.Cleanup(srv.Close)
	return srv
}

func listAsk(t *testing.T, srv *httptest.Server, user, scope, path string) answer {
	t.Helper()
	req, err := http.NewRequest(http.MethodGet, srv.URL+path, nil)
	if err != nil {
		t.Fatal(err)
	}
	req.Header.Set("X-Test-User", user)
	if scope != "" {
		req.Header.Set("X-Test-Scope", scope)
	}
	res, err := srv.Client().Do(req)
	if err != nil {
		t.Errorf("%s %s: %v", user, path, err)
		return answer{}
	}
	defer res.Body.Close()
	b, _ := io.ReadAll(res.Body)
	return answer{status: res.StatusCode, body: string(b)}
}

// crowd asks path as each of users at once.
func crowd(t *testing.T, srv *httptest.Server, path string, users ...string) []answer {
	t.Helper()
	answers := make([]answer, len(users))
	var wg sync.WaitGroup
	for i, u := range users {
		wg.Add(1)
		go func() {
			defer wg.Done()
			answers[i] = listAsk(t, srv, u, "", path)
		}()
	}
	wg.Wait()
	return answers
}

func people(n int) []string {
	out := make([]string, n)
	for i := range out {
		out[i] = fmt.Sprintf("p%d@example.com", i)
	}
	return out
}

func listPath(route string) string {
	return strings.Replace(route, "{namespace}", "shop", 1) + "?force_refresh=false"
}

// listReadCounts sums kubeast_shared_list_reads_total by result.
func listReadCounts(t *testing.T) map[string]float64 {
	t.Helper()
	reg := prometheus.NewRegistry()
	reg.MustRegister(handler.SharedListCollectors()...)
	families, err := reg.Gather()
	if err != nil {
		t.Fatal(err)
	}
	out := map[string]float64{}
	for _, f := range families {
		for _, m := range f.GetMetric() {
			for _, l := range m.GetLabel() {
				if l.GetName() == "result" {
					out[l.GetValue()] += m.GetCounter().GetValue()
				}
			}
		}
	}
	return out
}

// Every kind of the shared live lists has its list routes in the table or a reason in the other, never both; each
// route of the table is a GET route of the server, of a kind of the switch, outside the reads shared by claims, and a
// namespaced kind has both its namespace's list and the list of every namespace.
func TestEverySharedListKindHasItsRoutesOrAReason(t *testing.T) {
	byKind := map[string][]string{}
	for route, share := range sharedListRoutes {
		if _, ok := sharedwatch.Kinds[share.Kind]; !ok {
			t.Errorf("%s: %q is no kind of the shared live lists", route, share.Kind)
		}
		if sharedReadRoutes[route] {
			t.Errorf("%s is shared by claims too", route)
		}
		byKind[share.Kind] = append(byKind[share.Kind], route)
	}
	for kind, group := range sharedwatch.Kinds {
		routes, reason := byKind[kind], notSharedListKinds[kind]
		switch {
		case len(routes) > 0 && reason != "":
			t.Errorf("%s has routes %v and a reason", kind, routes)
		case len(routes) == 0 && reason == "":
			t.Errorf("%s has no route and no reason", kind)
		case len(routes) > 0:
			ns := slices.IndexFunc(routes, func(r string) bool { return strings.Contains(r, "{namespace}") }) >= 0
			all := slices.IndexFunc(routes, func(r string) bool { return !strings.Contains(r, "{namespace}") }) >= 0
			if group == sharedwatch.GroupNamespaced && (!ns || !all) {
				t.Errorf("%s: routes %v, want a namespace's list and every namespace's", kind, routes)
			}
			if group == sharedwatch.GroupClusterScoped && ns {
				t.Errorf("%s: a kind of no namespace has a namespace's route %v", kind, routes)
			}
			if _, ok := listKinds[kind]; !ok {
				t.Errorf("%s has no list in the stand-in API server", kind)
			}
		}
	}
	for kind := range notSharedListKinds {
		if _, ok := sharedwatch.Kinds[kind]; !ok {
			t.Errorf("not shared: %q is no kind of the shared live lists", kind)
		}
	}
	seen := map[string]bool{}
	if err := chi.Walk(fullRouter(t), func(method, route string, _ http.Handler, _ ...func(http.Handler) http.Handler) error {
		if method == http.MethodGet {
			seen[route] = true
		}
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	for route := range sharedListRoutes {
		if !seen[route] {
			t.Errorf("%s is no GET route", route)
		}
	}
}

// A crowd answered by one read as kubeast:cache gets, on every route of the table, the bytes each person's own read
// gives, and two people's own reads give the same bytes: no row holds anything of who asked.
func TestASharedListIsWhatEachPersonsOwnReadGives(t *testing.T) {
	api := newListAPI()
	api.delay = 40 * time.Millisecond
	own := listRouter(t, api, nil)
	shared := listRouter(t, api, listSwitch{sharedwatch.NewSnapshot(listReadsOn, sharedwatch.Off{}, 1)})
	routes := make([]string, 0, len(sharedListRoutes))
	for route := range sharedListRoutes {
		routes = append(routes, route)
	}
	sort.Strings(routes)
	for _, route := range routes {
		path := listPath(route)
		alice, bob := listAsk(t, own, "alice@example.com", "", path), listAsk(t, own, "bob@example.com", "", path)
		if alice.status != http.StatusOK || !strings.Contains(alice.body, "obj-v1-0") {
			t.Fatalf("%s: alice's own read %d %.200s", route, alice.status, alice.body)
		}
		if bob.body != alice.body {
			t.Errorf("%s: two people's own reads differ:\n%s\n%s", route, alice.body, bob.body)
		}
		api.forget()
		for i, a := range crowd(t, shared, path, people(8)...) {
			if a.status != http.StatusOK || a.body != alice.body {
				t.Errorf("%s: person %d got %d %.300s, want the own read's bytes", route, i, a.status, a.body)
			}
		}
		if len(api.listsOf(cacheUser)) == 0 {
			t.Errorf("%s: no read as kubeast:cache for the crowd (lists %v)", route, api.allLists())
		}
		if n := len(api.allLists()); n > 4 {
			t.Errorf("%s: %d lists for 8 people at once, want at most 4: %v", route, n, api.allLists())
		}
	}
}

// A person the cluster does not let list the kind there reads as themselves and gets the cluster's refusal, while the
// others asking at the same moment are answered from one read; nobody's answer reaches another list.
func TestAPersonTheClusterRefusesIsNeverAnsweredFromTheSharedList(t *testing.T) {
	api := newListAPI()
	api.delay = 40 * time.Millisecond
	api.allow = func(user string, ra authorizationv1.ResourceAttributes) bool {
		return user != "bob@example.com" || ra.Namespace == "shop"
	}
	api.deny = func(user, path string) bool {
		return user == "bob@example.com" && !strings.Contains(path, "/namespaces/shop/")
	}
	srv := listRouter(t, api, listSwitch{sharedwatch.NewSnapshot(listReadsOn, sharedwatch.Off{}, 1)})
	for _, path := range []string{"/api/v1/namespaces/tools/deployments?force_refresh=false", "/api/v1/deployments/all", "/api/v1/clusterroles"} {
		api.forget()
		users := append(people(6), "bob@example.com")
		answers := crowd(t, srv, path, users...)
		for i, a := range answers[:6] {
			if a.status != http.StatusOK || a.body != answers[0].body {
				t.Errorf("%s: person %d got %d %.200s", path, i, a.status, a.body)
			}
		}
		if bob := answers[6]; bob.status != http.StatusForbidden || strings.Contains(bob.body, "obj-v1") {
			t.Errorf("%s: bob got %d %.300s, want the cluster's refusal", path, bob.status, bob.body)
		}
		if len(api.listsOf("bob@example.com")) == 0 {
			t.Errorf("%s: bob did not read as himself", path)
		}
	}
	// and a namespace bob may list answers him with the others
	api.forget()
	for i, a := range crowd(t, srv, "/api/v1/namespaces/shop/deployments", append(people(4), "bob@example.com")...) {
		if a.status != http.StatusOK || !strings.Contains(a.body, `"namespace":"shop"`) {
			t.Errorf("shop: person %d got %d %.200s", i, a.status, a.body)
		}
	}
}

// A person whose grant was taken away, and whose own read the cluster then refused, is not answered from a shared list
// when they next read it with others within the minute the answer that let them in is kept: the 403 dropped it, so they
// are asked again, refused, and read as themselves.
func TestAPersonRefusedOnTheirOwnReadIsNotAnsweredFromASharedListAfter(t *testing.T) {
	const gina, first, second = "gina@example.com", "first@example.com", "second@example.com"
	var revoked atomic.Bool
	api := newListAPI()
	api.allow = func(user string, _ authorizationv1.ResourceAttributes) bool { return user != gina || !revoked.Load() }
	api.deny = func(user, _ string) bool { return user == gina && revoked.Load() }
	srv := listRouter(t, api, listSwitch{sharedwatch.NewSnapshot(listReadsOn, sharedwatch.Off{}, 1)})
	const path = "/api/v1/namespaces/shop/deployments?force_refresh=false"
	if a := listAsk(t, srv, gina, "", path); a.status != http.StatusOK {
		t.Fatalf("gina before the grant was taken: %d %.200s", a.status, a.body)
	}
	revoked.Store(true)
	if a := listAsk(t, srv, gina, "", path); a.status != http.StatusForbidden {
		t.Fatalf("gina alone after the grant was taken: %d %.200s, want the cluster's 403", a.status, a.body)
	}
	waitFor := func(what string, ok func() bool) {
		t.Helper()
		deadline := time.Now().Add(5 * time.Second)
		for !ok() {
			if time.Now().After(deadline) {
				t.Fatalf("waited 5 s for %s", what)
			}
			time.Sleep(5 * time.Millisecond)
		}
		time.Sleep(50 * time.Millisecond) // past the review, into the wait for the read
	}
	alone := api.holdLists(first)
	got := make(chan answer, 2)
	go func() { got <- listAsk(t, srv, first, "", path) }()
	waitFor("the first person's own read", func() bool { return len(api.listsOf(first)) == 1 })
	go func() { got <- listAsk(t, srv, second, "", path) }()
	waitFor("the second person's question", func() bool { return api.reviewed(second) })
	ginas := make(chan answer, 1)
	go func() { ginas <- listAsk(t, srv, gina, "", path) }()
	var g answer
	select {
	case g = <-ginas:
	case <-time.After(300 * time.Millisecond): // waiting with the second person for the one read
	}
	close(alone)
	if g.status == 0 {
		g = <-ginas
	}
	for range 2 {
		if a := <-got; a.status != http.StatusOK || !strings.Contains(a.body, "obj-v1-0") {
			t.Errorf("a person who may list it: %d %.200s", a.status, a.body)
		}
	}
	if g.status != http.StatusForbidden || strings.Contains(g.body, "obj-v1") {
		t.Errorf("gina with the others after her own 403: %d %.300s, want the cluster's 403 and no rows", g.status, g.body)
	}
	if n := len(api.listsOf(gina)); n != 3 {
		t.Errorf("gina read %d times as herself, want 3: %v", n, api.allLists())
	}
	if n := len(api.listsOf(cacheUser)); n != 1 {
		t.Errorf("%d reads as kubeast:cache, want 1: %v", n, api.allLists())
	}
}

// Crowds on two namespaces' lists, every namespace's list and two queries of one list at the same moment are each
// answered by a read of their own: no answer reaches a list of another place or another query.
func TestASharedListNeverAnswersAnotherPlaceOrQuery(t *testing.T) {
	api := newListAPI()
	api.delay = 60 * time.Millisecond
	srv := listRouter(t, api, listSwitch{sharedwatch.NewSnapshot(listReadsOn, sharedwatch.Off{}, 1)})
	paths := map[string][]string{
		"/api/v1/namespaces/shop/configmaps?force_refresh=false":  {"shop"},
		"/api/v1/namespaces/tools/configmaps?force_refresh=false": {"tools"},
		"/api/v1/configmaps/all?force_refresh=false":              {"shop", "tools"},
		"/api/v1/namespaces/shop/configmaps?force_refresh=true":   {"shop"},
	}
	type got struct {
		path string
		a    answer
	}
	answers := make(chan got, 64)
	var wg sync.WaitGroup
	for path := range paths {
		for _, u := range people(6) {
			wg.Add(1)
			go func() {
				defer wg.Done()
				answers <- got{path, listAsk(t, srv, u, "", path)}
			}()
		}
	}
	wg.Wait()
	close(answers)
	bodies := map[string]map[string]bool{}
	for g := range answers {
		if g.a.status != http.StatusOK {
			t.Errorf("%s: %d %.200s", g.path, g.a.status, g.a.body)
			continue
		}
		var rows []map[string]any
		if err := json.Unmarshal([]byte(g.a.body), &rows); err != nil {
			t.Fatalf("%s: %v", g.path, err)
		}
		seen := map[string]bool{}
		for _, row := range rows {
			seen[fmt.Sprint(row["namespace"])] = true
		}
		var namespaces []string
		for ns := range seen {
			namespaces = append(namespaces, ns)
		}
		sort.Strings(namespaces)
		if !slices.Equal(namespaces, paths[g.path]) {
			t.Errorf("%s: rows of %v, want %v", g.path, namespaces, paths[g.path])
		}
		if bodies[g.path] == nil {
			bodies[g.path] = map[string]bool{}
		}
		bodies[g.path][g.a.body] = true
	}
	for path, b := range bodies {
		if len(b) != 1 {
			t.Errorf("%s: %d different answers at one moment", path, len(b))
		}
	}
	// the two queries of one list are two reads as kubeast:cache, not one
	shop := 0
	for _, l := range api.listsOf(cacheUser) {
		if l == "/api/v1/namespaces/shop/configmaps" {
			shop++
		}
	}
	if shop < 2 {
		t.Errorf("%d reads of shop's ConfigMaps as kubeast:cache for two queries at once: %v", shop, api.allLists())
	}
}

// A read started before a person asked does not answer them: the person who came while one read as kubeast:cache was
// under way, after the objects changed, gets the next read, which lists them as they are now.
func TestASharedListReadStartedBeforeAPersonAskedDoesNotAnswerThem(t *testing.T) {
	api := newListAPI()
	srv := listRouter(t, api, listSwitch{sharedwatch.NewSnapshot(listReadsOn, sharedwatch.Off{}, 1)})
	const path = "/api/v1/namespaces/shop/configmaps?force_refresh=false"
	waitFor := func(what string, ok func() bool) {
		t.Helper()
		deadline := time.Now().Add(5 * time.Second)
		for !ok() {
			if time.Now().After(deadline) {
				t.Fatalf("waited 5 s for %s", what)
			}
			time.Sleep(5 * time.Millisecond)
		}
		time.Sleep(50 * time.Millisecond) // past the review, into the wait for the read
	}
	alone := api.holdLists("first@example.com")
	got := make(chan answer, 3)
	go func() { got <- listAsk(t, srv, "first@example.com", "", path) }()
	waitFor("the first person's own read", func() bool { return len(api.listsOf("first@example.com")) == 1 })
	var second, third answer
	var wg sync.WaitGroup
	wg.Add(2)
	go func() { defer wg.Done(); second = listAsk(t, srv, "second@example.com", "", path) }()
	waitFor("the second person's question", func() bool { return api.reviewed("second@example.com") })
	shared := api.holdLists(cacheUser)
	close(alone)
	waitFor("the read as kubeast:cache", func() bool { return len(api.listsOf(cacheUser)) == 1 })
	api.version.Store(2)
	go func() { defer wg.Done(); third = listAsk(t, srv, "third@example.com", "", path) }()
	waitFor("the third person's question", func() bool { return api.reviewed("third@example.com") })
	close(shared)
	wg.Wait()
	first := <-got
	if first.status != http.StatusOK || !strings.Contains(first.body, "obj-v1-0") {
		t.Errorf("first: %d %.200s", first.status, first.body)
	}
	if second.status != http.StatusOK || !strings.Contains(second.body, "obj-v1-0") {
		t.Errorf("second, who came before the read started: %d %.200s", second.status, second.body)
	}
	if third.status != http.StatusOK || !strings.Contains(third.body, "obj-v2-0") || strings.Contains(third.body, "obj-v1") {
		t.Errorf("third, who came after the read started and the objects changed: %d %.200s", third.status, third.body)
	}
	if n := len(api.listsOf(cacheUser)); n != 2 {
		t.Errorf("%d reads as kubeast:cache, want 2: %v", n, api.allLists())
	}
}

// Who asks for more than the plain list, with a grant limited to namespaces across the cluster, or while the switch
// turns the kind off reads as themselves; with listReads off the read goes straight to the handler and nothing counts.
func TestASharedListLeavesWhoAsksForMoreIsLimitedOrIsSwitchedOffToReadAsThemselves(t *testing.T) {
	api := newListAPI()
	api.delay = 30 * time.Millisecond
	on := listRouter(t, api, listSwitch{sharedwatch.NewSnapshot(listReadsOn, sharedwatch.Off{}, 1)})
	cases := []struct {
		name, scope, path string
		srv               *httptest.Server
	}{
		{"a label selector", "", "/api/v1/namespaces/shop/deployments?labelSelector=app%3Dweb", on},
		{"a page", "", "/api/v1/namespaces/shop/deployments?limit=1", on},
		{"the PVCs' usage named", "", "/api/v1/namespaces/shop/pvcs?usage=false", on},
		{"every namespace, a grant of namespaces", "shop", "/api/v1/deployments/all", on},
		{"a kind of no namespace, a grant of namespaces", "shop", "/api/v1/clusterroles", on},
		{"the kind turned off", "", "/api/v1/namespaces/shop/deployments", listRouter(t, api, listSwitch{sharedwatch.NewSnapshot(listReadsOn, sharedwatch.Off{Kinds: []string{"deployments"}}, 2)})},
		{"the list reads turned off", "", "/api/v1/namespaces/shop/deployments", listRouter(t, api, listSwitch{sharedwatch.NewSnapshot(listReadsOn, sharedwatch.Off{ListReads: true}, 2)})},
		{"its group turned off", "", "/api/v1/storageclasses", listRouter(t, api, listSwitch{sharedwatch.NewSnapshot(listReadsOn, sharedwatch.Off{Groups: []string{sharedwatch.GroupClusterScoped}}, 2)})},
		{"the cluster turned off", "", "/api/v1/namespaces/shop/services", listRouter(t, api, listSwitch{sharedwatch.NewSnapshot(listReadsOn, sharedwatch.Off{Clusters: []string{"alpha"}}, 2)})},
		{"the switch not read yet", "", "/api/v1/namespaces/shop/services", listRouter(t, api, listSwitch{sharedwatch.Unread(listReadsOn)})},
		{"listReads off in the chart", "", "/api/v1/namespaces/shop/services", listRouter(t, api, listSwitch{sharedwatch.NewSnapshot(sharedwatch.Limits{Enabled: true, Nodes: true, ClusterScoped: true, Namespaced: true}, sharedwatch.Off{}, 1)})},
	}
	for _, c := range cases {
		api.forget()
		var wg sync.WaitGroup
		for _, u := range people(4) {
			wg.Add(1)
			go func() {
				defer wg.Done()
				if a := listAsk(t, c.srv, u, c.scope, c.path); a.status != http.StatusOK {
					t.Errorf("%s: %s got %d %.200s", c.name, u, a.status, a.body)
				}
			}()
		}
		wg.Wait()
		if reads := api.listsOf(cacheUser); len(reads) > 0 {
			t.Errorf("%s: read as kubeast:cache %v", c.name, reads)
		}
		for _, u := range people(4) {
			if len(api.listsOf(u)) == 0 {
				t.Errorf("%s: %s did not read as themselves", c.name, u)
			}
		}
	}

	before := listReadCounts(t)
	off := listRouter(t, api, nil)
	api.forget()
	for _, route := range []string{"/api/v1/namespaces/shop/deployments", "/api/v1/deployments/all", "/api/v1/crds"} {
		for _, a := range crowd(t, off, route, people(4)...) {
			if a.status != http.StatusOK {
				t.Errorf("off: %s %d", route, a.status)
			}
		}
	}
	if reads := api.listsOf(cacheUser); len(reads) > 0 {
		t.Errorf("off: read as kubeast:cache %v", reads)
	}
	if after := listReadCounts(t); fmt.Sprint(after) != fmt.Sprint(before) {
		t.Errorf("off: the counts moved from %v to %v", before, after)
	}
}

// A read as kubeast:cache that the cluster refuses leaves everyone who waited for it to read as themselves, each
// answered as their own read is.
func TestAFailedSharedListReadLeavesEachPersonToReadAsThemselves(t *testing.T) {
	api := newListAPI()
	api.delay = 40 * time.Millisecond
	api.deny = func(user, _ string) bool { return user == cacheUser }
	srv := listRouter(t, api, listSwitch{sharedwatch.NewSnapshot(listReadsOn, sharedwatch.Off{}, 1)})
	const path = "/api/v1/namespaces/shop/roles"
	lone := listAsk(t, listRouter(t, api, nil), "alice@example.com", "", path)
	api.forget()
	before := listReadCounts(t)
	users := people(6)
	for i, a := range crowd(t, srv, path, users...) {
		if a.status != http.StatusOK || a.body != lone.body {
			t.Errorf("person %d got %d %.200s, want their own read's", i, a.status, a.body)
		}
	}
	if len(api.listsOf(cacheUser)) == 0 {
		t.Fatalf("no read as kubeast:cache was tried: %v", api.allLists())
	}
	for _, u := range users {
		if len(api.listsOf(u)) != 1 {
			t.Errorf("%s read %v, want once as themselves", u, api.listsOf(u))
		}
	}
	after := listReadCounts(t)
	if after["ran"] != before["ran"] || after["joined"] != before["joined"] {
		t.Errorf("a failed read counted as an answer: %v → %v", before, after)
	}
}
