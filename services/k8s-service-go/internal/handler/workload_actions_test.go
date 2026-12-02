package handler_test

import (
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/go-chi/chi/v5"
	chimiddleware "github.com/go-chi/chi/v5/middleware"

	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/cache"
	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/config"
	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/handler"
	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/k8s"
	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/routes"
	"github.com/junginho0901/kubeast/services/k8s-service-go/internal/ws"
	"github.com/junginho0901/kubeast/services/pkg/audit"
	"github.com/junginho0901/kubeast/services/pkg/auth"
)

// The buttons on a workload against a stand-in API server that keeps three workloads, serves their scale subresource
// and records each write as it was sent.

type workloadWrite struct {
	method, path, contentType, user string
	body                            map[string]interface{}
}

type workloadCluster struct {
	mu       sync.Mutex
	srv      *httptest.Server
	paused   bool
	replicas int
	refused  map[string]bool // namespaces the cluster refuses
	writes   []workloadWrite
}

func newWorkloadCluster(t *testing.T) *workloadCluster {
	t.Helper()
	c := &workloadCluster{replicas: 2, refused: map[string]bool{}}
	c.srv = httptest.NewServer(http.HandlerFunc(c.serve))
	t.Cleanup(c.srv.Close)
	return c
}

var workloadKinds = map[string]string{"deployments": "Deployment", "statefulsets": "StatefulSet", "daemonsets": "DaemonSet"}

func (c *workloadCluster) object(plural, namespace, name string) map[string]interface{} {
	spec := map[string]interface{}{
		"selector": map[string]interface{}{"matchLabels": map[string]string{"app": name}},
		"template": map[string]interface{}{
			"metadata": map[string]interface{}{"labels": map[string]string{"app": name}},
			"spec": map[string]interface{}{
				"initContainers": []map[string]string{{"name": "setup", "image": "busybox:1.37"}},
				"containers":     []map[string]string{{"name": "app", "image": "nginx:1.27"}, {"name": "sidecar", "image": "envoy:v1.33"}},
			},
		},
	}
	if plural != "daemonsets" {
		spec["replicas"] = c.replicas
	}
	if plural == "deployments" && c.paused {
		spec["paused"] = true
	}
	return map[string]interface{}{"apiVersion": "apps/v1", "kind": workloadKinds[plural],
		"metadata": map[string]interface{}{"name": name, "namespace": namespace, "uid": name + "-uid", "resourceVersion": "7"}, "spec": spec}
}

func (c *workloadCluster) scale(plural, namespace, name string) map[string]interface{} {
	meta := map[string]interface{}{"name": name, "namespace": namespace, "resourceVersion": "7"}
	return map[string]interface{}{"apiVersion": "autoscaling/v1", "kind": "Scale", "metadata": meta,
		"spec": map[string]int{"replicas": c.replicas}, "status": map[string]int{"replicas": c.replicas}}
}

