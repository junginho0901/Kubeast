package handler_test

import (
	"context"
	"io"
	"net/http"
	"net/http/httptest"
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

type objectReceivers struct{}

func (objectReceivers) GetAlerting(_ context.Context, id cluster.ID) (cluster.Alerting, error) {
	out := cluster.DefaultAlerting(id)
	out.AMTarget = cluster.AMTargetAlertmanagerConfig
	return out, nil
}

// The receiver writes on the router as main.go mounts them in mode b, against a stand-in API server: who the cluster is
// asked as, that a Secret is asked for its metadata alone, and what Argo CD's block mode refuses.
func TestClusterReceiverWritesOnTheRouter(t *testing.T) {
	const path = "/api/v1/alerting/receivers/shop/r"
	const create = `{"receivers":[{"name":"a","type":"slack","secretValue":"https://hooks.example.com/x"}],"route":{"receiver":"a"},"resourceVersion":""}`
	update := strings.Replace(strings.Replace(create, `"resourceVersion":""`, `"resourceVersion":"1"`, 1), `"secretValue":"https://hooks.example.com/x"`, `"keepSecret":true`, 1)
	writer := auth.TokenPayload{UserID: "u1", Email: signedInUser, Perms: auth.PermissionMatrix{"c": {"resource.alertreceiver.write"}}, Roles: map[string]string{"c": "Write"}}
	limited := writer
	limited.Namespaces = map[string][]string{"c": {"shop"}}

	for _, impersonate := range []bool{true, false} {
		api := newArgoCluster(t)
		var mu sync.Mutex
		var calls, secretAccepts, secretBodies, deletes []string
		var left bool
		var users []string
		api.srv.Config.Handler = http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			if p := r.URL.Path; strings.Contains(p, "/alertmanagerconfigs") || strings.Contains(p, "/alertmanagers") || strings.Contains(p, "/secrets") {
				mu.Lock()
				calls = append(calls, r.Method+" "+p)
				users = append(users, r.Header.Get("Impersonate-User"))
				if strings.Contains(p, "/secrets") {
					if r.Method != http.MethodPost {
						secretAccepts = append(secretAccepts, r.Method+" "+r.Header.Get("Accept"))
					} else {
						body, _ := io.ReadAll(r.Body)
						secretBodies = append(secretBodies, string(body))
						r.Body = io.NopCloser(strings.NewReader(string(body)))
					}
				}
				mu.Unlock()
				// a Secret Kubeast made, whose object is gone
				if left && strings.Contains(p, "/secrets/") {
					if r.Method == http.MethodDelete {
						body, _ := io.ReadAll(r.Body)
						mu.Lock()
						deletes = append(deletes, string(body))
						mu.Unlock()
					}
					w.Header().Set("Content-Type", "application/json")
					_, _ = io.WriteString(w, `{"apiVersion":"meta.k8s.io/v1","kind":"PartialObjectMetadata","metadata":{"namespace":"shop","name":"kubeast-am-r","uid":"s-1","resourceVersion":"3","labels":{"app.kubernetes.io/managed-by":"kubeast"}}}`)
					return
				}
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
		h.SetAlertingSettings(objectReceivers{})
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

		for method, target := range map[string]string{"PUT": path, "DELETE": path + "?resourceVersion=1", "GET": "/api/v1/alerting/receivers"} {
			if w := do(limited, method, target, create); w.Code != http.StatusForbidden {
				t.Errorf("limited %s: %d %s", method, w.Code, w.Body)
			}
		}
		if len(calls) != 0 {
			t.Fatalf("a limited person reached the cluster: %v", calls)
		}

		// a new object: neither it nor its Secret is there
		api.absent["r"], api.absent["kubeast-am-r"] = true, true
		if w := do(writer, "PUT", path, create); w.Code != http.StatusCreated {
			t.Fatalf("impersonation %v, create: %d %s", impersonate, w.Code, w.Body)
		}
		person := ""
		if impersonate {
			person = signedInUser
		}
		mu.Lock()
		for i, user := range users {
			if user != person {
				t.Errorf("impersonation %v: %s asked as %q", impersonate, calls[i], user)
			}
		}
		if len(secretAccepts) != 1 || !strings.Contains(secretAccepts[0], "as=PartialObjectMetadata") {
			t.Errorf("the Secret was read as %v", secretAccepts)
		}
		if len(secretBodies) != 1 || !strings.Contains(secretBodies[0], `"app.kubernetes.io/managed-by":"kubeast"`) || strings.Contains(secretBodies[0], "hooks.example") {
			t.Errorf("the Secret sent: %d", len(secretBodies))
		}
		mu.Unlock()

		// what an earlier delete left is deleted as it was read, and no other
		api.absent["r"], left = true, true
		if w := do(writer, "DELETE", path+"?resourceVersion=1", ""); w.Code != http.StatusOK {
			t.Errorf("delete of a left Secret: %d %s", w.Code, w.Body)
		}
		left = false
		if len(deletes) != 1 || !strings.Contains(deletes[0], `"uid":"s-1"`) || !strings.Contains(deletes[0], `"resourceVersion":"3"`) {
			t.Errorf("deleted as %v", deletes)
		}

		// a tracked object is the guard's to refuse, with its own row
		api.absent["r"], api.trackedBy["r"] = false, "the-app"
		api.forget()
		for method, c := range map[string][2]string{"PUT": {path, update}, "DELETE": {path + "?resourceVersion=1", ""}} {
			before := countRows(store, "k8s.gitops.refuse")
			if w := do(writer, method, c[0], c[1]); w.Code != http.StatusConflict || !strings.Contains(w.Body.String(), "managed by Argo CD application the-app") {
				t.Errorf("%s of a tracked object: %d %s", method, w.Code, w.Body)
			}
			if n := countRows(store, "k8s.gitops.refuse") - before; n != 1 {
				t.Errorf("%s: %d refusal rows", method, n)
			}
		}
		if got := api.seenWrites(); len(got) != 0 {
			t.Errorf("a tracked object was written: %v", got)
		}
	}
}
