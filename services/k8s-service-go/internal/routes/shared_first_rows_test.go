package routes

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"sort"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/go-chi/chi/v5"

	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/cache"
	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/config"
	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/handler"
	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/k8s"
	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/sharedwatch"
	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/ws"
	"github.com/junginho0901/kubeast/services/pkg/auth"
	"github.com/junginho0901/kubeast/services/pkg/cluster"
)

// firstRowsOn are the chart's limits with every group, the list reads and the first rows on.
var firstRowsOn = sharedwatch.Limits{Enabled: true, Nodes: true, ClusterScoped: true, Namespaced: true, ListReads: true, FirstRows: true}

// firstRowsServer is listRouter with the first rows on, its handler, and the stand-in API server's handler api (which
// may wrap a listAPI's).
func firstRowsServer(t *testing.T, api http.HandlerFunc) (*httptest.Server, *handler.Handler) {
	t.Helper()
	apiSrv := httptest.NewServer(api)
	t.Cleanup(apiSrv.Close)
	svc, err := k8s.NewService(context.Background(), apiCluster{url: apiSrv.URL}, false, cache.New("", 0, 0, ""), k8s.ServiceOptions{Impersonation: true, NoInformers: true})
	if err != nil {
		t.Fatal(err)
	}
	h := handler.New(svc, config.Config{}, nil)
	h.SetSharedListReads(listSwitch{sharedwatch.NewSnapshot(firstRowsOn, sharedwatch.Off{}, 1)})
	h.SetFirstRows()
	r := chi.NewRouter()
	r.Use(func(next http.Handler) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, req *http.Request) {
			p := testPerson(req.Header.Get("X-Test-User"))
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
	RegisterGateway(shared, h)
	RegisterGPU(shared, h)
	RegisterCustomResources(shared, h)
	srv := httptest.NewServer(r)
	t.Cleanup(srv.Close)
	return srv, h
}

// testPerson is the person listRouter's requests carry for user.
func testPerson(user string) auth.TokenPayload {
	return auth.TokenPayload{UserID: "id-" + user, Email: user, Perms: auth.PermissionMatrix{"alpha": {"resource.*.read"}}, Roles: map[string]string{"alpha": "Read"}}
}

// personOn is the context a live list of user on cluster alpha reads its first rows with.
func personOn(user string) context.Context {
	return auth.WithPayload(cluster.WithID(context.Background(), "alpha"), testPerson(user))
}

// firstRowsOf is where a route of the table lists, as a live list names it: a namespace's list in shop, the others in
// none.
func firstRowsOf(route string) string {
	if strings.Contains(route, "{namespace}") {
		return "shop"
	}
	return ""
}

// Every kind a hub follows has a first rows' route at each scope it is watched at, or a reason in notSharedListKinds,
// never both: the reader is asked with the hub's own API group and kind, so a route under another group is none.
func TestEveryHubKindHasItsFirstRowsRouteOrAReason(t *testing.T) {
	_, h := firstRowsServer(t, newListAPI().serve)
	rows := h.FirstRows()
	groups := ws.HubKindGroups()
	for kind := range sharedwatch.Kinds {
		if _, ok := groups[kind]; !ok {
			t.Errorf("%s: no hub follows it", kind)
		}
	}
	for kind, group := range groups {
		scopes := []string{""}
		namespaced := sharedwatch.Kinds[kind] == sharedwatch.GroupNamespaced
		if namespaced {
			scopes = append(scopes, "shop")
		}
		reason := notSharedListKinds[kind]
		for _, ns := range scopes {
			has := rows.HasRoute(group, kind, ns)
			switch {
			case reason == "" && !has:
				t.Errorf("%s/%s in %q: no first rows' route and no reason", group, kind, ns)
			case reason != "" && has:
				t.Errorf("%s/%s in %q: a first rows' route and a reason", group, kind, ns)
			}
		}
		if !namespaced && rows.HasRoute(group, kind, "shop") {
			t.Errorf("%s/%s: a kind of no namespace has a namespace's route", group, kind)
		}
		if rows.HasRoute(group+".other", kind, "") {
			t.Errorf("%s: a route under another group", kind)
		}
	}
}

// The first rows' table is the shared list reads' table, route by route, and each route's first rows are the bytes the
// person's own read of it gives.
func TestTheFirstRowsTableIsTheSharedListTable(t *testing.T) {
	api := newListAPI()
	own := listRouter(t, api, nil)
	_, h := firstRowsServer(t, api.serve)
	rows := h.FirstRows()
	routes := make([]string, 0, len(sharedListRoutes))
	for route := range sharedListRoutes {
		routes = append(routes, route)
	}
	sort.Strings(routes)
	for _, route := range routes {
		share := sharedListRoutes[route]
		ns := firstRowsOf(route)
		if !rows.HasRoute(share.Group, share.Kind, ns) {
			t.Errorf("%s: not in the first rows' table", route)
			continue
		}
		alice := listAsk(t, own, "alice@example.com", "", listPath(route))
		if alice.status != http.StatusOK {
			t.Fatalf("%s: alice's own read %d %.200s", route, alice.status, alice.body)
		}
		body, why := rows.Read(personOn("alice@example.com"), share.Group, share.Kind, ns)
		if why != "" || body.Status != http.StatusOK || !body.Array || string(body.Bytes) != alice.body {
			t.Errorf("%s: first rows %q %d array %v %.300s, want the own read's bytes %.300s", route, why, body.Status, body.Array, body.Bytes, alice.body)
		}
		var items []json.RawMessage
		if err := json.Unmarshal([]byte(alice.body), &items); err != nil || body.Count != len(items) || len(items) == 0 {
			t.Errorf("%s: count %d, the own read's %d items (%v)", route, body.Count, len(items), err)
		}
		if body.Started.IsZero() {
			t.Errorf("%s: no start", route)
		}
	}
}

// Every first rows' read is a list with no resourceVersion, which the API server answers from its state now (a
// consistent read): a handler that came to ask an older version would answer people from before their question.
func TestEveryFirstRowsReadIsConsistent(t *testing.T) {
	api := newListAPI()
	var mu sync.Mutex
	var queries []string
	_, h := firstRowsServer(t, func(w http.ResponseWriter, r *http.Request) {
		if r.Method == http.MethodGet && !strings.HasSuffix(r.URL.Path, "/selfsubjectaccessreviews") {
			mu.Lock()
			queries = append(queries, r.URL.Path+"?"+r.URL.RawQuery)
			mu.Unlock()
		}
		api.serve(w, r)
	})
	rows := h.FirstRows()
	for route, share := range sharedListRoutes {
		if _, why := rows.Read(personOn("alice@example.com"), share.Group, share.Kind, firstRowsOf(route)); why != "" {
			t.Errorf("%s: %s", route, why)
		}
	}
	mu.Lock()
	defer mu.Unlock()
	if len(queries) < len(sharedListRoutes) {
		t.Fatalf("%d lists for %d routes", len(queries), len(sharedListRoutes))
	}
	for _, q := range queries {
		if strings.Contains(q, "resourceVersion") {
			t.Errorf("a first rows' read asked a version: %s", q)
		}
	}
}

// With the first rows on, the screens' reads of a list, whatever their force_refresh, and the live lists' first rows of
// it wait for one read: a crowd of both at one moment costs the cluster about two lists.
func TestAScreensListReadAndAListsFirstRowsWaitForOneSharedListRead(t *testing.T) {
	api := newListAPI()
	api.delay = 60 * time.Millisecond
	srv, h := firstRowsServer(t, api.serve)
	rows := h.FirstRows()
	const route = "/api/v1/namespaces/{namespace}/configmaps"
	path := strings.Replace(route, "{namespace}", "shop", 1)
	want := listAsk(t, srv, "alice@example.com", "", path+"?force_refresh=false")
	if want.status != http.StatusOK {
		t.Fatalf("alice %d %.200s", want.status, want.body)
	}
	api.forget()
	var wg sync.WaitGroup
	bodies := make(chan string, 64)
	for i, u := range people(12) {
		wg.Add(1)
		go func() {
			defer wg.Done()
			if i%3 == 0 {
				body, why := rows.Read(personOn(u), "", "configmaps", "shop")
				if why != "" {
					t.Errorf("%s: %s", u, why)
				}
				bodies <- string(body.Bytes)
				return
			}
			query := "?force_refresh=false"
			if i%3 == 1 {
				query = "?force_refresh=true"
			}
			a := listAsk(t, srv, u, "", path+query)
			if a.status != http.StatusOK {
				t.Errorf("%s: %d", u, a.status)
			}
			bodies <- a.body
		}()
	}
	wg.Wait()
	close(bodies)
	for b := range bodies {
		if b != want.body {
			t.Errorf("an answer of %d bytes is not alice's own read", len(b))
		}
	}
	cacheReads := 0
	for _, l := range api.listsOf(cacheUser) {
		if l == "/api/v1/namespaces/shop/configmaps" {
			cacheReads++
		}
	}
	if n := len(api.allLists()); n > 4 || cacheReads == 0 {
		t.Errorf("%d lists (%d as kubeast:cache) for 12 at one moment, want at most 4: %v", n, cacheReads, api.allLists())
	}
}

// A person the cluster refuses is told so by the access check the first rows ask, the shared list reads' own.
func TestTheFirstRowsAccessIsTheSharedListReadsAccess(t *testing.T) {
	_, h := firstRowsServer(t, newListAPI().serve)
	rows := h.FirstRows()
	// the cluster's RBAC watch is not on here (k8s.Service.EnableGrantWatch), so the first rows' access is unsure for
	// whom the shared list reads let in; the reader's four calls reach the service
	alice := personOn("alice@example.com")
	if why, _ := rows.Access(alice, "", "configmaps", "shop"); why != k8s.ListUnsure {
		t.Fatalf("alice with the RBAC watch off: %q, want %q", why, k8s.ListUnsure)
	}
	if why := rows.AccessAgain(alice, "", "configmaps", "shop"); why != "" {
		t.Fatalf("alice asked again: %q", why)
	}
	rows.Forget(alice, "", "configmaps", "shop")
	if rows.GrantChangedSince(alice, 0) {
		t.Fatalf("a grant change reported with no RBAC watch")
	}
	scoped := testPerson("bob@example.com")
	scoped.Namespaces = map[string][]string{"alpha": {"shop"}}
	if why, _ := rows.Access(auth.WithPayload(cluster.WithID(context.Background(), "alpha"), scoped), "", "configmaps", ""); why != k8s.ListScope {
		t.Fatalf("a grant of shop across the cluster: %q, want %q", why, k8s.ListScope)
	}
	if _, why := rows.Read(personOn("alice@example.com"), "", "pods", "shop"); why != ws.FirstRowsNoRoute {
		t.Fatalf("pods: %q, want no route", why)
	}
	if _, why := rows.Read(personOn("alice@example.com"), "", "configmaps", "Not_A_Namespace"); why != ws.FirstRowsNoRoute {
		t.Fatalf("a namespace that is no namespace's name: %q", why)
	}
}
