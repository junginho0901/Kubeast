package handler

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"sync"
	"testing"

	"github.com/go-chi/chi/v5"

	"github.com/junginho0901/kubeast/services/pkg/auth"
)

const rbPath = "/apis/rbac.authorization.k8s.io/v1/namespaces/ns1/rolebindings/"

// pathParamsAPI is an API server holding RoleBindings of any name in ns1: it answers a read and a delete of one and
// records the method and path (as Go's server reads it, unescaped) of each such request; anything else is a 404.
type pathParamsAPI struct {
	mu   sync.Mutex
	seen []string
}

func (a *pathParamsAPI) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Content-Type", "application/json")
	name, ok := strings.CutPrefix(r.URL.Path, rbPath)
	if !ok || strings.Contains(name, "/") {
		w.WriteHeader(http.StatusNotFound)
		_, _ = w.Write([]byte(`{"kind":"Status","apiVersion":"v1","status":"Failure","reason":"NotFound","code":404}`))
		return
	}
	a.mu.Lock()
	a.seen = append(a.seen, r.Method+" "+r.URL.Path)
	a.mu.Unlock()
	if r.Method == http.MethodDelete {
		_, _ = w.Write([]byte(`{"kind":"Status","apiVersion":"v1","status":"Success","code":200}`))
		return
	}
	rb := map[string]any{
		"kind": "RoleBinding", "apiVersion": "rbac.authorization.k8s.io/v1",
		"metadata": map[string]any{"name": name, "namespace": "ns1", "uid": "u-1", "creationTimestamp": "2026-11-27T00:00:00Z"},
		"roleRef":  map[string]any{"apiGroup": "rbac.authorization.k8s.io", "kind": "Role", "name": "reader"},
	}
	_ = json.NewEncoder(w).Encode(rb)
}

func (a *pathParamsAPI) requests() []string {
	a.mu.Lock()
	defer a.mu.Unlock()
	return append([]string(nil), a.seen...)
}

// pathParamsRouter is main.go's protected group as far as these routes go: PathParams, then the cluster.
func pathParamsRouter(t *testing.T) (http.Handler, *pathParamsAPI, *memAudit) {
	t.Helper()
	api := &pathParamsAPI{}
	srv := httptest.NewServer(api)
	t.Cleanup(srv.Close)
	h := metricsHandler(t, srv.URL)
	rows := &memAudit{}
	h.auditStore = rows
	r := chi.NewRouter()
	r.Group(func(r chi.Router) {
		r.Use(PathParams)
		r.Use(h.ClusterMiddleware)
		r.Get("/api/v1/namespaces/{namespace}/rolebindings/{name}/describe", h.DescribeRoleBinding)
		r.Delete("/api/v1/namespaces/{namespace}/rolebindings/{name}", h.DeleteRoleBinding)
	})
	return r, api, rows
}

func asAdmin(req *http.Request) *http.Request {
	return req.WithContext(auth.WithPayload(req.Context(), auth.TokenPayload{UserID: "u1", Perms: auth.PermissionMatrix{"*": {"*"}}}))
}

func serve(router http.Handler, method, target string) *httptest.ResponseRecorder {
	rec := httptest.NewRecorder()
	router.ServeHTTP(rec, asAdmin(httptest.NewRequest(method, target, nil)))
	return rec
}

// A browser leaves "(" and ")" as they are where Go escapes them, so chi matches such a path on its escaped form and
// its parameters came escaped: the drawer said the object was not found and Delete answered 500. Each name below is
// read and deleted by its own words, whichever way the client escaped it.
func TestAnObjectIsReadAndDeletedByItsNameWhicheverWayThePathIsEscaped(t *testing.T) {
	for _, c := range []struct{ escaped, name string }{
		{"rb%20%3Cx%3E(1)", "rb <x>(1)"},
		{"rb%20x", "rb x"},
		{"rb%5Cx(2)", `rb\x(2)`},
		{"rb%20!x*", "rb !x*"},
		{"plain", "plain"},
	} {
		t.Run(c.name, func(t *testing.T) {
			router, api, rows := pathParamsRouter(t)
			read := serve(router, http.MethodGet, "/api/v1/namespaces/ns1/rolebindings/"+c.escaped+"/describe?cluster=c1")
			if read.Code != http.StatusOK {
				t.Fatalf("describe: %d %s", read.Code, read.Body)
			}
			var got map[string]any
			if err := json.Unmarshal(read.Body.Bytes(), &got); err != nil || got["name"] != c.name {
				t.Fatalf("describe answered name %v (%v), want %q", got["name"], err, c.name)
			}
			del := serve(router, http.MethodDelete, "/api/v1/namespaces/ns1/rolebindings/"+c.escaped+"?cluster=c1")
			if del.Code != http.StatusOK {
				t.Fatalf("delete: %d %s", del.Code, del.Body)
			}
			want := []string{"GET " + rbPath + c.name, "DELETE " + rbPath + c.name}
			if got := api.requests(); strings.Join(got, "\n") != strings.Join(want, "\n") {
				t.Fatalf("the API server got\n%s\nwant\n%s", strings.Join(got, "\n"), strings.Join(want, "\n"))
			}
			if len(rows.rows) != 1 || rows.rows[0].TargetID != c.name || rows.rows[0].Error != "" {
				t.Fatalf("audit rows %+v, want one for %q without an error", rows.rows, c.name)
			}
		})
	}
}