func (c *workloadCluster) serve(w http.ResponseWriter, r *http.Request) {
	c.mu.Lock()
	defer c.mu.Unlock()
	notFound := func(msg string) {
		writeJSON(w, 404, map[string]interface{}{"kind": "Status", "apiVersion": "v1", "status": "Failure", "reason": "NotFound", "code": 404, "message": msg})
	}
	rest, ok := strings.CutPrefix(r.URL.Path, "/apis/apps/v1/namespaces/")
	if !ok {
		notFound("not served")
		return
	}
	parts := strings.Split(rest, "/") // ns, plural, name[, scale]
	if len(parts) < 3 || workloadKinds[parts[1]] == "" {
		notFound("not served")
		return
	}
	namespace, plural, name := parts[0], parts[1], parts[2]
	if c.refused[namespace] {
		writeJSON(w, 403, map[string]interface{}{"kind": "Status", "apiVersion": "v1", "status": "Failure", "reason": "Forbidden", "code": 403,
			"message": plural + " \"" + name + "\" is forbidden: the cluster refuses namespace " + namespace})
		return
	}
	if name != "web" {
		notFound(plural + ".apps \"" + name + "\" not found")
		return
	}
	subresource := ""
	if len(parts) == 4 {
		subresource = parts[3]
	}
	if subresource != "" && (subresource != "scale" || plural == "daemonsets") {
		notFound("no subresource " + subresource)
		return
	}
	if r.Method == http.MethodPatch {
		raw, _ := io.ReadAll(r.Body)
		var body map[string]interface{}
		_ = json.Unmarshal(raw, &body)
		c.writes = append(c.writes, workloadWrite{r.Method, r.URL.Path, r.Header.Get("Content-Type"), r.Header.Get("Impersonate-User"), body})
		if subresource == "scale" {
			if spec, ok := body["spec"].(map[string]interface{}); ok {
				if n, ok := spec["replicas"].(float64); ok {
					c.replicas = int(n)
				}
			}
		}
	}
	if subresource == "scale" {
		writeJSON(w, 200, c.scale(plural, namespace, name))
		return
	}
	writeJSON(w, 200, c.object(plural, namespace, name))
}

func (c *workloadCluster) sent() []workloadWrite {
	c.mu.Lock()
	defer c.mu.Unlock()
	return append([]workloadWrite(nil), c.writes...)
}

type workloadRig struct {
	cluster *workloadCluster
	audit   *auditRows
	svc     *k8s.Service
	router  chi.Router
	payload auth.TokenPayload
}

func newWorkloadRig(t *testing.T, payload auth.TokenPayload) *workloadRig {
	t.Helper()
	t.Setenv("PROMETHEUS_ENABLED", "false")
	c := newWorkloadCluster(t)
	blob := strings.Replace(standInKubeconfig, "SERVER", c.srv.URL, 1)
	svc, err := k8s.NewService(context.Background(), standInRegistry{blob: blob}, false, cache.New("", 0, 0, ""), k8s.ServiceOptions{Impersonation: true})
	if err != nil {
		t.Fatal(err)
	}
	store := &auditRows{}
	h := handler.New(svc, config.Config{ImpersonationEnabled: true}, store)
	rig := &workloadRig{cluster: c, audit: store, svc: svc, payload: payload}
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
	})
	rig.router = r
	return rig
}

func (r *workloadRig) do(method, target, body string) *httptest.ResponseRecorder {
	r.svc.MarkClusterUp("c")
	req := httptest.NewRequest(method, target, strings.NewReader(body))
	ctx, cancel := context.WithTimeout(req.Context(), 3*time.Second)
	defer cancel()
	w := httptest.NewRecorder()
	r.router.ServeHTTP(w, req.WithContext(ctx))
	return w
}

// row is the one audit row of the action, with its before and after read.
func (r *workloadRig) row(t *testing.T, action string) (audit.Record, map[string]interface{}, map[string]interface{}) {
	t.Helper()
	r.audit.mu.Lock()
	defer r.audit.mu.Unlock()
	var found []audit.Record
	for _, row := range r.audit.rows {
		if row.Action == action {
			found = append(found, row)
		}
	}
	if len(found) != 1 {
		t.Fatalf("%d rows of %s, want one (rows %v)", len(found), action, r.audit.rows)
	}
	before, after := map[string]interface{}{}, map[string]interface{}{}
	if len(found[0].Before) > 0 {
		_ = json.Unmarshal(found[0].Before, &before)
	}
	if len(found[0].After) > 0 {
		_ = json.Unmarshal(found[0].After, &after)
	}
	return found[0], before, after
}

