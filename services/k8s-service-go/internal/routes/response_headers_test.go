package routes

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"regexp"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/go-chi/chi/v5"
	chimw "github.com/go-chi/chi/v5/middleware"
	"k8s.io/apimachinery/pkg/api/meta"
	"k8s.io/client-go/kubernetes/scheme"

	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/cache"
	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/config"
	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/handler"
	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/k8s"
	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/ws"
	"github.com/junginho0901/kubeast/services/pkg/answerheaders"
	"github.com/junginho0901/kubeast/services/pkg/auth"
	"github.com/junginho0901/kubeast/services/pkg/cluster"
)

// The routes 0.7.9 added: asked by name here, so the walk below is seen to reach their answers and not only their refusals.
var routesOf079 = []string{
	"/api/v1/namespaces/{namespace}/anomalies",
	"/api/v1/namespaces/{namespace}/timeline/changes",
	"/api/v1/nodes/{name}/neighbors",
	"/api/v1/timeline/changes",
}

// headersRouter is every route of the service with the switched features on, as main.go registers them, and the
// recordings' routes, which main.go registers beside them.
func headersRouter(t *testing.T, registry cluster.Registry) chi.Router {
	t.Helper()
	t.Setenv("NODE_NEIGHBORS_ENABLED", "true")
	svc, err := k8s.NewService(context.Background(), registry, false, cache.New("", 0, 0, ""), k8s.ServiceOptions{NoInformers: true})
	if err != nil {
		t.Fatal(err)
	}
	h := handler.New(svc, config.Config{
		TimelineChangesView: true, TimelineChangesMore: true, AnomalyRankEnabled: true, CallGraphEnabled: true,
		LogFilesEnabled: true, InPlaceResizeEnabled: true, HygieneEnabled: true, AIEnabled: true, ModulesOn: []string{"dashboards"},
	}, nil)
	r := chi.NewRouter()
	r.Use(chimw.Recoverer)
	r.Group(func(g chi.Router) {
		g.Use(h.ReadGateMiddleware)
		RegisterRole(g, h, ws.NewMultiplexer(nil), config.RoleAll)
	})
	r.Get("/api/v1/recordings/config", h.RecordingsConfig)
	r.Get("/api/v1/recordings", h.ListRecordings)
	r.Get("/api/v1/recordings/{id}", h.GetRecording)
	r.Get("/api/v1/recordings/{id}/cast", h.GetRecordingCast)
	return r
}

// askFor asks a route as a holder of perms and gives a stream two seconds.
func askFor(r http.Handler, perms []string, method, route string) *httptest.ResponseRecorder {
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
	defer cancel()
	payload := auth.TokenPayload{UserID: "u1", Email: "u1@example.com", Role: "admin", Perms: auth.PermissionMatrix{"*": perms, "alpha": perms}, Roles: map[string]string{"alpha": "Admin"}}
	req := httptest.NewRequest(method, routeParam.ReplaceAllString(route, "x"), strings.NewReader("{}"))
	req = req.WithContext(cluster.WithID(auth.WithPayload(ctx, payload), "alpha"))
	rec := httptest.NewRecorder()
	r.ServeHTTP(rec, req)
	return rec
}

func everyRoute(t *testing.T, r chi.Router) [][2]string {
	t.Helper()
	var out [][2]string
	walkRoutes(t, r, func(method, route string) { out = append(out, [2]string{method, route}) })
	return out
}

func holdToTheGateway(t *testing.T, what, method, route string, rec *httptest.ResponseRecorder) {
	t.Helper()
	for _, fault := range answerheaders.Faults(rec.Header(), rec.Body.Bytes()) {
		t.Errorf("%s %s (%s, %d): %s", method, route, what, rec.Code, fault)
	}
}

