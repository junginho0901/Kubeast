package handler_test

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/go-chi/chi/v5"
	chimiddleware "github.com/go-chi/chi/v5/middleware"

	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/alerts"
	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/cache"
	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/config"
	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/handler"
	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/hygiene"
	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/k8s"
	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/routes"
	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/sharedwatch"
	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/ws"
	"github.com/junginho0901/kubeast/services/pkg/auth"
)

// knownBodies is a body each route of routes.WriteBodies takes: every field in it is one its handler reads.
var knownBodies = map[string]string{
	"POST /api/v1/namespaces/{namespace}/optimization/resize":          `{"kind":"Deployment","name":"probe","container":"c","cpu_request_m":100,"mem_request_bytes":1048576,"api_version":"apps/v1"}`,
	"POST /api/v1/hygiene/signoff":                                     `{"note":"looked at"}`,
	"PUT /api/v1/sharedwatch/off":                                      `{"off":{"all":false,"groups":["nodes"],"kinds":[],"clusters":[],"listReads":true,"firstRows":true,"checkFirstRows":false},"reason":"ticket 12"}`,
	"POST /api/v1/namespaces":                                          `{"name":"fresh","labels":{"team":"a"}}`,
	"POST /api/v1/namespaces/{namespace}/yaml/apply":                   `{"yaml":"metadata:\n  labels:\n    team: a\n","opened":{"head":0,"tail":0,"lines":[]}}`,
	"POST /api/v1/nodes/{name}/yaml/apply":                             `{"yaml":"metadata:\n  labels:\n    team: a\n","opened":{"head":0,"tail":0,"lines":[]}}`,
	"POST /api/v1/resources/yaml/apply":                                `{"resource_type":"deployments","namespace":"shop","name":"probe","resource_name":"probe","yaml":"spec:\n  replicas: 0\n","opened":{"head":0,"tail":0,"lines":[]}}`,
	"POST /api/v1/resources/yaml/preview":                              `{"resource_type":"deployments","namespace":"shop","name":"probe","resource_name":"probe","yaml":"spec:\n  replicas: 0\n","opened":{"head":0,"tail":0,"lines":[]}}`,
	"POST /api/v1/resources/yaml/create":                               `{"namespace":"shop","yaml":"apiVersion: v1\nkind: ConfigMap\nmetadata:\n  name: fresh\n"}`,
	"POST /api/v1/alertstore/silences":                                 `{"matchers":[{"name":"alertname","value":"X","isRegex":false,"isEqual":true}],"durationMinutes":60,"comment":"deploy"}`,
	"POST /api/v1/alerting/rules/check":                                `{"namespace":"shop","name":"r","labels":{},"rules":[{"alert":"A","expr":"up == 0","for":"","severity":"info","summary":"","description":"","runbook":""}],"resourceVersion":"","source":"screen","ruleKeys":[],"confirmDuplicate":false}`,
	"PUT /api/v1/alerting/rules/{namespace}/{name}":                    `{"namespace":"shop","name":"r","rules":[{"alert":"A","expr":"up == 0","severity":"info"}],"resourceVersion":"","confirmDuplicate":false}`,
	"POST /api/v1/alerting/rules/export":                               `{"namespace":"shop","name":"r","rules":[{"alert":"A","expr":"up == 0","severity":"info"}]}`,
	"PUT /api/v1/alerting/receivers/{namespace}/{name}":                `{"labels":{},"receivers":[{"name":"a","type":"slack","secretValue":"https://example.com/x","keepSecret":false,"channel":"#a","to":"","from":"","smarthost":"","username":"","sendResolved":true}],"route":{"receiver":"a","groupBy":["alertname"],"groupWait":"30s","groupInterval":"5m","repeatInterval":"4h","matchers":[{"name":"severity","value":"critical","matchType":"="}]},"inhibitRules":[],"resourceVersion":""}`,
	"POST /api/v1/alertengine/rules":                                   `{"cluster_ids":["default"],"kind":"metric","name":"r","store_name":"","expr":"up == 0","for_s":0,"keep_firing_for_s":0,"interval_s":60,"labels":{},"annotations":{},"severity":"","no_data_state":"ok","error_state":"error","enabled":true}`,
	"POST /api/v1/alertengine/rules/preview":                           `{"cluster_id":"default","name":"r","expr":"up == 0"}`,
	"PUT /api/v1/alertengine/rules/{id}":                               `{"cluster_id":"default","version":1,"name":"r","expr":"up == 0"}`,
	"PUT /api/v1/alertengine/rules/{id}/enabled":                       `{"enabled":false,"version":1}`,
	"POST /api/v1/alertengine/silences":                                `{"cluster_id":"default","matchers":[{"name":"alertname","value":"X","isRegex":false,"isEqual":true}],"duration_minutes":60,"comment":"deploy"}`,
	"POST /api/v1/alertengine/contact-points":                          `{"name":"n","kind":"slack","secret_name":"s","settings":{},"all_clusters":true,"clusters":[]}`,
	"PUT /api/v1/alertengine/contact-points/{id}":                      `{"name":"n","kind":"slack","secret_name":"s","settings":{},"all_clusters":true,"clusters":[],"version":1}`,
	"PUT /api/v1/alertengine/policy":                                   `{"tree":{"contact_point":"c"},"version":0}`,
	"POST /api/v1/helm/releases/{namespace}/{name}/diff":               `{"from":1,"to":2,"section":"manifest"}`,
	"POST /api/v1/helm/releases/{namespace}/{name}/rollback":           `{"revision":1,"dryRun":true}`,
	"PUT /api/v1/helm/releases/{namespace}/{name}/values":              `{"values":"replicas: 1\n","dryRun":true}`,
	"POST /api/v1/namespaces/{namespace}/deployments/{name}/rollback":  `{"revision":1}`,
	"POST /api/v1/namespaces/{namespace}/statefulsets/{name}/rollback": `{"revision":1}`,
	"POST /api/v1/namespaces/{namespace}/daemonsets/{name}/rollback":   `{"revision":1}`,
	"PATCH /api/v1/namespaces/{namespace}/deployments/{name}/scale":    `{"replicas":1}`,
	"PATCH /api/v1/namespaces/{namespace}/statefulsets/{name}/scale":   `{"replicas":1}`,
	"PATCH /api/v1/namespaces/{namespace}/deployments/{name}/image":    `{"container":"c","image":"registry.k8s.io/pause:3.10"}`,
	"PATCH /api/v1/namespaces/{namespace}/statefulsets/{name}/image":   `{"container":"c","image":"registry.k8s.io/pause:3.10"}`,
	"PATCH /api/v1/namespaces/{namespace}/daemonsets/{name}/image":     `{"container":"c","image":"registry.k8s.io/pause:3.10"}`,
	"PATCH /api/v1/namespaces/{namespace}/cronjobs/{name}/suspend":     `{"suspend":true}`,
}