// The roles as they are seeded, as far as these routes go.
var (
	workloadAdmin   = auth.TokenPayload{UserID: "u1", Email: signedInUser, Perms: auth.PermissionMatrix{"c": {"*"}}, Roles: map[string]string{"c": "Admin"}}
	workloadWriter  = auth.TokenPayload{UserID: "u1", Email: signedInUser, Perms: auth.PermissionMatrix{"c": {"menu.*", "resource.*.read", "resource.*.create", "resource.*.edit", "resource.*.delete", "ai.tool.*"}}, Roles: map[string]string{"c": "Write"}}
	workloadReader  = auth.TokenPayload{UserID: "u1", Email: signedInUser, Perms: auth.PermissionMatrix{"c": {"menu.workloads", "resource.*.read", "ai.mcp.use"}}, Roles: map[string]string{"c": "Read"}}
	workloadShopOne = auth.TokenPayload{UserID: "u1", Email: signedInUser, Perms: auth.PermissionMatrix{"c": {"resource.*.read", "resource.*.edit"}}, Roles: map[string]string{"c": "Write"}, Namespaces: map[string][]string{"c": {"shop"}}}
)

type workloadAction struct {
	name, method, path, body string
}

func workloadActions(plural string) []workloadAction {
	out := []workloadAction{
		{"restart", http.MethodPost, "/api/v1/namespaces/shop/" + plural + "/web/restart", ""},
		{"set image", http.MethodPatch, "/api/v1/namespaces/shop/" + plural + "/web/image", `{"container":"app","image":"nginx:1.28"}`},
	}
	if plural != "daemonsets" {
		out = append(out, workloadAction{"scale", http.MethodPatch, "/api/v1/namespaces/shop/" + plural + "/web/scale", `{"replicas":5}`})
	}
	return out
}

// Admin and Write do each action on each kind, as the person; Read, and a holder of the catalog's Restart key alone for
// what is not a restart, are refused naming resource.<kind>.edit, with an access-denied row and nothing sent; a grant
// limited to one namespace does them there and nowhere else.
func TestTheWorkloadButtonsAskTheKindsEditPermission(t *testing.T) {
	onlyRestartKey := auth.TokenPayload{UserID: "u1", Email: signedInUser, Perms: auth.PermissionMatrix{"c": {"resource.*.read", "resource.workload.restart"}}, Roles: map[string]string{"c": "Read"}}
	for plural, kind := range workloadKinds {
		perm := "resource." + strings.ToLower(kind) + ".edit"
		for _, a := range workloadActions(plural) {
			for name, who := range map[string]auth.TokenPayload{"Admin": workloadAdmin, "Write": workloadWriter, "one namespace": workloadShopOne} {
				t.Run(kind+" "+a.name+" "+name, func(t *testing.T) {
					rig := newWorkloadRig(t, who)
					if w := rig.do(a.method, a.path, a.body); w.Code != http.StatusOK {
						t.Fatalf("%d %s", w.Code, w.Body.String())
					}
					sent := rig.cluster.sent()
					if len(sent) != 1 || sent[0].user != signedInUser {
						t.Errorf("writes %+v, want one as %s", sent, signedInUser)
					}
				})
			}
			for name, who := range map[string]auth.TokenPayload{"Read": workloadReader, "the Restart key alone": onlyRestartKey} {
				if name == "the Restart key alone" && a.name == "restart" {
					continue // TestTheRestartKeyAloneRestartsAndDoesNothingElse
				}
				t.Run(kind+" "+a.name+" "+name, func(t *testing.T) {
					rig := newWorkloadRig(t, who)
					w := rig.do(a.method, a.path, a.body)
					if w.Code != http.StatusForbidden || !strings.Contains(w.Body.String(), "requires "+perm+" permission") {
						t.Fatalf("%d %s, want 403 naming %s", w.Code, w.Body.String(), perm)
					}
					if sent := rig.cluster.sent(); len(sent) != 0 {
						t.Errorf("writes %+v", sent)
					}
					if got := rig.audit.actions(); len(got) != 1 || got[0] != "k8s.access.denied" {
						t.Errorf("rows %v, want one k8s.access.denied", got)
					}
				})
			}
			t.Run(kind+" "+a.name+" outside the granted namespace", func(t *testing.T) {
				rig := newWorkloadRig(t, workloadShopOne)
				w := rig.do(a.method, strings.Replace(a.path, "/shop/", "/other/", 1), a.body)
				if w.Code != http.StatusForbidden {
					t.Fatalf("%d %s", w.Code, w.Body.String())
				}
				if sent := rig.cluster.sent(); len(sent) != 0 {
					t.Errorf("writes %+v", sent)
				}
			})
		}
	}
}