// Each route the router has, found by walking it, is asked by a caller with none of its permissions, and each read by one
// who may read on a cluster that does not answer: what it answers has no header the gateway does not count on.
func TestEveryRefusalAndFailureOfARouteHasTheHeadersTheGatewayCountsOn(t *testing.T) {
	r := headersRouter(t, unreachableCluster{})
	routes := everyRoute(t, r)
	if len(routes) < 350 {
		t.Fatalf("%d routes: the walk lost some", len(routes))
	}
	refused := 0
	for _, route := range routes {
		rec := askFor(r, []string{"ai.tool.*"}, route[0], route[1])
		holdToTheGateway(t, "refused", route[0], route[1], rec)
		if rec.Code == http.StatusForbidden {
			refused++
		}
		if route[0] == http.MethodGet {
			holdToTheGateway(t, "cluster down", route[0], route[1], askFor(r, []string{"*"}, route[0], route[1]))
		}
	}
	t.Logf("%d routes asked, %d refused a caller without the permission", len(routes), refused)
	if refused < 300 {
		t.Errorf("only %d of %d routes refused a caller without the permission: the refusals were not read", refused, len(routes))
	}
}

// The same reads on a cluster that answers (with nothing in it): the answers themselves.
func TestEveryAnswerOfAReadHasTheHeadersTheGatewayCountsOn(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(emptyClusterAPI()))
	t.Cleanup(func() { srv.CloseClientConnections(); srv.Close() })
	r := headersRouter(t, apiCluster{url: srv.URL})
	answered, streams := map[string]int{}, 0
	for _, route := range everyRoute(t, r) {
		if route[0] != http.MethodGet {
			continue
		}
		rec := askFor(r, []string{"*"}, route[0], route[1])
		answered[route[1]] = rec.Code
		holdToTheGateway(t, "answered", route[0], route[1], rec)
		if rec.Header().Get("Content-Type") == "text/event-stream; charset=utf-8" {
			streams++
			if got := rec.Header().Values("Cache-Control"); !slices.Equal(got, []string{"no-store"}) {
				t.Errorf("GET %s: an event stream with Cache-Control %q, want one no-store", route[1], got)
			}
		}
	}
	for _, route := range routesOf079 {
		if answered[route] != http.StatusOK {
			t.Errorf("GET %s: %d, want its 200 to have been read", route, answered[route])
		}
	}
	ok := 0
	for _, code := range answered {
		if code == http.StatusOK {
			ok++
		}
	}
	t.Logf("%d reads asked, %d answered 200, %d event streams", len(answered), ok, streams)
	if ok < 150 || streams < 2 {
		t.Errorf("%d answers and %d event streams of %d reads were read", ok, streams, len(answered))
	}
}

// emptyClusterAPI answers as an API server with nothing made on it: the versions, an empty list of any kind, an object
// with the name asked, every access review allowed. Kinds come from client-go's scheme by their plural.
func emptyClusterAPI() http.HandlerFunc {
	kinds := map[string]string{}
	for gvk := range scheme.Scheme.AllKnownTypes() {
		plural, _ := meta.UnsafeGuessKindToResource(gvk)
		if !strings.HasSuffix(gvk.Kind, "List") {
			kinds[plural.Resource] = gvk.Kind
		}
	}
	return func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		parts := strings.Split(strings.Trim(r.URL.Path, "/"), "/")
		var answer map[string]any
		switch {
		case r.URL.Path == "/version":
			answer = map[string]any{"major": "1", "minor": "35", "gitVersion": "v1.35.0"}
		case r.URL.Path == "/api":
			answer = map[string]any{"kind": "APIVersions", "versions": []string{"v1"}}
		case r.URL.Path == "/apis":
			answer = map[string]any{"kind": "APIGroupList", "apiVersion": "v1", "groups": []any{}}
		case r.Method == http.MethodPost:
			answer = map[string]any{"kind": "SelfSubjectAccessReview", "apiVersion": "authorization.k8s.io/v1", "spec": map[string]any{}, "status": map[string]any{"allowed": true}}
		default:
			apiVersion, rest := "v1", parts[min(2, len(parts)):]
			if parts[0] == "apis" && len(parts) >= 3 {
				apiVersion, rest = parts[1]+"/"+parts[2], parts[3:]
			}
			if len(rest) >= 3 && rest[0] == "namespaces" {
				rest = rest[2:]
			}
			switch {
			case r.URL.Query().Get("watch") != "":
				<-r.Context().Done()
				return
			case len(rest) == 0:
				answer = map[string]any{"kind": "APIResourceList", "apiVersion": "v1", "groupVersion": apiVersion, "resources": []any{}}
			case len(rest) == 1:
				answer = map[string]any{"kind": kindOf(kinds, rest[0]) + "List", "apiVersion": apiVersion, "metadata": map[string]any{"resourceVersion": "1"}, "items": []any{}}
			default:
				answer = map[string]any{"kind": kindOf(kinds, rest[0]), "apiVersion": apiVersion, "metadata": map[string]any{"name": rest[1], "namespace": "x", "uid": "u-1", "resourceVersion": "1"}}
			}
		}
		_ = json.NewEncoder(w).Encode(answer)
	}
}