const strayField = "kubeast_unknown_field"

type noReviews struct{}

func (noReviews) Create(context.Context, *hygiene.Review) error { return nil }
func (noReviews) List(context.Context, string, int) ([]hygiene.Review, error) {
	return nil, nil
}
func (noReviews) Page(context.Context, string, int, int) ([]hygiene.Review, int, error) {
	return nil, 0, nil
}
func (noReviews) Get(context.Context, string, string) (*hygiene.Review, error) { return nil, nil }

type offList struct{}

func (offList) SetOff(context.Context, sharedwatch.Off, string, string) (int64, sharedwatch.Off, error) {
	return 1, sharedwatch.Off{}, nil
}

// fieldsRig is the protected group as main.go wires it, with every switch a write route needs on (in-place resize, the
// hygiene sign-off store, the alert store's silences, the shared live lists' off list), so each handler reaches its
// body; the guard of Argo CD stays off.
func fieldsRig(t *testing.T) (*argoRig, *auth.TokenPayload) {
	t.Helper()
	t.Setenv("PROMETHEUS_ENABLED", "false")
	a := newArgoCluster(t)
	blob := strings.Replace(standInKubeconfig, "SERVER", a.srv.URL, 1)
	svc, err := k8s.NewService(context.Background(), standInRegistry{blob: blob}, false, cache.New("", 0, 0, ""), k8s.ServiceOptions{Impersonation: true})
	if err != nil {
		t.Fatal(err)
	}
	store := &auditRows{}
	h := handler.New(svc, config.Config{ImpersonationEnabled: true, HygieneEnabled: true, HygieneIntervalDays: 30, InPlaceResizeEnabled: true}, store)
	h.SetHygieneStore(noReviews{})
	h.SetSharedSwitch(offList{})
	alertStore := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method == http.MethodPost && r.URL.Path == "/api/v2/silences" {
			_, _ = w.Write([]byte(`{"silenceID":"sil-1"}`))
			return
		}
		w.WriteHeader(http.StatusNotFound)
	}))
	t.Cleanup(alertStore.Close)
	s, err := alerts.New(alerts.Config{Enabled: true, URL: alertStore.URL, ClusterLabel: "cluster", Clusters: map[string]string{"c": "kubeast"},
		MaxAlerts: 100, Timeout: time.Second, PerUserPerMinute: 1000, SilencesEnabled: true, SilenceMaxDuration: 168 * time.Hour})
	if err != nil {
		t.Fatal(err)
	}
	h.SetAlertStore(s)
	h.SetAlertingSettings(directRules{})
	rig := &argoRig{cluster: a, audit: store, svc: svc, payload: globalAdminPayload()}
	r := chi.NewRouter()
	r.Use(chimiddleware.Recoverer)
	r.Group(func(g chi.Router) {
		g.Use(func(next http.Handler) http.Handler {
			return http.HandlerFunc(func(w http.ResponseWriter, req *http.Request) {
				next.ServeHTTP(w, req.WithContext(auth.WithPayload(req.Context(), rig.payload)))
			})
		})
		g.Use(h.ClusterMiddleware)
		g.Use(h.NamespaceScopeMiddleware)
		routes.Register(g, h, ws.NewMultiplexer(nil))
		routes.RegisterAlertEngine(g, h)
		routes.RegisterAlertingCR(g, h)
	})
	rig.router = r
	return rig, &rig.payload
}