// The role editor's Restart key opens a restart of each of the three kinds, as the AI's restart: sent as the person with
// its row, and nothing else (scale and set image are refused above). A refusal of a restart names the kind's edit and the
// key. With Argo CD's guard in block mode the key alone reaches the guard, which refuses a managed workload.
func TestTheRestartKeyAloneRestartsAndDoesNothingElse(t *testing.T) {
	onlyRestartKey := auth.TokenPayload{UserID: "u1", Email: signedInUser, Perms: auth.PermissionMatrix{"c": {"resource.*.read", "resource.workload.restart"}}, Roles: map[string]string{"c": "Read"}}
	for plural, kind := range workloadKinds {
		t.Run(kind, func(t *testing.T) {
			rig := newWorkloadRig(t, onlyRestartKey)
			if w := rig.do(http.MethodPost, "/api/v1/namespaces/shop/"+plural+"/web/restart", ""); w.Code != http.StatusOK {
				t.Fatalf("%d %s", w.Code, w.Body.String())
			}
			if sent := rig.cluster.sent(); len(sent) != 1 || sent[0].user != signedInUser {
				t.Errorf("writes %+v, want one as %s", sent, signedInUser)
			}
			if got := rig.audit.actions(); len(got) != 1 || got[0] != "k8s."+strings.ToLower(kind)+".restart" {
				t.Errorf("rows %v", got)
			}
		})
		t.Run(kind+" refused names both", func(t *testing.T) {
			rig := newWorkloadRig(t, workloadReader)
			w := rig.do(http.MethodPost, "/api/v1/namespaces/shop/"+plural+"/web/restart", "")
			want := "requires resource." + strings.ToLower(kind) + ".edit permission in cluster \\\"c\\\", or resource.workload.restart"
			if w.Code != http.StatusForbidden || !strings.Contains(w.Body.String(), want) {
				t.Fatalf("%d %s, want 403 with %s", w.Code, w.Body.String(), want)
			}
		})
	}
	t.Run("another cluster's key", func(t *testing.T) {
		elsewhere := auth.TokenPayload{UserID: "u1", Email: signedInUser, Perms: auth.PermissionMatrix{"c": {"resource.*.read"}, "other": {"resource.workload.restart"}}, Roles: map[string]string{"c": "Read"}}
		rig := newWorkloadRig(t, elsewhere)
		if w := rig.do(http.MethodPost, "/api/v1/namespaces/shop/deployments/web/restart", ""); w.Code != http.StatusForbidden {
			t.Fatalf("%d %s", w.Code, w.Body.String())
		}
		if sent := rig.cluster.sent(); len(sent) != 0 {
			t.Errorf("writes %+v", sent)
		}
	})
	t.Run("Argo CD block", func(t *testing.T) {
		c := newArgoCluster(t)
		c.trackedBy = map[string]string{"web-app": "the-app"}
		rig := newArgoRig(t, c, argoBlock, argoHolding("resource.*.read", "resource.workload.restart"))
		w := rig.do(http.MethodPost, "/api/v1/namespaces/shop/deployments/web-app/restart", "")
		if w.Code != http.StatusConflict || !strings.Contains(w.Body.String(), "managed by Argo CD application the-app") {
			t.Fatalf("%d %s", w.Code, w.Body.String())
		}
		if got := c.seenWrites(); len(got) != 0 {
			t.Errorf("writes %v", got)
		}
		if len(rig.refusals()) != 1 {
			t.Errorf("refusals %+v", rig.refusals())
		}
	})
}