func kindOf(kinds map[string]string, plural string) string {
	if kind := kinds[plural]; kind != "" {
		return kind
	}
	return "Unknown"
}

// --- The gateway in front: it adds the headers in its server block, which nginx drops in a block with an add_header of its own.

// nginxDirective is one line of nginx.conf with the blocks it stands in.
type nginxDirective struct {
	blocks []string
	words  []string
	line   int
}

// nginxDirectives reads the file's one-line directives; a block opens at a line's end and closes on a line of its own.
func nginxDirectives(t *testing.T, src string) []nginxDirective {
	t.Helper()
	var out []nginxDirective
	var blocks []string
	for i, line := range strings.Split(src, "\n") {
		line = strings.TrimSpace(line)
		switch {
		case line == "" || strings.HasPrefix(line, "#"):
		case line == "}":
			if len(blocks) == 0 {
				t.Fatalf("nginx.conf:%d closes no block", i+1)
			}
			blocks = blocks[:len(blocks)-1]
		case strings.HasSuffix(line, "{"):
			blocks = append(blocks, strings.TrimSpace(strings.TrimSuffix(line, "{")))
		case strings.HasSuffix(line, ";"):
			out = append(out, nginxDirective{blocks: slices.Clone(blocks), words: strings.Fields(strings.TrimSuffix(line, ";")), line: i + 1})
		default:
			t.Fatalf("nginx.conf:%d: %q is neither a directive nor a block on one line", i+1, line)
		}
	}
	if len(blocks) != 0 {
		t.Fatalf("nginx.conf leaves %q open", blocks)
	}
	return out
}

// headerFaultsOf is what of a gateway configuration leaves an answer without the server block's headers, or an API answer
// without no-store: $uri, which the map reads, is the path after a rewrite.
func headerFaultsOf(directives []nginxDirective) []string {
	apiUpstream := regexp.MustCompile(`^http://(ai|k8s|session|auth)-service\b`)
	var faults []string
	var sent []string
	for _, d := range directives {
		in := ""
		if len(d.blocks) > 0 {
			in = d.blocks[len(d.blocks)-1]
		}
		at := func(format string, a ...any) {
			faults = append(faults, fmt.Sprintf("nginx.conf:%d: ", d.line)+fmt.Sprintf(format, a...))
		}
		switch d.words[0] {
		case "add_header":
			if !slices.Equal(d.blocks, []string{"http", "server"}) {
				at("add_header %s in %q: that block's answers lose the server's headers", d.words[1], in)
				continue
			}
			if d.words[len(d.words)-1] != "always" {
				at("add_header %s without always: refusals and failures go without it", d.words[1])
			}
			sent = append(sent, d.words[1])
		case "add_header_inherit", "proxy_hide_header", "proxy_ignore_headers", "expires", "more_set_headers", "more_clear_headers":
			at("%s in %q changes what the server block sends", d.words[0], in)
		case "rewrite":
			if !strings.HasPrefix(d.words[2], "/api/") {
				at("rewrite to %s: the answer has no no-store", d.words[2])
			}
		case "proxy_pass":
			if apiUpstream.MatchString(d.words[1]) && !underAPI(in) {
				at("%s reaches a service outside /api/: its answers have no no-store", in)
			}
		}
	}
	want := append([]string{"X-Content-Type-Options", "Cache-Control"}, answerheaders.PageHeaders...)
	slices.Sort(want)
	slices.Sort(sent)
	if !slices.Equal(sent, want) {
		faults = append(faults, fmt.Sprintf("the server block sends %q, want each of %q once", sent, want))
	}
	return faults
}

// underAPI is a location whose paths are under /api/, or the one health check that reaches a service.
func underAPI(block string) bool {
	m := locationHead.FindStringSubmatch(block + " {")
	if m == nil {
		return false
	}
	return m[2] == "/health" || strings.HasPrefix(strings.TrimPrefix(m[2], "^"), "/api/")
}