// A name or namespace no Kubernetes object can have is the caller's mistake: a 400 in client-go's words, where
// client-go's own refusal answered 500, and nothing goes to the cluster.
func TestANameNoObjectCanHaveIsA400(t *testing.T) {
	for _, c := range []struct{ method, path, detail string }{
		{http.MethodGet, "/api/v1/namespaces/ns1/rolebindings/a%25b/describe", `invalid resource name "a%b": [may not contain '%']`},
		{http.MethodDelete, "/api/v1/namespaces/ns1/rolebindings/a%25b", `invalid resource name "a%b": [may not contain '%']`},
		{http.MethodGet, "/api/v1/namespaces/ns1/rolebindings/a%2Fb/describe", `invalid resource name "a/b": [may not contain '/']`},
		{http.MethodDelete, "/api/v1/namespaces/ns1/rolebindings/a%2Fb(1)", `invalid resource name "a/b(1)": [may not contain '/']`},
		{http.MethodDelete, "/api/v1/namespaces/ns1/rolebindings/..", `invalid resource name "..": [may not be '..']`},
		{http.MethodGet, "/api/v1/namespaces/a%25b/rolebindings/x/describe", `invalid namespace "a%b": [may not contain '%']`},
	} {
		t.Run(c.method+" "+c.path, func(t *testing.T) {
			router, api, rows := pathParamsRouter(t)
			rec := serve(router, c.method, c.path+"?cluster=c1")
			var body struct{ Detail string }
			_ = json.Unmarshal(rec.Body.Bytes(), &body)
			if rec.Code != http.StatusBadRequest || body.Detail != c.detail {
				t.Fatalf("%d %s, want 400 %q", rec.Code, rec.Body, c.detail)
			}
			if got := api.requests(); len(got) != 0 {
				t.Fatalf("the API server got %v", got)
			}
			if len(rows.rows) != 0 {
				t.Fatalf("audit rows %+v for a request that ran nothing", rows.rows)
			}
		})
	}
}

// main.go is where the groups get PathParams: the protected routes before the cluster, the read gate and the namespace
// check read a parameter, and the recordings', the alert engine's and the /internal routes' groups.
func TestTheServerUnescapesTheParametersOfEveryGroup(t *testing.T) {
	raw, err := os.ReadFile("../../cmd/server/main.go")
	if err != nil {
		t.Fatal(err)
	}
	src := string(raw)
	if n := strings.Count(src, "r.Use(handler.PathParams)"); n != 4 {
		t.Fatalf("%d groups take PathParams, want 4", n)
	}
	first, cluster := strings.Index(src, "r.Use(handler.PathParams)"), strings.Index(src, "r.Use(h.ClusterMiddleware)")
	if cluster < 0 || first > cluster {
		t.Fatalf("PathParams at %d, ClusterMiddleware at %d: the parameters are unescaped before anything reads them", first, cluster)
	}
}

// An escaped path that does not unescape (net/http lets none in; a proxy in front could) is a 400 too.
func TestAPathParameterThatDoesNotUnescapeIsA400(t *testing.T) {
	router, api, _ := pathParamsRouter(t)
	req := httptest.NewRequest(http.MethodGet, "/api/v1/namespaces/ns1/rolebindings/x/describe?cluster=c1", nil)
	req.URL.RawPath = "/api/v1/namespaces/ns1/rolebindings/a%zz(1)/describe"
	rec := httptest.NewRecorder()
	router.ServeHTTP(rec, asAdmin(req))
	if rec.Code != http.StatusBadRequest || !strings.Contains(rec.Body.String(), `invalid name \"a%zz(1)\" in the path`) {
		t.Fatalf("%d %s, want a 400 naming the parameter", rec.Code, rec.Body)
	}
	if got := api.requests(); len(got) != 0 {
		t.Fatalf("the API server got %v", got)
	}
}

// The group, version and plural of the custom resource routes are one word of the API server's path each: any other is a
// 400 before the cluster is asked.
func TestACustomResourceRouteStaysUnderItsGroup(t *testing.T) {
	var mu sync.Mutex
	var asked []string
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		mu.Lock()
		asked = append(asked, r.URL.Path)
		mu.Unlock()
		w.WriteHeader(http.StatusNotFound)
	}))
	t.Cleanup(srv.Close)
	h := metricsHandler(t, srv.URL)
	r := chi.NewRouter()
	r.Group(func(r chi.Router) {
		r.Use(PathParams)
		r.Use(h.ClusterMiddleware)
		r.Get("/api/v1/custom-resources/{group}/{version}/{plural}", h.GetCustomResourceInstances)
		r.Get("/api/v1/custom-resources/{group}/{version}/{plural}/{namespace}/{name}/describe", h.DescribeCustomResourceInstance)
	})
	for _, path := range []string{
		"..%2Fapi/v1/secrets/ns1/db/describe", "..%2Fapi/v1/configmaps", "a.example.com/..%2F..%2Fapi%2Fv1/secrets", "a.example.com/v1/..%2Fsecrets",
	} {
		if rec := serve(r, http.MethodGet, "/api/v1/custom-resources/"+path); rec.Code != http.StatusBadRequest {
			t.Errorf("%s: %d %s", path, rec.Code, rec.Body)
		}
	}
	mu.Lock()
	defer mu.Unlock()
	for _, path := range asked {
		if strings.Contains(path, "secrets") || strings.Contains(path, "configmaps") {
			t.Errorf("the cluster was asked for %s", path)
		}
	}
}