func TestRestartSetsRestartedAtAsKubectlDoes(t *testing.T) {
	for plural, kind := range workloadKinds {
		t.Run(kind, func(t *testing.T) {
			rig := newWorkloadRig(t, workloadWriter)
			start := time.Now().Truncate(time.Second)
			w := rig.do(http.MethodPost, "/api/v1/namespaces/shop/"+plural+"/web/restart", "")
			end := time.Now()
			if w.Code != http.StatusOK {
				t.Fatalf("%d %s", w.Code, w.Body.String())
			}
			var answer struct {
				RestartedAt string `json:"restarted_at"`
			}
			_ = json.Unmarshal(w.Body.Bytes(), &answer)
			// kubectl rollout restart writes time.Now().Format(time.RFC3339): whole seconds and the offset
			at, err := time.Parse(time.RFC3339, answer.RestartedAt)
			if err != nil || at.Format(time.RFC3339) != answer.RestartedAt {
				t.Fatalf("restarted_at %q is not RFC 3339 in whole seconds (%v)", answer.RestartedAt, err)
			}
			if at.Before(start) || at.After(end) {
				t.Errorf("restarted_at %s is not the time of the request (%s to %s)", answer.RestartedAt, start.Format(time.RFC3339), end.Format(time.RFC3339))
			}
			sent := rig.cluster.sent()
			if len(sent) != 1 || sent[0].path != "/apis/apps/v1/namespaces/shop/"+plural+"/web" || sent[0].contentType != "application/strategic-merge-patch+json" {
				t.Fatalf("writes %+v", sent)
			}
			got, _ := json.Marshal(sent[0].body)
			want := `{"spec":{"template":{"metadata":{"annotations":{"kubectl.kubernetes.io/restartedAt":"` + answer.RestartedAt + `"}}}}}`
			if string(got) != want {
				t.Errorf("patch %s, want %s", got, want)
			}
			row, _, after := rig.row(t, "k8s."+strings.ToLower(kind)+".restart")
			if row.Result != audit.ResultSuccess || row.TargetType != strings.ToLower(kind) || row.TargetID != "web" || row.Namespace != "shop" || after["restarted_at"] != answer.RestartedAt {
				t.Errorf("row %+v after %v", row, after)
			}
		})
	}
}

// The kind is the route's: a namespace spelled like another kind's plural does not move it.
func TestTheKindIsTheRoutesWhateverTheNamespaceIsCalled(t *testing.T) {
	rig := newWorkloadRig(t, workloadWriter)
	if w := rig.do(http.MethodPost, "/api/v1/namespaces/deployments/statefulsets/web/restart", ""); w.Code != http.StatusOK {
		t.Fatalf("%d %s", w.Code, w.Body.String())
	}
	if sent := rig.cluster.sent(); len(sent) != 1 || sent[0].path != "/apis/apps/v1/namespaces/deployments/statefulsets/web" {
		t.Fatalf("writes %+v", sent)
	}
	if row, _, _ := rig.row(t, "k8s.statefulset.restart"); row.TargetType != "statefulset" || row.Namespace != "deployments" {
		t.Errorf("row %+v", row)
	}
	reader := newWorkloadRig(t, auth.TokenPayload{UserID: "u1", Email: signedInUser, Perms: auth.PermissionMatrix{"c": {"resource.deployment.edit"}}, Roles: map[string]string{"c": "Read"}})
	if w := reader.do(http.MethodPost, "/api/v1/namespaces/deployments/statefulsets/web/restart", ""); w.Code != http.StatusForbidden || !strings.Contains(w.Body.String(), "resource.statefulset.edit") {
		t.Errorf("a Deployment's permission on a StatefulSet: %d %s", w.Code, w.Body.String())
	}
}

