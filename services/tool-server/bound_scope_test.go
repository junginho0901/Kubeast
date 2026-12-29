package main

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"strings"
	"sync"
	"testing"

	"github.com/junginho0901/kubeast/services/pkg/auth"
)

// boundCluster is a cluster of two namespaces, shop and finance, behind a fake API server, with a k8s-service in front of it
// for the tools that read one. call runs a tool as a caller and says the answer and the API paths kubectl's requests reached.
func boundCluster(t *testing.T) (call func(who auth.TokenPayload, tool, args string) (int, string, []string)) {
	t.Helper()
	if _, err := exec.LookPath("kubectl"); err != nil {
		t.Skip("kubectl is not installed")
	}
	var mu sync.Mutex
	var reached []string
	object := func(api, kind, name, ns, extra string) string {
		meta := `"name":"` + name + `"`
		if ns != "" {
			meta += `,"namespace":"` + ns + `"`
		}
		return `{"apiVersion":"` + api + `","kind":"` + kind + `","metadata":{` + meta + `}` + extra + `}`
	}
	list := func(api, kind string, items ...string) string {
		return `{"apiVersion":"` + api + `","kind":"` + kind + `List","metadata":{},"items":[` + strings.Join(items, ",") + `]}`
	}
	resource := func(name, kind, namespaced string) string {
		return `{"name":"` + name + `","singularName":"` + strings.ToLower(kind) + `","namespaced":` + namespaced + `,"kind":"` + kind + `","verbs":["get","list"]}`
	}
	resources := func(version string, items ...string) string {
		return `{"kind":"APIResourceList","groupVersion":"` + version + `","resources":[` + strings.Join(items, ",") + `]}`
	}
	group := func(name string) string {
		return `{"name":"` + name + `","versions":[{"groupVersion":"` + name + `/v1","version":"v1"}],"preferredVersion":{"groupVersion":"` + name + `/v1","version":"v1"}}`
	}
	const rbac, storage = "rbac.authorization.k8s.io/v1", "storage.k8s.io/v1"
	node := object("v1", "Node", "node-a", "", `,"status":{"allocatable":{"cpu":"4","memory":"16Gi","ephemeral-storage":"100Gi"},"images":[{"names":["registry.example/other-team/app:1"]}]}`)
	ownPod := object("v1", "Pod", "api-1", "shop", `,"spec":{"nodeName":"node-a","containers":[{"name":"app","image":"own-image"}]},"status":{"phase":"Running"}`)
	otherPod := object("v1", "Pod", "other-team-pod", "other", `,"spec":{"nodeName":"node-a","containers":[{"name":"c","image":"x"}]},"status":{"phase":"Running"}`)
	answers := map[string]string{
		"/api":  `{"kind":"APIVersions","versions":["v1"]}`,
		"/apis": `{"kind":"APIGroupList","apiVersion":"v1","groups":[` + group("rbac.authorization.k8s.io") + `,` + group("storage.k8s.io") + `]}`,
		"/api/v1": resources("v1", resource("namespaces", "Namespace", "false"), resource("nodes", "Node", "false"), resource("persistentvolumes", "PersistentVolume", "false"),
			resource("pods", "Pod", "true"), resource("events", "Event", "true"), resource("resourcequotas", "ResourceQuota", "true"), resource("limitranges", "LimitRange", "true")),
		"/apis/" + rbac:                             resources(rbac, resource("clusterroles", "ClusterRole", "false")),
		"/apis/" + storage:                          resources(storage, resource("storageclasses", "StorageClass", "false")),
		"/api/v1/namespaces":                        list("v1", "Namespace", object("v1", "Namespace", "shop", "", ""), object("v1", "Namespace", "finance", "", "")),
		"/api/v1/namespaces/shop":                   object("v1", "Namespace", "shop", "", `,"status":{"phase":"Active"}`),
		"/api/v1/namespaces/finance":                object("v1", "Namespace", "finance", "", `,"status":{"phase":"Active"}`),
		"/api/v1/namespaces/finance/resourcequotas": list("v1", "ResourceQuota", object("v1", "ResourceQuota", "other-quota", "finance", `,"spec":{"hard":{"pods":"7"}}`)),
		"/api/v1/namespaces/finance/limitranges":    list("v1", "LimitRange"),
		"/api/v1/nodes":                             list("v1", "Node", node),
		"/api/v1/nodes/node-a":                      node,
		"/api/v1/persistentvolumes":                 list("v1", "PersistentVolume", object("v1", "PersistentVolume", "pv-a", "", `,"spec":{"claimRef":{"namespace":"other","name":"other-claim"}}`)),
		"/api/v1/pods":                              list("v1", "Pod", otherPod),
		"/api/v1/namespaces/shop/pods":              list("v1", "Pod", ownPod),
		"/api/v1/namespaces/shop/pods/api-1":        ownPod,
		"/api/v1/namespaces/shop/events":            list("v1", "Event"),
		"/api/v1/events":                            list("v1", "Event"),
		"/apis/" + rbac + "/clusterroles":           list(rbac, "ClusterRole", object(rbac, "ClusterRole", "some-cluster-role", "", "")),
		"/apis/" + storage + "/storageclasses":      list(storage, "StorageClass", object(storage, "StorageClass", "some-class", "", "")),
	}
	api := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		mu.Lock()
		// A write keeps its method in front of the path.
		if r.Method == http.MethodGet {
			reached = append(reached, r.URL.Path)
		} else {
			reached = append(reached, r.Method+" "+r.URL.Path)
		}
		mu.Unlock()
		if r.URL.Path == "/api/v1/namespaces/shop/pods/api-1/log" {
			_, _ = w.Write([]byte("2026-01-01T00:00:00Z own log line\n"))
			return
		}
		w.Header().Set("Content-Type", "application/json")
		out, ok := answers[r.URL.Path]
		if !ok {
			w.WriteHeader(http.StatusNotFound)
			out = `{"kind":"Status","apiVersion":"v1","status":"Failure","reason":"NotFound","code":404}`
		}
		_, _ = w.Write([]byte(out))
	}))
	t.Cleanup(api.Close)

	t.Setenv("KUBECACHEDIR", t.TempDir())
	t.Setenv("HOME", t.TempDir())
	p, err := startKubeProxy()
	if err != nil {
		t.Fatal(err)
	}
	prevProxy, prevExec, prevImp, prevAuth := kubectlProxy, kubectlExec, impersonationEnabled, toolAuth
	kubectlProxy, impersonationEnabled = p, true
	kubectlExec = func(ctx context.Context, args []string, _ *string) ([]byte, error) {
		return exec.CommandContext(ctx, "kubectl", args...).CombinedOutput()
	}
	t.Cleanup(func() {
		kubectlProxy, kubectlExec, impersonationEnabled, toolAuth = prevProxy, prevExec, prevImp, prevAuth
	})

	config, err := os.ReadFile(clusterKubeconfig(t, api.URL))
	if err != nil {
		t.Fatal(err)
	}
	_, restore := mockK8sService(t, func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/api/v1/events":
			_, _ = w.Write([]byte(`{"items":[{"namespace":"shop","reason":"BackOff","message":"own event","type":"Warning"}],"total":1}`))
		case "/api/v1/pvcs":
			_, _ = w.Write([]byte(`[{"namespace":"shop","name":"own-claim","status":"Bound","volume_name":"pv-own"}]`))
		case "/api/v1/pvs":
			_, _ = w.Write([]byte(`[{"name":"pv-a","status":"Bound","claim_ref":{"namespace":"other","name":"other-claim"}}]`))
		case "/api/v1/topology/storage":
			_, _ = w.Write([]byte(`{"nodes":[{},{},{}],"edges":[],"metadata":{"pv_count":2,"pvc_count":1}}`))
		case "/api/v1/deviceclasses":
			_, _ = w.Write([]byte(`[{"name":"some-device-class"}]`))
		case "/api/v1/gpu/dashboard":
			_, _ = w.Write([]byte(gpuAnswer(r.URL.Query().Get("pods_only") == "1")))
		case "/api/v1/gpu/metrics":
			_, _ = w.Write([]byte(`{}`))
		case "/api/v1/namespaces/shop/timeline/changes":
			_, _ = w.Write([]byte(`{"changes":[],"summary":{"changes_total":0,"by_source":{"nodes":0},"nodes_scope":"of the nodes"}}`))
		case "/api/v1/namespaces/shop/resource-graph":
			_, _ = w.Write([]byte(volumeGraph))
		case "/api/v1/resourceclaimtemplates/all":
			_, _ = w.Write([]byte(`[]`))
		default:
			if strings.HasSuffix(r.URL.Path, "/kubeconfig") {
				_ = json.NewEncoder(w).Encode(map[string]any{"kubeconfig": string(config)})
				return
			}
			w.WriteHeader(http.StatusNotFound)
		}
	})
	t.Cleanup(restore)
	tools := buildToolRegistry()

	return func(who auth.TokenPayload, tool, args string) (int, string, []string) {
		t.Helper()
		toolAuth = fakeValidator{payload: who}
		resetKubeconfigCache()
		mu.Lock()
		reached = nil
		mu.Unlock()
		req := httptest.NewRequest(http.MethodPost, "/call", strings.NewReader(`{"name":"`+tool+`","arguments":{`+args+`"cluster":"prod"}}`))
		req.Header.Set("Authorization", "Bearer t")
		rec := httptest.NewRecorder()
		handleCall(rec, req, tools)
		var answer ToolCallResponse
		if err := json.Unmarshal(rec.Body.Bytes(), &answer); err != nil {
			t.Fatalf("status %d, not JSON: %.200s", rec.Code, rec.Body.String())
		}
		mu.Lock()
		defer mu.Unlock()
		return rec.Code, answer.Content + answer.Error, append([]string(nil), reached...)
	}
}

