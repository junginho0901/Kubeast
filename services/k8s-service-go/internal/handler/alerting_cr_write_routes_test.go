package handler_test

import (
	"context"
	"net/http"
	"net/http/httptest"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/go-chi/chi/v5"

	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/cache"
	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/config"
	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/handler"
	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/k8s"
	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/routes"
	"github.com/junginho0901/kubeast/services/pkg/auth"
	"github.com/junginho0901/kubeast/services/pkg/cluster"
)

type directRules struct{}

func (directRules) GetAlerting(_ context.Context, id cluster.ID) (cluster.Alerting, error) {
	out := cluster.DefaultAlerting(id)
	out.WriteTarget, out.AMTarget = cluster.WriteTargetDirect, cluster.AMTargetAlertmanagerConfig
	return out, nil
}

// The rule writes on the router as main.go mounts them in mode b, against a stand-in API server: who the cluster is
// asked as, what Argo CD's block mode refuses, and a grant limited to namespaces.
func TestClusterAlertRuleWritesOnTheRouter(t *testing.T) {
	const path, body = "/api/v1/alerting/rules/shop/r", `{"namespace":"shop","name":"r","rules":[{"alert":"A","expr":"up == 0","severity":"info"}],"resourceVersion":""}`
	writer := auth.TokenPayload{UserID: "u1", Email: signedInUser, Perms: auth.PermissionMatrix{"c": {"resource.alertrule.write"}}, Roles: map[string]string{"c": "Write"}}
	limited := writer
	limited.Namespaces = map[string][]string{"c": {"shop"}}
	nobody := writer
	nobody.Perms = auth.PermissionMatrix{"c": {"menu.dashboard"}}

	for _, impersonate := range []bool{true, false} {
		api := newArgoCluster(t)
		var mu sync.Mutex
		var as []string
		api.srv.Config.Handler = http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			if strings.Contains(r.URL.Path, "/prometheusrules") {
				mu.Lock()
				as = append(as, r.Method+" "+r.Header.Get("Impersonate-User"))
				mu.Unlock()
			}
			api.serve(w, r)
		})
		t.Setenv("PROMETHEUS_ENABLED", "false")
		blob := strings.Replace(standInKubeconfig, "SERVER", api.srv.URL, 1)
		svc, err := k8s.NewService(context.Background(), standInRegistry{blob: blob}, false, cache.New("", 0, 0, ""), k8s.ServiceOptions{Impersonation: impersonate, Gitops: argoBlock})
		if err != nil {
			t.Fatal(err)
		}
		store := &auditRows{}
		h := handler.New(svc, config.Config{ImpersonationEnabled: impersonate, Gitops: argoBlock}, store)
		h.SetAlertingSettings(directRules{})
		var who auth.TokenPayload
		router := chi.NewRouter()
		router.Group(func(g chi.Router) {
			g.Use(func(next http.Handler) http.Handler {
				return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
					next.ServeHTTP(w, r.WithContext(auth.WithPayload(r.Context(), who)))
				})
			})
			g.Use(h.ClusterMiddleware)
			g.Use(h.NamespaceScopeMiddleware)
			g.Use(h.GitopsGuard)
			routes.RegisterAlertingCR(g, h)
		})
		do := func(payload auth.TokenPayload, method, target, body string) *httptest.ResponseRecorder {
			who = payload
			svc.MarkClusterUp("c")
			ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
			defer cancel()
			w := httptest.NewRecorder()
			router.ServeHTTP(w, httptest.NewRequestWithContext(ctx, method, target, strings.NewReader(body)))
			return w
		}

		for _, c := range []struct{ method, target, body string }{{"PUT", path, body}, {"DELETE", path + "?resourceVersion=1", ""}} {
			for name, payload := range map[string]auth.TokenPayload{"no grant": nobody, "limited to shop": limited} {
				if w := do(payload, c.method, c.target, c.body); w.Code != http.StatusForbidden {
					t.Errorf("%s %s: %d %s", c.method, name, w.Code, w.Body)
				}
			}
		}
		if got := api.seenWrites(); len(got) != 0 || len(as) != 0 {
			t.Fatalf("a refused person reached the cluster: %v %v", got, as)
		}

		// a new object is saved in block mode: there is nothing Argo CD tracks yet
		api.absent["r"] = true
		if w := do(writer, "PUT", path, body); w.Code != http.StatusCreated {
			t.Fatalf("impersonation %v, create: %d %s", impersonate, w.Code, w.Body)
		}
		person := ""
		if impersonate {
			person = signedInUser
		}
		mu.Lock()
		if !slices.Contains(as, "POST "+person) {
			t.Errorf("impersonation %v: the cluster was asked as %v", impersonate, as)
		}
		for _, call := range as {
			if _, user, _ := strings.Cut(call, " "); user != person {
				t.Errorf("impersonation %v: asked as %v", impersonate, as)
			}
		}
		mu.Unlock()

		// a tracked object is the guard's to refuse, with its own row
		api.absent["r"], api.trackedBy["r"] = false, "the-app"
		api.forget()
		for _, c := range []struct{ method, target, body string }{
			{"PUT", path, strings.Replace(body, `"resourceVersion":""`, `"resourceVersion":"1"`, 1)},
			{"DELETE", path + "?resourceVersion=1", ""},
		} {
			before := countRows(store, "k8s.gitops.refuse")
			if w := do(writer, c.method, c.target, c.body); w.Code != http.StatusConflict || !strings.Contains(w.Body.String(), "managed by Argo CD application the-app") {
				t.Errorf("%s of a tracked object: %d %s", c.method, w.Code, w.Body)
			}
			if n := countRows(store, "k8s.gitops.refuse") - before; n != 1 {
				t.Errorf("%s: %d refusal rows", c.method, n)
			}
		}
		if got := api.seenWrites(); len(got) != 0 {
			t.Errorf("a tracked object was written: %v", got)
		}
	}
}

func countRows(store *auditRows, action string) int {
	n := 0
	for _, a := range store.actions() {
		if a == action {
			n++
		}
	}
	return n
}