func TestRestartOfAPausedDeploymentIsRefusedInKubectlsWords(t *testing.T) {
	rig := newWorkloadRig(t, workloadWriter)
	rig.cluster.paused = true
	w := rig.do(http.MethodPost, "/api/v1/namespaces/shop/deployments/web/restart", "")
	if w.Code != http.StatusConflict || !strings.Contains(w.Body.String(), "can't restart paused deployment (run rollout resume first)") {
		t.Fatalf("%d %s", w.Code, w.Body.String())
	}
	if sent := rig.cluster.sent(); len(sent) != 0 {
		t.Errorf("writes %+v", sent)
	}
	if row, _, _ := rig.row(t, "k8s.deployment.restart"); row.Result != audit.ResultFailure || !strings.Contains(row.Error, "paused") {
		t.Errorf("row %+v", row)
	}
}

func TestScaleGoesThroughTheScaleSubresourceWithTheReplicasBeforeAndAfter(t *testing.T) {
	for _, plural := range []string{"deployments", "statefulsets"} {
		kind := workloadKinds[plural]
		t.Run(kind, func(t *testing.T) {
			rig := newWorkloadRig(t, workloadWriter)
			w := rig.do(http.MethodPatch, "/api/v1/namespaces/shop/"+plural+"/web/scale", `{"replicas":5}`)
			if w.Code != http.StatusOK || strings.TrimSpace(w.Body.String()) != `{"previous":2,"replicas":5}` {
				t.Fatalf("%d %s", w.Code, w.Body.String())
			}
			sent := rig.cluster.sent()
			if len(sent) != 1 || sent[0].path != "/apis/apps/v1/namespaces/shop/"+plural+"/web/scale" || sent[0].contentType != "application/merge-patch+json" {
				t.Fatalf("writes %+v", sent)
			}
			if got, _ := json.Marshal(sent[0].body); string(got) != `{"spec":{"replicas":5}}` {
				t.Errorf("patch %s", got)
			}
			row, before, after := rig.row(t, "k8s."+strings.ToLower(kind)+".scale")
			if row.Result != audit.ResultSuccess || before["replicas"] != float64(2) || after["replicas"] != float64(5) {
				t.Errorf("row %+v before %v after %v", row, before, after)
			}
		})
	}
}

// A replicas value that is not a whole number from 0 up is the caller's to fix, and nothing reaches the cluster. A
// DaemonSet has no scale route.
func TestScaleRefusesWhatIsNotACountAndADaemonSet(t *testing.T) {
	for _, body := range []string{`{}`, `{"replicas":-1}`, `{"replicas":1.5}`, `{"replicas":"3"}`, `{"replicas":2147483648}`, `not json`} {
		rig := newWorkloadRig(t, workloadWriter)
		if w := rig.do(http.MethodPatch, "/api/v1/namespaces/shop/deployments/web/scale", body); w.Code != http.StatusBadRequest {
			t.Errorf("%s: %d %s", body, w.Code, w.Body.String())
		}
		if sent := rig.cluster.sent(); len(sent) != 0 {
			t.Errorf("%s: writes %+v", body, sent)
		}
	}
	rig := newWorkloadRig(t, workloadWriter)
	if w := rig.do(http.MethodPatch, "/api/v1/namespaces/shop/deployments/web/scale", `{"replicas":"`+strings.Repeat("9", 70<<10)+`"}`); w.Code != http.StatusRequestEntityTooLarge {
		t.Errorf("past 64 KiB: %d %s", w.Code, w.Body.String())
	}
	if w := rig.do(http.MethodPatch, "/api/v1/namespaces/shop/daemonsets/web/scale", `{"replicas":3}`); w.Code != http.StatusNotFound && w.Code != http.StatusMethodNotAllowed {
		t.Errorf("a DaemonSet's scale: %d %s", w.Code, w.Body.String())
	}
	if sent := rig.cluster.sent(); len(sent) != 0 {
		t.Errorf("writes %+v", sent)
	}
	if len(rig.audit.actions()) != 0 {
		t.Errorf("rows %v", rig.audit.actions())
	}
}