func scopeCallers() (limited map[string]auth.TokenPayload, whole auth.TokenPayload) {
	perms := auth.PermissionMatrix{"prod": {"ai.tool.*", "resource.objects.read", "resource.*.read"}}
	scope := map[string][]string{"prod": {"shop"}}
	limited = map[string]auth.TokenPayload{
		"investigation": {UserID: "inv", System: auth.SystemInvestigator, Perms: perms, Namespaces: scope},
		"person":        {UserID: "u1", Email: "u@example.com", Perms: perms, Namespaces: scope, Roles: map[string]string{"prod": "Read"}},
	}
	return limited, auth.TokenPayload{UserID: "u2", Email: "w@example.com", Perms: perms, Roles: map[string]string{"prod": "Read"}}
}

// Reads refused to a limited grant: the arguments, and words the whole cluster's answer holds.
var outsideTheScope = []struct {
	tool, args string
	words      []string
}{
	{"k8s_get_resources", `"resource_type":"namespaces","namespace":"shop",`, []string{"finance"}},
	{"k8s_get_resources", `"resource_type":"nodes","output":"yaml","namespace":"shop",`, []string{"other-team/app"}},
	{"k8s_get_resources", `"resource_type":"persistentvolumes","output":"yaml","namespace":"shop",`, []string{"other-claim"}},
	{"k8s_get_resources", `"resource_type":"storageclasses","namespace":"shop",`, []string{"some-class"}},
	{"k8s_get_resources", `"resource_type":"clusterroles","namespace":"shop",`, []string{"some-cluster-role"}},
	{"k8s_get_resource_yaml", `"resource_type":"nodes","resource_name":"node-a","namespace":"shop",`, []string{"other-team/app"}},
	{"k8s_describe_resource", `"resource_type":"node","resource_name":"node-a","namespace":"shop",`, []string{"other-team-pod"}},
	{"k8s_describe_resource", `"resource_type":"namespace","resource_name":"finance","namespace":"shop",`, []string{"other-quota"}},
}