// withStrayField is the JSON object body with one field more.
func withStrayField(t *testing.T, body string) string {
	t.Helper()
	fields := map[string]json.RawMessage{}
	if err := json.Unmarshal([]byte(body), &fields); err != nil {
		t.Fatal(err)
	}
	fields[strayField] = json.RawMessage(`1`)
	return jsonBody(t, fields)
}

// refusedForTheField says whether an answer is the 400 that names the stray field.
func refusedForTheField(w *httptest.ResponseRecorder) bool {
	var answer struct {
		Detail string `json:"detail"`
	}
	_ = json.Unmarshal(w.Body.Bytes(), &answer)
	return w.Code == http.StatusBadRequest && strings.Contains(answer.Detail, `unknown field "`+strayField+`"`)
}

// refusedForItsBody says whether an answer refuses what the body is: a field, its JSON or its size.
func refusedForItsBody(w *httptest.ResponseRecorder) bool {
	text := w.Body.String()
	return w.Code == http.StatusRequestEntityTooLarge || (w.Code == http.StatusBadRequest && (strings.Contains(text, "unknown field") ||
		strings.Contains(text, "invalid request body") || strings.Contains(text, "Invalid JSON body") || strings.Contains(text, "body: {")))
}

// Every write route on the router, whichever a new one turns out to be: a body naming a field its handler does not read
// is a 400 naming that field, and nothing is written; a route of routes.WriteBodies answers a body that is not JSON 400
// too and takes a body of its own fields, and every other route its empty body and {}.
func TestEveryWriteRouteRefusesAFieldItDoesNotRead(t *testing.T) {
	rig, payload := fieldsRig(t)
	fill := strings.NewReplacer("{namespace}", "shop", "{name}", "probe", "{deployment_name}", "probe", "{pod_name}", "probe", "{id}", "1",
		"{group}", "example.com", "{version}", "v1", "{plural}", "widgets", "{silenceID}", "s")
	admin, nobody := globalAdminPayload(), argoHolding("menu.dashboard")
	walked, bodies := 0, map[string]bool{}
	err := chi.Walk(rig.router, func(method, route string, _ http.Handler, _ ...func(http.Handler) http.Handler) error {
		if method == http.MethodGet || method == http.MethodHead || method == http.MethodOptions {
			return nil
		}
		walked++
		key := method + " " + route
		t.Run(key, func(t *testing.T) {
			target := fill.Replace(route)
			known, readsABody := knownBodies[key]
			if readsABody != routes.WriteBodies[key] {
				t.Fatalf("in routes.WriteBodies %v, a body here %v: a route that reads a body is in both", routes.WriteBodies[key], readsABody)
			}
			if !readsABody {
				// a holder of nothing: what passes the field check is refused by the handler, which writes nothing
				*payload = nobody
				if w := rig.do(method, target, `{"`+strayField+`":1}`); !refusedForTheField(w) {
					t.Errorf("a field: %d %s", w.Code, w.Body.String())
				}
				for _, body := range []string{"", "{}"} {
					if w := rig.do(method, target, body); refusedForItsBody(w) {
						t.Errorf("the body %q: %d %s", body, w.Code, w.Body.String())
					}
				}
				return
			}
			bodies[key] = true
			*payload = admin
			rig.cluster.forget()
			if w := rig.do(method, target, withStrayField(t, known)); !refusedForTheField(w) {
				t.Errorf("a field more: %d %s", w.Code, w.Body.String())
			}
			if w := rig.do(method, target, "not json"); w.Code != http.StatusBadRequest {
				t.Errorf("a body that is not JSON: %d %s", w.Code, w.Body.String())
			}
			if got := rig.cluster.seenWrites(); len(got) != 0 {
				t.Errorf("a field more or not JSON: writes went out %v", got)
			}
			if w := rig.do(method, target, known); refusedForItsBody(w) {
				t.Errorf("its own fields: %d %s", w.Code, w.Body.String())
			}
		})
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}
	for key := range routes.WriteBodies {
		if !bodies[key] {
			t.Errorf("%s is in routes.WriteBodies and not on the router", key)
		}
	}
	for key := range knownBodies {
		if !routes.WriteBodies[key] {
			t.Errorf("%s has a body here and is not in routes.WriteBodies", key)
		}
	}
	if walked < 75 {
		t.Fatalf("walked %d write routes", walked)
	}
	t.Logf("%d write routes walked, %d of them read a body", walked, len(bodies))
}