func TestSetImageChangesOneContainerByName(t *testing.T) {
	for plural, kind := range workloadKinds {
		for _, tc := range []struct{ container, field, previous string }{
			{"sidecar", "containers", "envoy:v1.33"},
			{"setup", "initContainers", "busybox:1.37"},
		} {
			t.Run(kind+" "+tc.container, func(t *testing.T) {
				rig := newWorkloadRig(t, workloadWriter)
				w := rig.do(http.MethodPatch, "/api/v1/namespaces/shop/"+plural+"/web/image", `{"container":"`+tc.container+`","image":"registry.example.com/team/app@sha256:0123"}`)
				if w.Code != http.StatusOK {
					t.Fatalf("%d %s", w.Code, w.Body.String())
				}
				sent := rig.cluster.sent()
				if len(sent) != 1 || sent[0].contentType != "application/strategic-merge-patch+json" {
					t.Fatalf("writes %+v", sent)
				}
				got, _ := json.Marshal(sent[0].body)
				want := `{"spec":{"template":{"spec":{"` + tc.field + `":[{"image":"registry.example.com/team/app@sha256:0123","name":"` + tc.container + `"}]}}}}`
				if string(got) != want {
					t.Errorf("patch %s, want %s", got, want)
				}
				row, before, after := rig.row(t, "k8s."+strings.ToLower(kind)+".set_image")
				if row.Result != audit.ResultSuccess || before["image"] != tc.previous || before["container"] != tc.container || after["image"] != "registry.example.com/team/app@sha256:0123" {
					t.Errorf("row %+v before %v after %v", row, before, after)
				}
			})
		}
	}
}

func TestSetImageOfAContainerTheWorkloadDoesNotHaveIsRefused(t *testing.T) {
	rig := newWorkloadRig(t, workloadWriter)
	w := rig.do(http.MethodPatch, "/api/v1/namespaces/shop/deployments/web/image", `{"container":"nope","image":"nginx:1.28"}`)
	if w.Code != http.StatusBadRequest || !strings.Contains(w.Body.String(), `unable to find container named \"nope\"`) {
		t.Fatalf("%d %s", w.Code, w.Body.String())
	}
	if sent := rig.cluster.sent(); len(sent) != 0 {
		t.Errorf("writes %+v", sent)
	}
	if row, _, _ := rig.row(t, "k8s.deployment.set_image"); row.Result != audit.ResultFailure {
		t.Errorf("row %+v", row)
	}
}

// The image it already has sends nothing, as kubectl set image sends nothing; the row says so.
func TestSetImageToTheImageItHasSendsNothing(t *testing.T) {
	rig := newWorkloadRig(t, workloadWriter)
	w := rig.do(http.MethodPatch, "/api/v1/namespaces/shop/deployments/web/image", `{"container":"app","image":"nginx:1.27"}`)
	if w.Code != http.StatusOK || !strings.Contains(w.Body.String(), `"unchanged":true`) {
		t.Fatalf("%d %s", w.Code, w.Body.String())
	}
	if sent := rig.cluster.sent(); len(sent) != 0 {
		t.Errorf("writes %+v", sent)
	}
	if row, _, after := rig.row(t, "k8s.deployment.set_image"); row.Result != audit.ResultSuccess || after["unchanged"] != true {
		t.Errorf("row %+v after %v", row, after)
	}
}