func TestALimitedGrantReadsInsideItsNamespaces(t *testing.T) {
	call := boundCluster(t)
	limited, whole := scopeCallers()
	for _, c := range outsideTheScope {
		for who, payload := range limited {
			status, text, reached := call(payload, c.tool, c.args)
			for _, word := range c.words {
				if strings.Contains(text, word) {
					t.Errorf("%s %s %s: the answer names %q (status %d)", who, c.tool, c.args, word, status)
				}
			}
			if !strings.Contains(text, "cannot be seen in this scope") {
				t.Errorf("%s %s %s: %d %.200s", who, c.tool, c.args, status, text)
			}
			for _, path := range reached {
				if len(strings.Split(path, "/")) > 4 && !strings.HasPrefix(path, "/api/v1/namespaces/shop") && !strings.HasPrefix(path, "/apis/storage.k8s.io/v1") {
					t.Errorf("%s %s %s: the cluster was asked %s", who, c.tool, c.args, path)
				}
			}
		}
		status, text, _ := call(whole, c.tool, c.args)
		for _, word := range c.words {
			if status != http.StatusOK || !strings.Contains(text, word) {
				t.Errorf("whole-cluster grant %s %s: %d %.200s", c.tool, c.args, status, text)
			}
		}
	}
}

func TestALimitedGrantKeepsItsOwnReads(t *testing.T) {
	call := boundCluster(t)
	limited, _ := scopeCallers()
	for who, payload := range limited {
		for _, c := range []struct{ tool, args, want string }{
			{"k8s_describe_resource", `"resource_type":"pod","resource_name":"api-1","namespace":"shop",`, "own-image"},
			{"k8s_get_pod_logs", `"pod_name":"api-1","namespace":"shop",`, "own log line"},
			{"k8s_get_events", `"namespace":"shop",`, "own event"},
			{"k8s_get_resources", `"resource_type":"pods","namespace":"shop",`, "api-1"},
			{"k8s_get_resource_yaml", `"resource_type":"namespace","resource_name":"shop","namespace":"shop",`, "Active"},
		} {
			status, text, _ := call(payload, c.tool, c.args)
			if status != http.StatusOK || !strings.Contains(text, c.want) || strings.Contains(text, "cannot be seen") {
				t.Errorf("%s %s: %d %.300s", who, c.tool, status, text)
			}
		}
	}
}