const gatewayConf = "../../../../helm/kubeast/files/nginx.conf"

// A new location is found by reading the file: each keeps the server block's headers, and each that reaches a service is
// under /api/, where an answer is no-store.
func TestEveryLocationOfTheGatewaySendsTheServersHeadersAndEveryAPIAnswerNoStore(t *testing.T) {
	raw, err := os.ReadFile(gatewayConf)
	if err != nil {
		t.Fatal(err)
	}
	directives := nginxDirectives(t, string(raw))
	for _, fault := range headerFaultsOf(directives) {
		t.Error(fault)
	}
	proxied := 0
	for _, d := range directives {
		if d.words[0] == "proxy_pass" {
			proxied++
		}
	}
	if proxied < 30 {
		t.Errorf("%d locations were read", proxied)
	}
}

// What the test above fails on, one line of the file changed at a time.
func TestTheGatewayFaultsAreFound(t *testing.T) {
	raw, err := os.ReadFile(gatewayConf)
	if err != nil {
		t.Fatal(err)
	}
	for _, c := range []struct{ from, to, fault string }{
		{"location /api/v1/topology {", "location /api/v1/topology {\n            add_header X-Extra 1 always;", "that block's answers lose the server's headers"},
		{"    location ~ ^/api/v1/cluster/nodes/(.+)/describe$ {", "    location ~ ^/api/v1/cluster/nodes/(.+)/describe$ {\n        add_header X-Extra 1 always;", "that block's answers lose the server's headers"},
		{"add_header X-Frame-Options DENY always;", "add_header X-Frame-Options DENY;", "without always"},
		{"add_header X-Frame-Options DENY always;", "", "the server block sends"},
		{"add_header Cache-Control $cache_control always;", "add_header Cache-Control $cache_control always;\n        add_header Cache-Control no-store always;", "the server block sends"},
		{"location /api/v1/topology {", "location /api/v1/topology {\n            expires 1h;", "changes what the server block sends"},
		{"location /api/v1/topology {", "location /topology {", "outside /api/"},
		{"rewrite ^/api/v1/cluster/overview$ /api/v1/overview break;", "rewrite ^/api/v1/cluster/overview$ /overview break;", "has no no-store"},
	} {
		if strings.Count(string(raw), c.from) != 1 {
			t.Errorf("%q is in nginx.conf %d times, want once", c.from, strings.Count(string(raw), c.from))
			continue
		}
		faults := headerFaultsOf(nginxDirectives(t, strings.Replace(string(raw), c.from, c.to, 1)))
		if len(faults) != 1 || !strings.Contains(faults[0], c.fault) {
			t.Errorf("%q → %q: faults %q, want one holding %q", c.from, c.to, faults, c.fault)
		}
	}
}

// Each read as the console asks it (under /api/v1/cluster) reaches this service, through a location of the kind above.
func TestEveryReadReachesTheServiceThroughTheGatewaysAPILocations(t *testing.T) {
	locs := nginxLocations(t)
	routes := k8sServiceGETRoutes(t)
	for _, route := range routesOf079 {
		if !routes[route] {
			t.Errorf("GET %s is not on the router", route)
		}
	}
	n := 0
	for route := range routes {
		rest, isAPI := strings.CutPrefix(route, "/api/v1/")
		if !isAPI {
			if !slices.Contains([]string{"/", "/health", "/livez", "/readyz", "/ready", "/metrics", "/internal/clusters/{id}/kubeconfig", "/internal/clusters/{id}/store-services", "/internal/clusters/{id}/alert-rule-count"}, route) {
				t.Errorf("GET %s is not under /api/, where the gateway's answers are no-store", route)
			}
			continue
		}
		n++
		path := routeParam.ReplaceAllString("/api/v1/cluster/"+rest, "x")
		if loc := pick(t, locs, path); !strings.Contains(loc.body, "proxy_pass http://k8s-service") {
			t.Errorf("GET %s goes to %s %s, not to k8s-service", path, loc.modifier, loc.pattern)
		}
	}
	if n < 280 {
		t.Errorf("%d routes were read", n)
	}
}