func TestSetImageRefusesAnEmptyNameOrAnImageWithSpaces(t *testing.T) {
	for _, body := range []string{`{"image":"nginx:1.28"}`, `{"container":"app"}`, `{"container":"app","image":"nginx :1.28"}`, `{"container":"app","image":"nginx:1.28\n"}`,
		`{"container":"app","image":"` + strings.Repeat("a", 1025) + `"}`} {
		rig := newWorkloadRig(t, workloadWriter)
		if w := rig.do(http.MethodPatch, "/api/v1/namespaces/shop/deployments/web/image", body); w.Code != http.StatusBadRequest {
			t.Errorf("%.60s: %d %s", body, w.Code, w.Body.String())
		}
		if sent := rig.cluster.sent(); len(sent) != 0 || len(rig.audit.actions()) != 0 {
			t.Errorf("%.60s: writes %+v rows %v", body, sent, rig.audit.actions())
		}
	}
}

// What the cluster answers is the answer: an object it does not have, a namespace it refuses the person.
func TestTheClustersAnswerIsTheButtonsAnswer(t *testing.T) {
	for _, a := range workloadActions("deployments") {
		t.Run(a.name+" not found", func(t *testing.T) {
			rig := newWorkloadRig(t, workloadWriter)
			if w := rig.do(a.method, strings.Replace(a.path, "/web/", "/gone/", 1), a.body); w.Code != http.StatusNotFound {
				t.Errorf("%d %s", w.Code, w.Body.String())
			}
			if len(rig.audit.rows) != 1 || rig.audit.rows[0].Result != audit.ResultFailure {
				t.Errorf("rows %+v", rig.audit.rows)
			}
		})
		t.Run(a.name+" refused by the cluster", func(t *testing.T) {
			rig := newWorkloadRig(t, workloadWriter)
			rig.cluster.refused["shop"] = true
			if w := rig.do(a.method, a.path, a.body); w.Code != http.StatusForbidden {
				t.Errorf("%d %s", w.Code, w.Body.String())
			}
			if sent := rig.cluster.sent(); len(sent) != 0 {
				t.Errorf("writes %+v", sent)
			}
		})
	}
}

// Argo CD's guard: in block mode a managed workload's buttons are refused 409 with the guard's row and nothing sent; in
// warn mode the write goes out as it does for an object no Application tracks.
func TestTheWorkloadButtonsFollowTheArgoCDGuard(t *testing.T) {
	for _, a := range workloadActions("deployments") {
		path := strings.Replace(a.path, "/web/", "/web-app/", 1)
		t.Run(a.name+" block", func(t *testing.T) {
			c := newArgoCluster(t)
			c.trackedBy = map[string]string{"web-app": "the-app"}
			rig := newArgoRig(t, c, argoBlock, argoWriter())
			w := rig.do(a.method, path, a.body)
			if w.Code != http.StatusConflict || !strings.Contains(w.Body.String(), "managed by Argo CD application the-app") {
				t.Fatalf("%d %s", w.Code, w.Body.String())
			}
			if got := c.seenWrites(); len(got) != 0 {
				t.Errorf("writes %v", got)
			}
			if len(rig.refusals()) != 1 {
				t.Errorf("refusals %+v", rig.refusals())
			}
		})
	}
	t.Run("restart warn", func(t *testing.T) {
		c := newArgoCluster(t)
		c.trackedBy = map[string]string{"web-app": "the-app"}
		rig := newArgoRig(t, c, argoWarn, argoWriter())
		if w := rig.do(http.MethodPost, "/api/v1/namespaces/shop/deployments/web-app/restart", ""); w.Code != http.StatusOK {
			t.Fatalf("%d %s", w.Code, w.Body.String())
		}
		if got := c.seenWrites(); len(got) != 1 || got[0] != "PATCH /apis/apps/v1/namespaces/shop/deployments/web-app" {
			t.Errorf("writes %v", got)
		}
		if len(rig.refusals()) != 0 || rig.rowsOf("k8s.deployment.restart") != 1 {
			t.Errorf("rows %v", rig.audit.actions())
		}
	})
}