func TestALimitedGrantGetsNoClusterListsFromKubeastRoutes(t *testing.T) {
	call := boundCluster(t)
	limited, whole := scopeCallers()
	for who, payload := range limited {
		status, text, _ := call(payload, "storage_summary", ``)
		if status != http.StatusOK || !strings.Contains(text, "own-claim") || !strings.Contains(text, "cannot be seen in this scope") {
			t.Errorf("%s storage: %d %.400s", who, status, text)
		}
		for _, word := range []string{"pv-a", "other-claim", `"pv_count"`, `"nodes_total"`} {
			if strings.Contains(text, word) {
				t.Errorf("%s storage: the answer holds %s", who, word)
			}
		}
		status, text, _ = call(payload, "gpu", ``)
		if strings.Contains(text, "some-device-class") || !strings.Contains(text, "cannot be seen in this scope") {
			t.Errorf("%s gpu: %d %.600s", who, status, text)
		}
	}
	if status, text, _ := call(whole, "storage_summary", ``); status != http.StatusOK || !strings.Contains(text, "other-claim") || !strings.Contains(text, `"pv_count"`) {
		t.Errorf("whole-cluster grant storage: %d %.400s", status, text)
	}
}

func TestWhatALimitedGrantMayAskTheAPIServer(t *testing.T) {
	scope := []string{"shop", "web"}
	for _, c := range []struct {
		method, path string
		want         bool
	}{
		{"GET", "/api", true},
		{"GET", "/apis/apps/v1", true},
		{"GET", "/openapi/v3/apis/apps/v1", true},
		{"GET", "/version", true},
		{"POST", "/apis", false},
		{"GET", "/api/v1/namespaces/shop", true},
		{"DELETE", "/api/v1/namespaces/shop", false},
		{"PATCH", "/api/v1/namespaces/shop", false},
		{"GET", "/api/v1/namespaces/shop/pods", true},
		{"DELETE", "/apis/apps/v1/namespaces/web/deployments/a", true},
		{"POST", "/api/v1/namespaces/shop/pods/a/exec", true},
		{"GET", "/api/v1/namespaces/shop/pods/a/proxy/", true},
		{"PUT", "/api/v1/namespaces/shop/finalize", false},
		{"PATCH", "/api/v1/namespaces/shop/status", false},
		{"GET", "/api/v1/namespaces/shop/status", true},
		{"GET", "/api/v1/namespaces", false},
		{"POST", "/api/v1/namespaces", false},
		{"GET", "/api/v1/namespaces/finance/pods", false},
		{"GET", "/api/v1/pods", false},
		{"GET", "/api/v1/nodes/n", false},
		{"GET", "/api/v1/nodes/shop/proxy/logs", false},
		{"GET", "/apis/example.com/v1/namespaces", false},
		{"GET", "/apis/example.com/v1/namespaces/shop", false},
		{"GET", "/apis/example.com/v1/gadgets", false},
		{"GET", "/api/v1/watch/namespaces/shop/pods", false},
		{"GET", "/api/v1/namespaces/shop/../other/pods", false},
		{"GET", "/api/v1/namespaces/shop//pods", false},
		{"GET", "/", false},
		{"GET", "/metrics", false},
		{"GET", "/logs/x", false},
	} {
		if got := insideScope(scope, c.method, c.path); got != c.want {
			t.Errorf("%s %s: %v", c.method, c.path, got)
		}
	}
}

func TestALimitedGrantWithTheKubectlProxyOff(t *testing.T) {
	calls := fakeKubectl(t, func([]string) (string, error) { return "ran", nil })
	prevProxy, prevOff := kubectlProxy, kubectlProxyOff
	kubectlProxy, kubectlProxyOff = nil, true
	t.Cleanup(func() { kubectlProxy, kubectlProxyOff = prevProxy, prevOff })
	limited, whole := scopeCallers()
	ctx := func(p auth.TokenPayload) context.Context {
		return auth.WithPayload(withClusterID(context.Background(), "prod"), p)
	}
	if _, err := runKubectl(ctx(limited["person"]), http.Header{}, "get", "pods", "-n", "shop"); !errors.Is(err, errForbidden) || len(*calls) != 0 {
		t.Errorf("limited grant: %v, %d runs", err, len(*calls))
	}
	if out, err := runKubectl(ctx(whole), http.Header{}, "get", "pods", "-n", "shop"); err != nil || out != "ran" {
		t.Errorf("whole-cluster grant: %q %v", out, err)
	}
}
